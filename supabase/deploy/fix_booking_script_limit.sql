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
