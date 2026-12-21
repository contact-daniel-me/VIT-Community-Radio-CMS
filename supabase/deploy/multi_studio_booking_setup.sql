-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- ENSURE MULTI-STUDIO SCHEMA & OVERLAP VALIDATION
--
-- Self-contained idempotent migration ensuring:
--   1. studio_name column exists on studio_bookings and studio_booking_requests
--      with existing records preserved and normalized ('Studio 1' default).
--   2. Per-studio unique slot index on (booking_date, start_time, canonical_studio(studio_name))
--      and time-overlap trigger scoped strictly per (booking_date, studio_name)
--      with transaction advisory lock to eliminate race conditions.
--   3. Variable/custom admin durations (e.g. 7:45 PM - 8:15 PM) and overlapping
--      checks work per studio while strictly enforcing RJ 30-min grid rules.
--   4. Safe audit logging even if studio_holidays has not been provisioned.
-- =============================================================================

alter table public.studio_bookings
  add column if not exists studio_name text default 'Studio 1';

alter table public.studio_booking_requests
  add column if not exists studio_name text default 'Studio 1';

create or replace function app.canonical_studio(p_studio text)
returns text
language sql
immutable
as $$
  select case
    when p_studio is null or btrim(p_studio) = '' then 'Studio 1'
    when lower(p_studio) like '%studio 2%'
      or lower(p_studio) like '%production%'
      or lower(btrim(p_studio)) in ('2', 's2') then 'Studio 2'
    when lower(p_studio) like '%studio 3%'
      or lower(p_studio) like '%podcast%'
      or lower(btrim(p_studio)) in ('3', 's3') then 'Studio 3'
    else 'Studio 1'
  end;
$$;

update public.studio_bookings
   set studio_name = app.canonical_studio(studio_name)
 where studio_name is null
    or btrim(studio_name) = ''
    or studio_name is distinct from app.canonical_studio(studio_name);

update public.studio_booking_requests
   set studio_name = app.canonical_studio(studio_name)
 where studio_name is null
    or btrim(studio_name) = ''
    or studio_name is distinct from app.canonical_studio(studio_name);

alter table public.studio_bookings
  alter column studio_name set default 'Studio 1',
  alter column studio_name set not null;

alter table public.studio_booking_requests
  alter column studio_name set default 'Studio 1',
  alter column studio_name set not null;

-- Grid & override constraints (strict for RJ, flexible for ADMIN_OVERRIDE)
alter table public.studio_bookings drop constraint if exists bookings_operating_hours;
alter table public.studio_bookings add constraint bookings_operating_hours check (
  origin = 'ADMIN_OVERRIDE'
  or (start_time >= time '09:00' and end_time <= time '20:00')
);

alter table public.studio_bookings drop constraint if exists bookings_not_lunch;
alter table public.studio_bookings add constraint bookings_not_lunch check (
  origin = 'ADMIN_OVERRIDE'
  or (start_time < time '13:00' or start_time >= time '14:00')
);

alter table public.studio_bookings drop constraint if exists bookings_on_grid;
alter table public.studio_bookings add constraint bookings_on_grid check (
  origin = 'ADMIN_OVERRIDE'
  or (extract(minute from start_time) in (0, 30) and extract(second from start_time) = 0)
);

alter table public.studio_bookings drop constraint if exists bookings_half_hour;
alter table public.studio_bookings add constraint bookings_half_hour check (
  origin = 'ADMIN_OVERRIDE'
  or (end_time - start_time) = interval '30 minutes'
);

alter table public.studio_bookings drop constraint if exists bookings_override_needs_reason;
alter table public.studio_bookings add constraint bookings_override_needs_reason check (
  origin <> 'ADMIN_OVERRIDE'
  or char_length(btrim(coalesce(override_reason, ''))) >= 5
);

alter table public.studio_bookings drop constraint if exists bookings_valid_studio;
alter table public.studio_bookings add constraint bookings_valid_studio check (
  lower(btrim(studio_name)) ~ '^(studio\s*[123](\b|\s|$)|s[123]$)'
);

alter table public.studio_booking_requests drop constraint if exists booking_requests_valid_studio;
alter table public.studio_booking_requests add constraint booking_requests_valid_studio check (
  lower(btrim(studio_name)) ~ '^(studio\s*[123](\b|\s|$)|s[123]$)'
);

-- Replace global (booking_date, start_time) index with per-studio unique index
drop index if exists public.studio_bookings_slot_key;
create unique index studio_bookings_slot_key
  on public.studio_bookings (booking_date, start_time, app.canonical_studio(studio_name))
  where status <> 'CANCELLED' and origin <> 'ADMIN_OVERRIDE';

drop index if exists public.idx_studio_booking_requests_duplicate_pending;
create unique index idx_studio_booking_requests_duplicate_pending
  on public.studio_booking_requests (user_id, booking_date, start_time, app.canonical_studio(studio_name))
  where status = 'PENDING';

create index if not exists studio_bookings_date_studio_idx
  on public.studio_bookings (booking_date, app.canonical_studio(studio_name), start_time)
  where status <> 'CANCELLED';

-- Remove legacy pre-multi-studio trigger name if present and install per-studio overlap guard
drop trigger if exists studio_bookings_prevent_regular_double_booking on public.studio_bookings;
drop trigger if exists studio_bookings_00_conflict_guard on public.studio_bookings;

create or replace function app.prevent_regular_double_booking()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_studio text;
  v_has_any_overlap boolean := false;
  v_has_override_overlap boolean := false;
begin
  if new.status = 'CANCELLED' then
    return new;
  end if;

  v_studio := app.canonical_studio(new.studio_name);

  -- Lock strictly per (booking_date + canonical studio) so different studios never block each other
  perform pg_advisory_xact_lock(hashtext(new.booking_date::text || '|' || v_studio));

  select
    exists (
      select 1 from public.studio_bookings b
      where b.booking_date = new.booking_date
        and app.canonical_studio(b.studio_name) = v_studio
        and b.status <> 'CANCELLED'
        and b.id <> coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid)
        and new.start_time < b.end_time
        and new.end_time > b.start_time
    ),
    exists (
      select 1 from public.studio_bookings b
      where b.booking_date = new.booking_date
        and app.canonical_studio(b.studio_name) = v_studio
        and b.status <> 'CANCELLED'
        and b.origin = 'ADMIN_OVERRIDE'
        and b.id <> coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid)
        and new.start_time < b.end_time
        and new.end_time > b.start_time
    )
  into v_has_any_overlap, v_has_override_overlap;

  if new.origin <> 'ADMIN_OVERRIDE' and v_has_any_overlap then
    raise exception 'duplicate key value violates unique constraint "studio_bookings_slot_key"'
      using errcode = '23505';
  end if;

  if new.origin = 'ADMIN_OVERRIDE' then
    if (coalesce(current_setting('app.reject_any_conflict', true), 'off') = 'on' and v_has_any_overlap)
       or v_has_override_overlap then
      raise exception 'duplicate key value violates unique constraint "studio_bookings_slot_key"'
        using errcode = '23505';
    end if;
  end if;

  return new;
end;
$$;

create trigger studio_bookings_00_conflict_guard
  after insert or update on public.studio_bookings
  for each row execute function app.prevent_regular_double_booking();

-- Audit trigger resilient to environments without studio_holidays
create or replace function app.log_booking_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_start_ist timestamptz;
  v_prev_status text := 'AVAILABLE';
  v_override_type text := 'STANDARD_OVERRIDE';
  v_existing_count int := 0;
  v_is_holiday boolean := false;
  v_studio text;
begin
  v_studio := app.canonical_studio(new.studio_name);

  if tg_op = 'INSERT' then
    if new.origin = 'ADMIN_OVERRIDE' then
      select count(*) into v_existing_count
      from public.studio_bookings
      where booking_date = new.booking_date
        and app.canonical_studio(studio_name) = v_studio
        and status <> 'CANCELLED'
        and id <> new.id
        and new.start_time < end_time
        and new.end_time > start_time;

      if to_regclass('public.studio_holidays') is not null then
        execute $q$
          select exists (
            select 1 from public.studio_holidays
            where $1 between start_date and end_date
              and (
                slots is null
                or cardinality(slots) = 0
                or to_char($2, 'HH24:MI') = any(slots)
              )
          )
        $q$ into v_is_holiday using new.booking_date, new.start_time;
      end if;

      v_start_ist := (new.booking_date + new.start_time) at time zone 'Asia/Kolkata';

      if v_existing_count > 0 then
        v_prev_status := 'BOOKED';
        v_override_type := 'OVERLAPPING_BOOKING';
      elsif v_is_holiday then
        v_prev_status := 'BLOCKED';
        v_override_type := 'HOLIDAY_OVERRIDE';
      elsif new.start_time >= time '13:00' and new.start_time < time '14:00' then
        v_prev_status := 'LUNCH';
        v_override_type := 'LUNCH_BREAK_OVERRIDE';
      elsif new.start_time < time '09:00' or new.start_time >= time '20:00' then
        v_prev_status := 'OUTSIDE_HOURS';
        v_override_type := 'OUTSIDE_OPERATING_HOURS';
      elsif v_start_ist < now() then
        v_prev_status := 'PAST';
        v_override_type := 'PAST_DATE_OVERRIDE';
      elsif v_start_ist < now() + interval '24 hours' then
        v_prev_status := 'NOTICE';
        v_override_type := 'INSIDE_24_HOURS_OVERRIDE';
      else
        v_prev_status := 'AVAILABLE';
        v_override_type := 'ADMIN_MANUAL_OVERRIDE';
      end if;

      perform app.log(
        'BOOKING_OVERRIDE_CREATED',
        'SCHEDULE',
        new.id,
        jsonb_build_object(
          'reference', new.reference,
          'administrator_id', coalesce(auth.uid(), new.created_by),
          'booking_id', new.id,
          'booking_date', new.booking_date,
          'selected_time_slot', to_char(new.start_time, 'HH24:MI') || ' - ' || to_char(new.end_time, 'HH24:MI'),
          'override_reason', coalesce(new.override_reason, 'Administrator manual override'),
          'previous_slot_status', v_prev_status,
          'override_type', v_override_type,
          'booking_timestamp', now(),
          'studio_name', v_studio,
          'rj_id', new.rj_id,
          'program_id', new.program_id
        )
      );
    else
      perform app.log(
        'BOOKING_CREATED',
        'SCHEDULE',
        new.id,
        jsonb_build_object(
          'reference', new.reference,
          'program_id', new.program_id,
          'date', new.booking_date,
          'start_time', new.start_time,
          'rj_id', new.rj_id,
          'studio_name', v_studio
        )
      );
    end if;
  elsif new.status is distinct from old.status then
    perform app.log('BOOKING_' || new.status::text, 'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference, 'program_id', new.program_id, 'studio_name', v_studio));
  elsif new.studio_name is distinct from old.studio_name then
    perform app.log('BOOKING_STUDIO_CHANGED', 'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference, 'studio_name', v_studio));
  elsif new.editor_id is distinct from old.editor_id then
    perform app.log('BOOKING_EDITOR_CHANGED', 'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference, 'editor_id', new.editor_id));
  else
    perform app.log('BOOKING_UPDATED', 'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference, 'studio_name', v_studio));
  end if;
  return null;
end;
$$;

-- 5. Atomic booking RPC preventing race conditions across concurrent admins/RJs
-- -----------------------------------------------------------------------------
create or replace function public.create_studio_booking(
  p_rj_id uuid,
  p_booking_date date,
  p_start_time time,
  p_end_time time,
  p_program_id uuid,
  p_language public.show_language,
  p_script_status public.script_approval default 'PENDING',
  p_script_approver text default null,
  p_self_edit boolean default false,
  p_editor_id uuid default null,
  p_notes text default null,
  p_origin public.booking_origin default 'RJ',
  p_override_reason text default null,
  p_studio_name text default 'Studio 1',
  p_allow_conflict_override boolean default false
)
returns public.studio_bookings
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role public.user_role := app.current_role();
  v_uid uuid := auth.uid();
  v_effective_rj uuid := coalesce(p_rj_id, v_uid);
  v_effective_origin public.booking_origin := coalesce(p_origin, 'RJ');
  v_studio text := app.canonical_studio(p_studio_name);
  v_created public.studio_bookings%rowtype;
begin
  if v_uid is null or v_role is null then
    raise exception 'You must be signed in to book the studio.' using errcode = '42501';
  end if;

  if v_role = 'ADMIN' then
    null;
  elsif v_role in ('RJ', 'PRODUCER', 'QC') then
    if v_effective_rj is distinct from v_uid or v_effective_origin <> 'RJ' then
      raise exception 'violates row-level security policy for table "studio_bookings"' using errcode = '42501';
    end if;
  else
    raise exception 'violates row-level security policy for table "studio_bookings"' using errcode = '42501';
  end if;

  if not coalesce(p_allow_conflict_override, false) then
    perform set_config('app.reject_any_conflict', 'on', true);
  else
    perform set_config('app.reject_any_conflict', 'off', true);
  end if;

  insert into public.studio_bookings (
    rj_id,
    booking_date,
    start_time,
    end_time,
    program_id,
    language,
    script_status,
    script_approver,
    self_edit,
    editor_id,
    notes,
    origin,
    override_reason,
    studio_name,
    created_by
  ) values (
    v_effective_rj,
    p_booking_date,
    p_start_time,
    p_end_time,
    p_program_id,
    p_language,
    coalesce(p_script_status, 'PENDING'),
    p_script_approver,
    coalesce(p_self_edit, false),
    case when coalesce(p_self_edit, false) then null else p_editor_id end,
    p_notes,
    v_effective_origin,
    p_override_reason,
    v_studio,
    v_uid
  )
  returning * into v_created;

  return v_created;
end;
$$;

grant execute on function public.create_studio_booking(
  uuid, date, time, time, uuid, public.show_language,
  public.script_approval, text, boolean, uuid, text,
  public.booking_origin, text, text, boolean
) to authenticated;

-- -----------------------------------------------------------------------------
-- 6. Update approve_booking_request to validate & preserve studio_name
-- -----------------------------------------------------------------------------
create or replace function public.approve_booking_request(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_req record;
  v_caller_role public.user_role := app.current_role();
  v_booking_id uuid;
  v_reference text;
  v_studio text;
begin
  if not app.is_trusted_session() and v_caller_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can approve booking requests'
      using errcode = '42501';
  end if;

  select * into v_req
  from public.studio_booking_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'Booking request not found.' using errcode = 'P0002';
  end if;

  if v_req.status <> 'PENDING' then
    raise exception 'Request is no longer pending (current status: %)', v_req.status
      using errcode = '23514';
  end if;

  v_studio := app.canonical_studio(v_req.studio_name);

  -- Lock & validate only against the requested studio
  perform pg_advisory_xact_lock(hashtext(v_req.booking_date::text || '|' || v_studio));

  if exists (
    select 1 from public.studio_bookings
    where booking_date = v_req.booking_date
      and app.canonical_studio(studio_name) = v_studio
      and status <> 'CANCELLED'
      and v_req.start_time < end_time
      and v_req.end_time > start_time
  ) then
    raise exception 'This studio slot was just taken by someone else. Please pick another time.'
      using errcode = '23505';
  end if;

  perform set_config('app.workflow', 'on', true);

  insert into public.studio_bookings (
    rj_id,
    booking_date,
    start_time,
    end_time,
    program_id,
    language,
    script_status,
    script_approver,
    self_edit,
    editor_id,
    notes,
    origin,
    override_reason,
    studio_name,
    created_by
  ) values (
    v_req.user_id,
    v_req.booking_date,
    v_req.start_time,
    v_req.end_time,
    v_req.program_id,
    v_req.language,
    v_req.script_status,
    v_req.script_approver,
    v_req.self_edit,
    case when v_req.self_edit then null else v_req.editor_id end,
    v_req.notes,
    'ADMIN_OVERRIDE',
    'Approved booking request',
    v_studio,
    auth.uid()
  )
  returning id, reference into v_booking_id, v_reference;

  update public.studio_booking_requests
  set status = 'APPROVED',
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      updated_at = now()
  where id = p_request_id;

  return jsonb_build_object(
    'booking_id', v_booking_id,
    'reference', v_reference,
    'request_id', p_request_id,
    'studio_name', v_studio,
    'status', 'APPROVED'
  );
end;
$$;

grant execute on function public.approve_booking_request(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 7. Anonymous-safe per-studio occupancy view
-- -----------------------------------------------------------------------------
create or replace view public.v_public_studio_occupancy
with (security_invoker = off) as
select distinct
  b.booking_date,
  b.start_time,
  b.end_time,
  app.canonical_studio(b.studio_name) as studio_name
from public.studio_bookings b
where b.status <> 'CANCELLED';

comment on view public.v_public_studio_occupancy is
  'Anonymous-safe per-studio occupancy: booking_date, start_time, end_time, and canonical studio_name only. No identity or show details.';

grant select on public.v_public_studio_occupancy to anon, authenticated;

-- Preserve distinct v_public_studio_calendar view for backward compatibility
create or replace view public.v_public_studio_calendar with (security_invoker = off) as
select distinct b.booking_date, b.start_time, b.end_time from public.studio_bookings b where b.status <> 'CANCELLED';
grant select on public.v_public_studio_calendar to anon, authenticated;

-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- MULTI-STUDIO SCHEDULE PROPAGATION ISOLATION
--
-- Fixes cancel propagation in app.propagate_booking_to_schedule() and
-- public.app_propagate_booking_to_schedule() so cancelling one studio booking
-- only deletes the schedule entry linked to that booking's reference, never
-- removing another studio's schedule row that shares program_id + start_time.
-- =============================================================================

create or replace function app.propagate_booking_to_schedule()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_episode_id uuid;
  v_start_time timestamptz;
  v_end_time   timestamptz;
begin
  v_start_time := (new.booking_date + new.start_time) at time zone 'Asia/Kolkata';
  v_end_time   := (new.booking_date + new.end_time)   at time zone 'Asia/Kolkata';

  if tg_op = 'UPDATE' and new.status = 'CANCELLED' and old.status <> 'CANCELLED' then
    delete from public.schedules
     where notes like '%' || new.reference;
    return new;
  end if;

  if (tg_op = 'INSERT' and new.status = 'CONFIRMED') or
     (tg_op = 'UPDATE' and new.status = 'CONFIRMED' and old.status <> 'CONFIRMED') then
    if not exists (select 1 from public.programs where id = new.program_id and active = true) then
      return new;
    end if;

    select id into v_episode_id
      from public.episodes
     where program_id = new.program_id
       and status = 'APPROVED'
     order by created_at desc
     limit 1;

    if not exists (
      select 1 from public.schedules
       where program_id = new.program_id
         and start_time = v_start_time
         and end_time = v_end_time
         and status <> 'CANCELLED'
    ) then
      insert into public.schedules (program_id, episode_id, start_time, end_time, status, notes, created_by)
      values (
        new.program_id,
        v_episode_id,
        v_start_time,
        v_end_time,
        'SCHEDULED',
        'Auto-scheduled from booking ' || new.reference,
        new.created_by
      )
      on conflict on constraint schedules_no_overlap do nothing;
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.app_propagate_booking_to_schedule()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_episode_id uuid;
  v_start_time timestamptz;
  v_end_time   timestamptz;
begin
  v_start_time := (new.booking_date + new.start_time) at time zone 'Asia/Kolkata';
  v_end_time   := (new.booking_date + new.end_time)   at time zone 'Asia/Kolkata';

  if tg_op = 'UPDATE' and new.status = 'CANCELLED' and old.status <> 'CANCELLED' then
    delete from public.schedules
     where notes like '%' || new.reference;
    return new;
  end if;

  if (tg_op = 'INSERT' and new.status = 'CONFIRMED') or
     (tg_op = 'UPDATE' and new.status = 'CONFIRMED' and old.status <> 'CONFIRMED') then
    if not exists (select 1 from public.programs where id = new.program_id and active = true) then
      return new;
    end if;

    select id into v_episode_id
      from public.episodes
     where program_id = new.program_id
       and status = 'APPROVED'
     order by created_at desc
     limit 1;

    if not exists (
      select 1 from public.schedules
       where program_id = new.program_id
         and start_time = v_start_time
         and end_time = v_end_time
         and status <> 'CANCELLED'
    ) then
      insert into public.schedules (program_id, episode_id, start_time, end_time, status, notes, created_by)
      values (
        new.program_id,
        v_episode_id,
        v_start_time,
        v_end_time,
        'SCHEDULED',
        'Auto-scheduled from booking ' || new.reference,
        new.created_by
      )
      on conflict on constraint schedules_no_overlap do nothing;
    end if;
  end if;

  return new;
end;
$$;

-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- SEPARATE BOOKING NOTES & SCRIPT VALIDATION
--
-- Fixes "Notes or submitted script must not exceed 1,000 characters." when
-- submitting or approving bookings with longer radio scripts:
--   1. Adds dedicated `submitted_script text` column to studio_bookings and
--      studio_booking_requests (preserving all existing records).
--   2. Keeps clean user notes capped at 1,000 characters via
--      app.extract_clean_booking_notes(text) so legacy inline [Submitted Script: ...]
--      records in `notes` never trigger false 1,000-char errors.
--   3. Allows submitted scripts up to 50,000 characters (supporting 10,000+ chars).
--   4. Updates create_studio_booking(...) and approve_booking_request(uuid) to
--      persist and propagate `submitted_script` alongside `notes`.
-- =============================================================================

alter table public.studio_bookings
  add column if not exists submitted_script text;

alter table public.studio_booking_requests
  add column if not exists submitted_script text;

comment on column public.studio_bookings.submitted_script is
  'Optional RJ radio script submitted with the studio booking (up to 50,000 characters).';

comment on column public.studio_booking_requests.submitted_script is
  'Optional RJ radio script submitted with a pending booking request (up to 50,000 characters).';

create or replace function app.extract_clean_booking_notes(p_notes text)
returns text
language sql
immutable
as $$
  select nullif(
    btrim(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            coalesce(p_notes, ''),
            '^\[(?:Show|Other Show|Special Link|Studio Tour):[^\]]+\]\r?\n?',
            '',
            'i'
          ),
          '\[Submitted Script:[\s\S]*?(?:\r?\n\](?=\r?\n|$)|\]\s*$)',
          '',
          'gi'
        ),
        '\[Submitted Script File:[^\]]+\]',
        '',
        'gi'
      )
    ),
    ''
  );
$$;

alter table public.studio_bookings
  drop constraint if exists studio_bookings_notes_check;

alter table public.studio_bookings
  add constraint studio_bookings_notes_check check (
    notes is null
    or char_length(app.extract_clean_booking_notes(notes)) <= 1000
  );

alter table public.studio_bookings
  drop constraint if exists studio_bookings_script_check;

alter table public.studio_bookings
  add constraint studio_bookings_script_check check (
    submitted_script is null
    or char_length(submitted_script) <= 50000
  );

alter table public.studio_booking_requests
  drop constraint if exists studio_booking_requests_notes_check;

alter table public.studio_booking_requests
  add constraint studio_booking_requests_notes_check check (
    notes is null
    or char_length(app.extract_clean_booking_notes(notes)) <= 1000
  );

alter table public.studio_booking_requests
  drop constraint if exists studio_booking_requests_script_check;

alter table public.studio_booking_requests
  add constraint studio_booking_requests_script_check check (
    submitted_script is null
    or char_length(submitted_script) <= 50000
  );

drop function if exists public.create_studio_booking(
  uuid, date, time, time, uuid, public.show_language,
  public.script_approval, text, boolean, uuid, text,
  public.booking_origin, text, text, boolean
);

create or replace function public.create_studio_booking(
  p_rj_id uuid,
  p_booking_date date,
  p_start_time time,
  p_end_time time,
  p_program_id uuid,
  p_language public.show_language,
  p_script_status public.script_approval default 'PENDING',
  p_script_approver text default null,
  p_self_edit boolean default false,
  p_editor_id uuid default null,
  p_notes text default null,
  p_origin public.booking_origin default 'RJ',
  p_override_reason text default null,
  p_studio_name text default 'Studio 1',
  p_allow_conflict_override boolean default false,
  p_submitted_script text default null
)
returns public.studio_bookings
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role public.user_role := app.current_role();
  v_uid uuid := auth.uid();
  v_effective_rj uuid := coalesce(p_rj_id, v_uid);
  v_effective_origin public.booking_origin := coalesce(p_origin, 'RJ');
  v_studio text := app.canonical_studio(p_studio_name);
  v_created public.studio_bookings%rowtype;
begin
  if v_uid is null or v_role is null then
    raise exception 'You must be signed in to book the studio.' using errcode = '42501';
  end if;

  if v_role = 'ADMIN' then
    null;
  elsif v_role in ('RJ', 'PRODUCER', 'QC') then
    if v_effective_rj is distinct from v_uid or v_effective_origin <> 'RJ' then
      raise exception 'violates row-level security policy for table "studio_bookings"' using errcode = '42501';
    end if;
  else
    raise exception 'violates row-level security policy for table "studio_bookings"' using errcode = '42501';
  end if;

  if not coalesce(p_allow_conflict_override, false) then
    perform set_config('app.reject_any_conflict', 'on', true);
  else
    perform set_config('app.reject_any_conflict', 'off', true);
  end if;

  insert into public.studio_bookings (
    rj_id,
    booking_date,
    start_time,
    end_time,
    program_id,
    language,
    script_status,
    script_approver,
    self_edit,
    editor_id,
    notes,
    submitted_script,
    origin,
    override_reason,
    studio_name,
    created_by
  ) values (
    v_effective_rj,
    p_booking_date,
    p_start_time,
    p_end_time,
    p_program_id,
    p_language,
    coalesce(p_script_status, 'PENDING'),
    p_script_approver,
    coalesce(p_self_edit, false),
    case when coalesce(p_self_edit, false) then null else p_editor_id end,
    p_notes,
    p_submitted_script,
    v_effective_origin,
    p_override_reason,
    v_studio,
    v_uid
  )
  returning * into v_created;

  return v_created;
end;
$$;

grant execute on function public.create_studio_booking(
  uuid, date, time, time, uuid, public.show_language,
  public.script_approval, text, boolean, uuid, text,
  public.booking_origin, text, text, boolean, text
) to authenticated;

create or replace function public.approve_booking_request(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_req record;
  v_caller_role public.user_role := app.current_role();
  v_booking_id uuid;
  v_reference text;
  v_studio text;
begin
  if not app.is_trusted_session() and v_caller_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can approve booking requests'
      using errcode = '42501';
  end if;

  select * into v_req
  from public.studio_booking_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'Booking request not found.' using errcode = 'P0002';
  end if;

  if v_req.status <> 'PENDING' then
    raise exception 'Request is no longer pending (current status: %)', v_req.status
      using errcode = '23514';
  end if;

  v_studio := app.canonical_studio(v_req.studio_name);

  perform pg_advisory_xact_lock(hashtext(v_req.booking_date::text || '|' || v_studio));

  if exists (
    select 1 from public.studio_bookings
    where booking_date = v_req.booking_date
      and app.canonical_studio(studio_name) = v_studio
      and status <> 'CANCELLED'
      and v_req.start_time < end_time
      and v_req.end_time > start_time
  ) then
    raise exception 'This studio slot was just taken by someone else. Please pick another time.'
      using errcode = '23505';
  end if;

  perform set_config('app.workflow', 'on', true);

  insert into public.studio_bookings (
    rj_id,
    booking_date,
    start_time,
    end_time,
    program_id,
    language,
    script_status,
    script_approver,
    self_edit,
    editor_id,
    notes,
    submitted_script,
    origin,
    override_reason,
    studio_name,
    created_by
  ) values (
    v_req.user_id,
    v_req.booking_date,
    v_req.start_time,
    v_req.end_time,
    v_req.program_id,
    v_req.language,
    v_req.script_status,
    v_req.script_approver,
    v_req.self_edit,
    case when v_req.self_edit then null else v_req.editor_id end,
    v_req.notes,
    v_req.submitted_script,
    'ADMIN_OVERRIDE',
    'Approved booking request',
    v_studio,
    auth.uid()
  )
  returning id, reference into v_booking_id, v_reference;

  update public.studio_booking_requests
  set status = 'APPROVED',
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      updated_at = now()
  where id = p_request_id;

  return jsonb_build_object(
    'booking_id', v_booking_id,
    'reference', v_reference,
    'request_id', p_request_id,
    'studio_name', v_studio,
    'status', 'APPROVED'
  );
end;
$$;

grant execute on function public.approve_booking_request(uuid) to authenticated;
