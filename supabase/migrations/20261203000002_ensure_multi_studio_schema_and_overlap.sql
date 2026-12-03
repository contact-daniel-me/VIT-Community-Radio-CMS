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
