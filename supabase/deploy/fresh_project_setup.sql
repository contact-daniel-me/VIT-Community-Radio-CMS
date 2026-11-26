-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- ONE-SHOT SETUP FOR A NEW PROJECT
--
-- GENERATED FILE. Do not edit by hand -- run `npm run build:bundle`.
-- Built from supabase/migrations/*.sql plus supabase/seed.sql.
--
-- Paste into the Supabase SQL Editor and press Run. EMPTY projects only:
-- it creates types and tables, so a second run errors on duplicates. For a
-- project that already has 01-07, use full_setup.sql instead.
--
-- Includes DEVELOPMENT SEED DATA, with accounts on a well-known password.
-- Do not run this against a production station database.
-- =============================================================================


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000001_core_schema.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 01 CORE SCHEMA
-- Tables, enums, constraints and indexes.
--
-- Design notes (deviations from the naive spec are deliberate):
--   * episode_status covers the CONTENT lifecycle only. SCHEDULED / ON_AIR /
--     COMPLETED are properties of a BROADCAST (schedules), not of the content:
--     one approved episode may be scheduled many times (reruns).
--   * qc_reviews is an append-only ledger, so QC history stays traceable.
--   * episodes.audio_file_id is a "current version" pointer; audio_files.episode_id
--     is the ownership link. A trigger keeps the pointer honest.
--   * broadcast_state is a single enforced row: "is the station actually live",
--     which the schedule alone cannot answer.
-- =============================================================================

create schema if not exists app;
comment on schema app is 'Internal helper functions for the radio CMS (not exposed via the API).';

-- -----------------------------------------------------------------------------
-- Enums
-- -----------------------------------------------------------------------------
create type public.user_role as enum ('ADMIN', 'PRODUCER', 'RJ', 'QC');

create type public.episode_status as enum (
  'DRAFT',       -- being written / audio being attached
  'PENDING_QC',  -- submitted, waiting for a QC decision (content frozen)
  'APPROVED',    -- cleared by QC, eligible for scheduling (content frozen)
  'REJECTED',    -- sent back with a mandatory comment, editable again
  'ARCHIVED'     -- retired; never deleted, so history and logs stay intact
);

create type public.qc_decision as enum ('APPROVED', 'REJECTED');

create type public.schedule_status as enum ('SCHEDULED', 'ON_AIR', 'COMPLETED', 'CANCELLED');

create type public.broadcast_status as enum ('OFFLINE', 'ON_AIR');

-- -----------------------------------------------------------------------------
-- profiles : one row per Supabase Auth user
-- -----------------------------------------------------------------------------
create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  full_name   text not null check (char_length(btrim(full_name)) between 1 and 120),
  email       text not null unique check (position('@' in email) > 1),
  role        public.user_role not null default 'RJ',
  avatar_url  text,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index profiles_role_idx on public.profiles (role) where active;

comment on table public.profiles is 'Application profile for each auth user. Role drives every RLS policy.';
comment on column public.profiles.active is 'Soft lock. Inactive users keep their history but lose all access.';

-- -----------------------------------------------------------------------------
-- programs : a recurring radio show
-- -----------------------------------------------------------------------------
create table public.programs (
  id                       uuid primary key default gen_random_uuid(),
  name                     text not null check (char_length(btrim(name)) between 2 and 120),
  description              text check (char_length(description) <= 2000),
  host_name                text check (char_length(host_name) <= 120),
  category                 text not null default 'GENERAL'
                             check (char_length(btrim(category)) between 2 and 40),
  artwork_url              text,
  -- Renamed from `default_duration` so the unit is unambiguous in every caller.
  default_duration_minutes integer not null default 30
                             check (default_duration_minutes between 5 and 360),
  -- Business rule 4: some slots are live and legitimately carry no audio file.
  requires_audio           boolean not null default true,
  active                   boolean not null default true,
  created_by               uuid references public.profiles (id) on delete set null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

create unique index programs_name_key on public.programs (lower(btrim(name)));
create index programs_active_idx on public.programs (active);

comment on table public.programs is 'A radio show. Deactivated rather than deleted (business rule 13).';

-- -----------------------------------------------------------------------------
-- episodes : one instalment of a program
-- -----------------------------------------------------------------------------
create table public.episodes (
  id               uuid primary key default gen_random_uuid(),
  program_id       uuid not null references public.programs (id) on delete restrict,
  title            text not null check (char_length(btrim(title)) between 2 and 200),
  description      text check (char_length(description) <= 4000),
  episode_number   integer check (episode_number > 0),
  host_name        text check (char_length(host_name) <= 120),
  -- The RJ responsible for this episode. Drives the "assigned content" RLS rule.
  assigned_rj      uuid references public.profiles (id) on delete set null,
  audio_file_id    uuid,  -- FK added below (audio_files does not exist yet)
  duration_seconds integer check (duration_seconds > 0 and duration_seconds <= 21600),
  status           public.episode_status not null default 'DRAFT',
  submitted_at     timestamptz,
  reviewed_at      timestamptz,
  created_by       uuid references public.profiles (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create unique index episodes_program_number_key
  on public.episodes (program_id, episode_number)
  where episode_number is not null;
create index episodes_program_idx    on public.episodes (program_id);
create index episodes_status_idx     on public.episodes (status);
create index episodes_created_by_idx on public.episodes (created_by);
create index episodes_assigned_idx   on public.episodes (assigned_rj);
create index episodes_pending_idx    on public.episodes (submitted_at) where status = 'PENDING_QC';

comment on column public.episodes.status is
  'Content lifecycle only. Broadcast lifecycle lives in schedules.status.';
comment on column public.episodes.audio_file_id is
  'Pointer to the current audio_files row for this episode. Validated by a trigger.';

-- -----------------------------------------------------------------------------
-- audio_files : metadata only. The bytes live in Supabase Storage.
-- -----------------------------------------------------------------------------
create table public.audio_files (
  id               uuid primary key default gen_random_uuid(),
  episode_id       uuid not null references public.episodes (id) on delete cascade,
  file_name        text not null check (char_length(btrim(file_name)) between 1 and 255),
  -- Path inside the `radio-audio` bucket: episodes/{episode_id}/{filename}
  storage_path     text not null unique check (storage_path like 'episodes/%'),
  mime_type        text not null check (mime_type in (
                     'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav',
                     'audio/aac', 'audio/mp4', 'audio/x-m4a', 'audio/ogg')),
  file_size        bigint not null check (file_size > 0 and file_size <= 209715200), -- 200 MB
  duration_seconds integer check (duration_seconds > 0 and duration_seconds <= 21600),
  uploaded_by      uuid references public.profiles (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index audio_files_episode_idx on public.audio_files (episode_id);

alter table public.episodes
  add constraint episodes_audio_file_id_fkey
  foreign key (audio_file_id) references public.audio_files (id) on delete set null;

comment on table public.audio_files is
  'Audio metadata. Binary data is never stored in PostgreSQL -- see the radio-audio bucket.';

-- -----------------------------------------------------------------------------
-- qc_reviews : append-only decision ledger
-- -----------------------------------------------------------------------------
create table public.qc_reviews (
  id          uuid primary key default gen_random_uuid(),
  episode_id  uuid not null references public.episodes (id) on delete cascade,
  reviewer_id uuid references public.profiles (id) on delete set null,
  decision    public.qc_decision not null,
  comment     text check (char_length(comment) <= 2000),
  created_at  timestamptz not null default now(),
  -- A rejection without an explanation is useless to the person who must fix it.
  constraint qc_reviews_rejection_needs_comment
    check (decision <> 'REJECTED' or char_length(btrim(coalesce(comment, ''))) >= 5)
);

create index qc_reviews_episode_idx on public.qc_reviews (episode_id, created_at desc);

comment on table public.qc_reviews is
  'Immutable QC history. No UPDATE/DELETE policy exists for any role.';

-- -----------------------------------------------------------------------------
-- schedules : a broadcast slot on the single station channel
-- -----------------------------------------------------------------------------
create table public.schedules (
  id          uuid primary key default gen_random_uuid(),
  program_id  uuid not null references public.programs (id) on delete restrict,
  -- NULL = live slot with no pre-recorded episode.
  episode_id  uuid references public.episodes (id) on delete restrict,
  start_time  timestamptz not null,
  end_time    timestamptz not null,
  status      public.schedule_status not null default 'SCHEDULED',
  notes       text check (char_length(notes) <= 1000),
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint schedules_time_order check (end_time > start_time),
  constraint schedules_sane_duration check (end_time - start_time <= interval '6 hours'),
  -- One station, one channel: two live slots can never overlap. Enforced by the
  -- database so that two admins saving at the same moment cannot double-book.
  constraint schedules_no_overlap exclude using gist (
    tstzrange(start_time, end_time, '[)') with &&
  ) where (status <> 'CANCELLED')
);

create index schedules_start_idx   on public.schedules (start_time);
create index schedules_status_idx  on public.schedules (status);
create index schedules_program_idx on public.schedules (program_id);
create index schedules_episode_idx on public.schedules (episode_id);

-- -----------------------------------------------------------------------------
-- broadcast_state : enforced singleton -- "is the station actually on air now?"
-- -----------------------------------------------------------------------------
create table public.broadcast_state (
  id                  boolean primary key default true check (id),
  status              public.broadcast_status not null default 'OFFLINE',
  current_schedule_id uuid references public.schedules (id) on delete set null,
  started_at          timestamptz,
  updated_by          uuid references public.profiles (id) on delete set null,
  updated_at          timestamptz not null default now(),
  constraint broadcast_state_consistent check (
    (status = 'OFFLINE' and current_schedule_id is null and started_at is null)
    or
    (status = 'ON_AIR' and current_schedule_id is not null and started_at is not null)
  )
);

insert into public.broadcast_state (id) values (true);

comment on table public.broadcast_state is
  'Exactly one row (id is boolean and CHECKed true). Station live state.';

-- -----------------------------------------------------------------------------
-- activity_logs : meaningful business actions only
-- -----------------------------------------------------------------------------
create table public.activity_logs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid references public.profiles (id) on delete set null,
  action      text not null check (char_length(btrim(action)) between 3 and 60),
  entity_type text not null check (entity_type in
                ('PROGRAM', 'EPISODE', 'AUDIO_FILE', 'SCHEDULE', 'BROADCAST', 'PROFILE')),
  -- Intentionally NOT a foreign key: audit rows must outlive what they describe.
  entity_id   uuid,
  metadata    jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index activity_logs_created_idx on public.activity_logs (created_at desc);
create index activity_logs_entity_idx  on public.activity_logs (entity_type, entity_id);
create index activity_logs_user_idx    on public.activity_logs (user_id, created_at desc);

comment on table public.activity_logs is
  'Business-level audit trail. Written only by SECURITY DEFINER code, never by clients.';


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000002_helpers_and_triggers.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 02 HELPERS, GUARD TRIGGERS AND AUDIT TRIGGERS
--
-- Everything here is server-side truth. The React app cannot reach around it.
--
-- Why the helpers are SECURITY DEFINER: RLS policies on `profiles` need to read
-- `profiles` to learn the caller's role. Doing that inline causes infinite
-- policy recursion. A definer function reads the table with RLS bypassed, which
-- is the standard fix.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Role helpers
-- -----------------------------------------------------------------------------
create or replace function app.current_role()
returns public.user_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.role
  from public.profiles p
  where p.id = auth.uid()
    and p.active;
$$;

comment on function app.current_role() is
  'Role of the calling user, or NULL when unauthenticated or deactivated.';

create or replace function app.has_role(variadic p_roles public.user_role[])
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(app.current_role() = any (p_roles), false);
$$;

create or replace function app.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(app.current_role() = 'ADMIN', false);
$$;

-- A session with no JWT is a trusted server-side session (psql, migrations,
-- seed, service-role maintenance). End users always carry a JWT.
create or replace function app.is_trusted_session()
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select auth.uid() is null
      or coalesce(current_setting('app.workflow', true), 'off') = 'on';
$$;

-- Business rule 2/3/6/8: who may change an episode, and when.
-- Content is frozen once submitted, for EVERY role including ADMIN -- QC must
-- review exactly what was submitted. Reopening is an explicit, logged action.
create or replace function app.can_edit_episode(p_episode_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
           when app.current_role() is null then false
           when e.status not in ('DRAFT', 'REJECTED') then false
           when app.current_role() in ('ADMIN', 'PRODUCER') then true
           when app.current_role() = 'RJ'
             then (e.created_by = auth.uid() or e.assigned_rj = auth.uid())
           else false
         end
  from public.episodes e
  where e.id = p_episode_id;
$$;

comment on function app.can_edit_episode(uuid) is
  'True when the caller may modify the episode and its audio right now.';

-- -----------------------------------------------------------------------------
-- Audit logging (business rule 12)
-- -----------------------------------------------------------------------------
create or replace function app.log(
  p_action      text,
  p_entity_type text,
  p_entity_id   uuid,
  p_metadata    jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid;
begin
  -- Keep the FK satisfied even if the JWT belongs to a user with no profile yet.
  select p.id into v_user from public.profiles p where p.id = auth.uid();

  insert into public.activity_logs (user_id, action, entity_type, entity_id, metadata)
  values (v_user, p_action, p_entity_type, p_entity_id, coalesce(p_metadata, '{}'::jsonb));
end;
$$;

-- -----------------------------------------------------------------------------
-- updated_at
-- -----------------------------------------------------------------------------
create or replace function app.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger programs_set_updated_at    before update on public.programs
  for each row execute function app.set_updated_at();
create trigger episodes_set_updated_at    before update on public.episodes
  for each row execute function app.set_updated_at();
create trigger audio_files_set_updated_at before update on public.audio_files
  for each row execute function app.set_updated_at();
create trigger schedules_set_updated_at   before update on public.schedules
  for each row execute function app.set_updated_at();
create trigger profiles_set_updated_at    before update on public.profiles
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- Auth integration: create a profile for every new auth user
-- -----------------------------------------------------------------------------
create or replace function app.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role public.user_role := 'RJ';
  v_claim text;
begin
  -- SECURITY: raw_user_meta_data is supplied by the signing-up user and must
  -- never decide a role. raw_app_meta_data can only be written with the
  -- service-role key, so it is the one trustworthy source.
  v_claim := new.raw_app_meta_data ->> 'role';
  if v_claim in ('ADMIN', 'PRODUCER', 'RJ', 'QC') then
    v_role := v_claim::public.user_role;
  end if;

  insert into public.profiles (id, full_name, email, role)
  values (
    new.id,
    coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
             split_part(new.email, '@', 1)),
    new.email,
    v_role
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function app.handle_new_user();

-- -----------------------------------------------------------------------------
-- Guard: privilege escalation through profiles
-- -----------------------------------------------------------------------------
create or replace function app.guard_profile_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- Identity columns are owned by auth, not by the app.
  new.id    := old.id;
  new.email := old.email;

  if new.role is distinct from old.role or new.active is distinct from old.active then
    if not app.is_trusted_session() and not app.is_admin() then
      raise exception 'Only an administrator can change a role or activation state'
        using errcode = '42501';
    end if;
    -- An admin must not be able to lock themselves out or self-demote by accident.
    if old.id = auth.uid() then
      raise exception 'You cannot change your own role or activation state'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

create trigger profiles_guard_update
  before update on public.profiles
  for each row execute function app.guard_profile_update();

create or replace function app.log_profile_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.role is distinct from old.role then
    perform app.log('PROFILE_ROLE_CHANGED', 'PROFILE', new.id,
      jsonb_build_object('from', old.role, 'to', new.role, 'email', new.email));
  end if;
  if new.active is distinct from old.active then
    perform app.log(
      case when new.active then 'PROFILE_ACTIVATED' else 'PROFILE_DEACTIVATED' end,
      'PROFILE', new.id, jsonb_build_object('email', new.email));
  end if;
  return null;
end;
$$;

create trigger profiles_log_change
  after update on public.profiles
  for each row execute function app.log_profile_change();

-- -----------------------------------------------------------------------------
-- Guard: episode status may only move through the workflow functions
-- -----------------------------------------------------------------------------
create or replace function app.guard_episode_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_workflow boolean := coalesce(current_setting('app.workflow', true), 'off') = 'on';
begin
  if not v_workflow then
    if new.status is distinct from old.status then
      raise exception
        'Episode status cannot be set directly. Use submit_episode_for_qc / approve_episode / reject_episode / reopen_episode / archive_episode.'
        using errcode = '42501';
    end if;

    -- Content freeze: PENDING_QC, APPROVED and ARCHIVED episodes are immutable.
    if old.status not in ('DRAFT', 'REJECTED') then
      raise exception 'Episode is locked while in status % and cannot be edited', old.status
        using errcode = '42501';
    end if;

    -- Workflow timestamps are not client-writable.
    new.submitted_at := old.submitted_at;
    new.reviewed_at  := old.reviewed_at;
  end if;

  new.created_by := old.created_by;
  new.created_at := old.created_at;
  return new;
end;
$$;

create trigger episodes_guard_update
  before update on public.episodes
  for each row execute function app.guard_episode_update();

-- -----------------------------------------------------------------------------
-- Guard: episodes.audio_file_id must point at audio owned by that episode
-- -----------------------------------------------------------------------------
create or replace function app.validate_episode_audio_pointer()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.audio_file_id is not null
     and not exists (
       select 1 from public.audio_files a
       where a.id = new.audio_file_id and a.episode_id = new.id
     )
  then
    raise exception 'Audio file % does not belong to episode %', new.audio_file_id, new.id
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger episodes_validate_audio_pointer
  before insert or update of audio_file_id on public.episodes
  for each row execute function app.validate_episode_audio_pointer();

-- -----------------------------------------------------------------------------
-- Guard: schedule integrity (business rules 1, 4, 5, 9, 10)
-- -----------------------------------------------------------------------------
create or replace function app.validate_schedule()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_program public.programs%rowtype;
  v_episode public.episodes%rowtype;
  v_relinked boolean;
begin
  select * into v_program from public.programs where id = new.program_id;
  if not found then
    raise exception 'Program % does not exist', new.program_id using errcode = '23503';
  end if;

  v_relinked := tg_op = 'INSERT'
                or new.program_id is distinct from old.program_id
                or new.episode_id is distinct from old.episode_id;

  if v_relinked then
    -- Business rule 9: inactive programs receive no new slots.
    if not v_program.active then
      raise exception 'Program "%" is inactive and cannot be scheduled', v_program.name
        using errcode = '23514';
    end if;

    if new.episode_id is not null then
      select * into v_episode from public.episodes where id = new.episode_id;
      if not found then
        raise exception 'Episode % does not exist', new.episode_id using errcode = '23503';
      end if;

      -- Business rule 1.
      if v_episode.program_id <> new.program_id then
        raise exception 'Episode "%" belongs to a different program', v_episode.title
          using errcode = '23514';
      end if;

      -- Business rule 5. This is the backend enforcement, not a UI check.
      if v_episode.status <> 'APPROVED' then
        raise exception 'Only QC-approved episodes can be scheduled (episode is %)',
          v_episode.status using errcode = '23514';
      end if;

      -- Business rule 4.
      if v_program.requires_audio and v_episode.audio_file_id is null then
        raise exception 'Episode "%" has no audio file and program "%" requires audio',
          v_episode.title, v_program.name using errcode = '23514';
      end if;
    end if;
  end if;

  return new;
end;
$$;

create trigger schedules_validate
  before insert or update on public.schedules
  for each row execute function app.validate_schedule();

-- -----------------------------------------------------------------------------
-- Guard: schedule state machine (business rule 11)
-- -----------------------------------------------------------------------------
create or replace function app.guard_schedule_status()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_workflow boolean := coalesce(current_setting('app.workflow', true), 'off') = 'on';
begin
  if new.status is distinct from old.status then
    if not v_workflow then
      raise exception
        'Schedule status cannot be set directly. Use start_broadcast / end_broadcast / cancel_schedule.'
        using errcode = '42501';
    end if;

    -- A finished or cancelled broadcast never goes back on air.
    if old.status in ('COMPLETED', 'CANCELLED') then
      raise exception 'Schedule is already % and cannot change state', old.status
        using errcode = '42501';
    end if;

    if not (
      (old.status = 'SCHEDULED' and new.status in ('ON_AIR', 'COMPLETED', 'CANCELLED')) or
      (old.status = 'ON_AIR'    and new.status in ('COMPLETED', 'CANCELLED'))
    ) then
      raise exception 'Invalid schedule transition % -> %', old.status, new.status
        using errcode = '42501';
    end if;
  end if;

  new.created_by := old.created_by;
  new.created_at := old.created_at;
  return new;
end;
$$;

create trigger schedules_guard_status
  before update on public.schedules
  for each row execute function app.guard_schedule_status();

-- -----------------------------------------------------------------------------
-- Audit triggers for plain CRUD. Workflow events are logged by their RPCs.
-- Logging lives in the database so it cannot be skipped by a client.
-- -----------------------------------------------------------------------------
create or replace function app.log_program_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    perform app.log('PROGRAM_CREATED', 'PROGRAM', new.id,
      jsonb_build_object('name', new.name, 'category', new.category));
  elsif new.active is distinct from old.active then
    perform app.log(
      case when new.active then 'PROGRAM_ACTIVATED' else 'PROGRAM_DEACTIVATED' end,
      'PROGRAM', new.id, jsonb_build_object('name', new.name));
  else
    perform app.log('PROGRAM_UPDATED', 'PROGRAM', new.id,
      jsonb_build_object('name', new.name));
  end if;
  return null;
end;
$$;

create trigger programs_log
  after insert or update on public.programs
  for each row execute function app.log_program_change();

create or replace function app.log_episode_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    perform app.log('EPISODE_CREATED', 'EPISODE', new.id,
      jsonb_build_object('title', new.title, 'program_id', new.program_id));
  elsif new.status is not distinct from old.status then
    -- Status transitions are logged by the workflow functions with richer detail.
    perform app.log('EPISODE_UPDATED', 'EPISODE', new.id,
      jsonb_build_object('title', new.title));
  end if;
  return null;
end;
$$;

create trigger episodes_log
  after insert or update on public.episodes
  for each row execute function app.log_episode_change();

create or replace function app.log_audio_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    perform app.log('AUDIO_UPLOADED', 'AUDIO_FILE', new.id,
      jsonb_build_object('episode_id', new.episode_id, 'file_name', new.file_name,
                         'file_size', new.file_size));
    return null;
  end if;

  perform app.log('AUDIO_DELETED', 'AUDIO_FILE', old.id,
    jsonb_build_object('episode_id', old.episode_id, 'file_name', old.file_name));
  return null;
end;
$$;

create trigger audio_files_log
  after insert or delete on public.audio_files
  for each row execute function app.log_audio_change();

create or replace function app.log_schedule_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    perform app.log('SCHEDULE_CREATED', 'SCHEDULE', new.id,
      jsonb_build_object('program_id', new.program_id, 'episode_id', new.episode_id,
                         'start_time', new.start_time, 'end_time', new.end_time));
  elsif new.status is not distinct from old.status then
    perform app.log('SCHEDULE_UPDATED', 'SCHEDULE', new.id,
      jsonb_build_object('start_time', new.start_time, 'end_time', new.end_time));
  end if;
  return null;
end;
$$;

create trigger schedules_log
  after insert or update on public.schedules
  for each row execute function app.log_schedule_change();

-- -----------------------------------------------------------------------------
-- Function privileges: SECURITY DEFINER code must not be callable by anon.
-- -----------------------------------------------------------------------------
revoke all on schema app from public;
grant usage on schema app to authenticated, service_role;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to authenticated, service_role;


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000003_workflow_functions.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 03 WORKFLOW FUNCTIONS (RPC) AND READ VIEWS
--
-- These functions exist because each one must be ATOMIC: validate, transition,
-- record a QC decision and write the audit entry, all or nothing. Plain CRUD
-- (create/edit a program, an episode, upload audio) is deliberately NOT wrapped
-- in RPCs -- RLS plus constraints already cover it.
--
-- They are SECURITY DEFINER, so they bypass RLS. That means every one of them
-- re-checks authorisation explicitly. Read the guard block at the top of each.
-- =============================================================================

-- Marks the transaction as "inside the workflow", which is what the guard
-- triggers in migration 02 look for before allowing a status change.
create or replace function app.begin_workflow()
returns void
language sql
set search_path = public, pg_temp
as $$
  select set_config('app.workflow', 'on', true);
$$;

create or replace function app.end_workflow()
returns void
language sql
set search_path = public, pg_temp
as $$
  select set_config('app.workflow', 'off', true);
$$;

-- -----------------------------------------------------------------------------
-- submit_episode_for_qc : DRAFT | REJECTED -> PENDING_QC
-- -----------------------------------------------------------------------------
create or replace function public.submit_episode_for_qc(p_episode_id uuid)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.user_role := app.current_role();
  v_episode public.episodes%rowtype;
  v_program public.programs%rowtype;
begin
  if v_role is null then
    raise exception 'You must be signed in to submit an episode' using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  -- QC reviews content, it does not author it.
  if not (
    v_role in ('ADMIN', 'PRODUCER')
    or (v_role = 'RJ' and (v_episode.created_by = auth.uid()
                           or v_episode.assigned_rj = auth.uid()))
  ) then
    raise exception 'You are not allowed to submit this episode' using errcode = '42501';
  end if;

  if v_episode.status not in ('DRAFT', 'REJECTED') then
    raise exception 'Only draft or rejected episodes can be submitted (episode is %)',
      v_episode.status using errcode = '42501';
  end if;

  select * into v_program from public.programs where id = v_episode.program_id;

  if not v_program.active then
    raise exception 'Program "%" is inactive', v_program.name using errcode = '42501';
  end if;

  -- Business rule 4: no point sending an empty episode to QC.
  if v_program.requires_audio and v_episode.audio_file_id is null then
    raise exception 'Upload the audio file before submitting "%" for QC', v_episode.title
      using errcode = '23514';
  end if;

  perform app.begin_workflow();
  update public.episodes
     set status = 'PENDING_QC',
         submitted_at = now(),
         reviewed_at = null
   where id = p_episode_id
  returning * into v_episode;
  perform app.end_workflow();

  perform app.log('EPISODE_SUBMITTED_FOR_QC', 'EPISODE', v_episode.id,
    jsonb_build_object('title', v_episode.title, 'from_status', 'DRAFT_OR_REJECTED'));

  return v_episode;
end;
$$;

-- -----------------------------------------------------------------------------
-- approve_episode : PENDING_QC -> APPROVED
-- -----------------------------------------------------------------------------
create or replace function public.approve_episode(
  p_episode_id uuid,
  p_comment    text default null
)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.user_role := app.current_role();
  v_episode public.episodes%rowtype;
begin
  -- Business rule 7.
  if v_role is null or v_role not in ('QC', 'ADMIN') then
    raise exception 'Only QC reviewers can approve episodes' using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  if v_episode.status <> 'PENDING_QC' then
    raise exception 'Only episodes pending QC can be approved (episode is %)', v_episode.status
      using errcode = '42501';
  end if;

  insert into public.qc_reviews (episode_id, reviewer_id, decision, comment)
  values (p_episode_id, auth.uid(), 'APPROVED', nullif(btrim(coalesce(p_comment, '')), ''));

  perform app.begin_workflow();
  update public.episodes
     set status = 'APPROVED',
         reviewed_at = now()
   where id = p_episode_id
  returning * into v_episode;
  perform app.end_workflow();

  perform app.log('EPISODE_APPROVED', 'EPISODE', v_episode.id,
    jsonb_build_object('title', v_episode.title, 'comment', p_comment));

  return v_episode;
end;
$$;

-- -----------------------------------------------------------------------------
-- reject_episode : PENDING_QC -> REJECTED (comment is mandatory)
-- -----------------------------------------------------------------------------
create or replace function public.reject_episode(
  p_episode_id uuid,
  p_comment    text
)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.user_role := app.current_role();
  v_episode public.episodes%rowtype;
begin
  if v_role is null or v_role not in ('QC', 'ADMIN') then
    raise exception 'Only QC reviewers can reject episodes' using errcode = '42501';
  end if;

  if char_length(btrim(coalesce(p_comment, ''))) < 5 then
    raise exception 'A rejection must explain what needs fixing (at least 5 characters)'
      using errcode = '23514';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  if v_episode.status <> 'PENDING_QC' then
    raise exception 'Only episodes pending QC can be rejected (episode is %)', v_episode.status
      using errcode = '42501';
  end if;

  insert into public.qc_reviews (episode_id, reviewer_id, decision, comment)
  values (p_episode_id, auth.uid(), 'REJECTED', btrim(p_comment));

  perform app.begin_workflow();
  update public.episodes
     set status = 'REJECTED',
         reviewed_at = now()
   where id = p_episode_id
  returning * into v_episode;
  perform app.end_workflow();

  perform app.log('EPISODE_REJECTED', 'EPISODE', v_episode.id,
    jsonb_build_object('title', v_episode.title, 'comment', btrim(p_comment)));

  return v_episode;
end;
$$;

-- -----------------------------------------------------------------------------
-- reopen_episode : REJECTED | APPROVED -> DRAFT  (business rule 6)
-- -----------------------------------------------------------------------------
create or replace function public.reopen_episode(p_episode_id uuid)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.user_role := app.current_role();
  v_episode public.episodes%rowtype;
  v_blocking integer;
begin
  if v_role is null then
    raise exception 'You must be signed in' using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  if v_episode.status not in ('REJECTED', 'APPROVED') then
    raise exception 'Only rejected or approved episodes can be reopened for editing (episode is %)',
      v_episode.status using errcode = '42501';
  end if;

  if not (
    v_role in ('ADMIN', 'PRODUCER')
    or (v_role = 'RJ' and v_episode.status = 'REJECTED'
        and (v_episode.created_by = auth.uid() or v_episode.assigned_rj = auth.uid()))
  ) then
    raise exception 'You are not allowed to reopen this episode' using errcode = '42501';
  end if;

  -- An approved episode already booked into the schedule cannot be pulled back
  -- without cancelling the slot first, otherwise the schedule would point at
  -- unreviewed content.
  select count(*) into v_blocking
  from public.schedules s
  where s.episode_id = p_episode_id
    and s.status in ('SCHEDULED', 'ON_AIR');

  if v_blocking > 0 then
    raise exception 'Cancel the % scheduled slot(s) for this episode before reopening it', v_blocking
      using errcode = '42501';
  end if;

  perform app.begin_workflow();
  update public.episodes
     set status = 'DRAFT',
         submitted_at = null
   where id = p_episode_id
  returning * into v_episode;
  perform app.end_workflow();

  perform app.log('EPISODE_REOPENED', 'EPISODE', v_episode.id,
    jsonb_build_object('title', v_episode.title));

  return v_episode;
end;
$$;

-- -----------------------------------------------------------------------------
-- archive_episode : anything -> ARCHIVED  (business rule 13: never DELETE)
-- -----------------------------------------------------------------------------
create or replace function public.archive_episode(p_episode_id uuid)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.user_role := app.current_role();
  v_episode public.episodes%rowtype;
  v_blocking integer;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only producers and administrators can archive episodes'
      using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  if v_episode.status = 'ARCHIVED' then
    return v_episode;
  end if;

  select count(*) into v_blocking
  from public.schedules s
  where s.episode_id = p_episode_id
    and s.status in ('SCHEDULED', 'ON_AIR');

  if v_blocking > 0 then
    raise exception 'This episode has % upcoming or live slot(s). Cancel them first.', v_blocking
      using errcode = '42501';
  end if;

  perform app.begin_workflow();
  update public.episodes set status = 'ARCHIVED' where id = p_episode_id
  returning * into v_episode;
  perform app.end_workflow();

  perform app.log('EPISODE_ARCHIVED', 'EPISODE', v_episode.id,
    jsonb_build_object('title', v_episode.title));

  return v_episode;
end;
$$;

-- -----------------------------------------------------------------------------
-- schedule_episode : book an approved episode (or a live slot) into the grid
-- -----------------------------------------------------------------------------
create or replace function public.schedule_episode(
  p_program_id uuid,
  p_episode_id uuid,
  p_start_time timestamptz,
  p_end_time   timestamptz,
  p_notes      text default null
)
returns public.schedules
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role     public.user_role := app.current_role();
  v_schedule public.schedules%rowtype;
  v_clash    public.schedules%rowtype;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only producers and administrators can create schedules'
      using errcode = '42501';
  end if;

  if p_end_time <= p_start_time then
    raise exception 'The end time must be after the start time' using errcode = '23514';
  end if;

  -- Report the clash by name before relying on the exclusion constraint, so the
  -- user gets a useful message instead of a constraint code.
  select * into v_clash
  from public.schedules s
  where s.status <> 'CANCELLED'
    and tstzrange(s.start_time, s.end_time, '[)') && tstzrange(p_start_time, p_end_time, '[)')
  limit 1;

  if found then
    raise exception 'This slot overlaps an existing broadcast from % to %',
      to_char(v_clash.start_time at time zone 'Asia/Kolkata', 'DD Mon HH24:MI'),
      to_char(v_clash.end_time   at time zone 'Asia/Kolkata', 'HH24:MI')
      using errcode = '23P01';
  end if;

  insert into public.schedules (program_id, episode_id, start_time, end_time, notes, created_by)
  values (p_program_id, p_episode_id, p_start_time, p_end_time,
          nullif(btrim(coalesce(p_notes, '')), ''), auth.uid())
  returning * into v_schedule;

  return v_schedule;
end;
$$;

-- -----------------------------------------------------------------------------
-- cancel_schedule
-- -----------------------------------------------------------------------------
create or replace function public.cancel_schedule(
  p_schedule_id uuid,
  p_reason      text default null
)
returns public.schedules
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role     public.user_role := app.current_role();
  v_schedule public.schedules%rowtype;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only producers and administrators can cancel schedules'
      using errcode = '42501';
  end if;

  select * into v_schedule from public.schedules where id = p_schedule_id for update;
  if not found then
    raise exception 'Schedule not found' using errcode = 'P0002';
  end if;

  if v_schedule.status in ('COMPLETED', 'CANCELLED') then
    raise exception 'This slot is already % and cannot be cancelled', v_schedule.status
      using errcode = '42501';
  end if;

  perform app.begin_workflow();

  update public.schedules
     set status = 'CANCELLED',
         notes = coalesce(nullif(btrim(coalesce(p_reason, '')), ''), notes)
   where id = p_schedule_id
  returning * into v_schedule;

  -- If we just cancelled what was on air, the station is no longer on air.
  update public.broadcast_state
     set status = 'OFFLINE', current_schedule_id = null, started_at = null,
         updated_by = auth.uid(), updated_at = now()
   where id and current_schedule_id = p_schedule_id;

  perform app.end_workflow();

  perform app.log('SCHEDULE_CANCELLED', 'SCHEDULE', v_schedule.id,
    jsonb_build_object('reason', p_reason, 'start_time', v_schedule.start_time));

  return v_schedule;
end;
$$;

-- -----------------------------------------------------------------------------
-- start_broadcast / end_broadcast : the station's live switch
-- -----------------------------------------------------------------------------
create or replace function public.start_broadcast(p_schedule_id uuid)
returns public.broadcast_state
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role     public.user_role := app.current_role();
  v_schedule public.schedules%rowtype;
  v_state    public.broadcast_state%rowtype;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER', 'RJ', 'QC') then
    raise exception 'You are not allowed to put the station on air' using errcode = '42501';
  end if;

  select * into v_state from public.broadcast_state where id for update;

  if v_state.status = 'ON_AIR' and v_state.current_schedule_id is distinct from p_schedule_id then
    raise exception 'The station is already on air. End the current broadcast first.'
      using errcode = '42501';
  end if;

  select * into v_schedule from public.schedules where id = p_schedule_id for update;
  if not found then
    raise exception 'Schedule not found' using errcode = 'P0002';
  end if;

  if v_schedule.status = 'ON_AIR' then
    return v_state;
  end if;

  if v_schedule.status <> 'SCHEDULED' then
    raise exception 'Only a scheduled slot can go on air (slot is %)', v_schedule.status
      using errcode = '42501';
  end if;

  perform app.begin_workflow();

  update public.schedules set status = 'ON_AIR' where id = p_schedule_id;

  update public.broadcast_state
     set status = 'ON_AIR',
         current_schedule_id = p_schedule_id,
         started_at = now(),
         updated_by = auth.uid(),
         updated_at = now()
   where id
  returning * into v_state;

  perform app.end_workflow();

  perform app.log('BROADCAST_STARTED', 'BROADCAST', p_schedule_id,
    jsonb_build_object('program_id', v_schedule.program_id,
                       'episode_id', v_schedule.episode_id));

  return v_state;
end;
$$;

create or replace function public.end_broadcast()
returns public.broadcast_state
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role  public.user_role := app.current_role();
  v_state public.broadcast_state%rowtype;
  v_schedule_id uuid;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER', 'RJ', 'QC') then
    raise exception 'You are not allowed to take the station off air' using errcode = '42501';
  end if;

  select * into v_state from public.broadcast_state where id for update;

  if v_state.status = 'OFFLINE' then
    raise exception 'The station is not on air' using errcode = '42501';
  end if;

  v_schedule_id := v_state.current_schedule_id;

  perform app.begin_workflow();

  update public.schedules set status = 'COMPLETED'
   where id = v_schedule_id and status = 'ON_AIR';

  update public.broadcast_state
     set status = 'OFFLINE', current_schedule_id = null, started_at = null,
         updated_by = auth.uid(), updated_at = now()
   where id
  returning * into v_state;

  perform app.end_workflow();

  perform app.log('BROADCAST_ENDED', 'BROADCAST', v_schedule_id, '{}'::jsonb);

  return v_state;
end;
$$;

-- -----------------------------------------------------------------------------
-- sync_broadcast_state : housekeeping, called when a dashboard loads.
-- Closes slots whose end time has passed. This is NOT a playout automation
-- engine -- it only keeps the CMS view of reality honest.
-- -----------------------------------------------------------------------------
create or replace function public.sync_broadcast_state()
returns public.broadcast_state
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_state   public.broadcast_state%rowtype;
  v_closed  uuid[];
begin
  if app.current_role() is null then
    raise exception 'You must be signed in' using errcode = '42501';
  end if;

  perform app.begin_workflow();

  with closed as (
    update public.schedules
       set status = 'COMPLETED'
     where status in ('SCHEDULED', 'ON_AIR')
       and end_time <= now()
    returning id
  )
  select array_agg(id) into v_closed from closed;

  update public.broadcast_state bs
     set status = 'OFFLINE', current_schedule_id = null, started_at = null, updated_at = now()
   where bs.id
     and bs.status = 'ON_AIR'
     and not exists (
       select 1 from public.schedules s
       where s.id = bs.current_schedule_id and s.status = 'ON_AIR'
     );

  perform app.end_workflow();

  if v_closed is not null and array_length(v_closed, 1) > 0 then
    perform app.log('BROADCAST_AUTO_COMPLETED', 'BROADCAST', v_closed[1],
      jsonb_build_object('count', array_length(v_closed, 1)));
  end if;

  select * into v_state from public.broadcast_state where id;
  return v_state;
end;
$$;

-- -----------------------------------------------------------------------------
-- Read views. security_invoker keeps the caller's RLS in force.
-- -----------------------------------------------------------------------------
create or replace view public.v_schedule_details
with (security_invoker = on) as
select
  s.id,
  s.program_id,
  s.episode_id,
  s.start_time,
  s.end_time,
  s.status,
  s.notes,
  s.created_by,
  s.created_at,
  p.name             as program_name,
  p.category         as program_category,
  e.title            as episode_title,
  e.episode_number,
  coalesce(e.host_name, p.host_name) as host_name,
  a.storage_path     as audio_storage_path,
  a.duration_seconds as audio_duration_seconds
from public.schedules s
join public.programs p on p.id = s.program_id
left join public.episodes e on e.id = s.episode_id
left join public.audio_files a on a.id = e.audio_file_id;

create or replace view public.v_current_broadcast
with (security_invoker = on) as
select
  bs.status                as broadcast_status,
  bs.started_at,
  d.id                     as schedule_id,
  d.program_id,
  d.episode_id,
  d.program_name,
  d.episode_title,
  d.host_name,
  d.start_time,
  d.end_time,
  d.status                 as schedule_status,
  d.audio_storage_path
from public.broadcast_state bs
left join public.v_schedule_details d on d.id = bs.current_schedule_id
where bs.id;

create or replace view public.v_next_broadcast
with (security_invoker = on) as
select d.*
from public.v_schedule_details d
where d.status = 'SCHEDULED'
  and d.end_time > now()
order by d.start_time
limit 1;

-- -----------------------------------------------------------------------------
-- Execution privileges
-- -----------------------------------------------------------------------------
revoke execute on function
  public.submit_episode_for_qc(uuid),
  public.approve_episode(uuid, text),
  public.reject_episode(uuid, text),
  public.reopen_episode(uuid),
  public.archive_episode(uuid),
  public.schedule_episode(uuid, uuid, timestamptz, timestamptz, text),
  public.cancel_schedule(uuid, text),
  public.start_broadcast(uuid),
  public.end_broadcast(),
  public.sync_broadcast_state()
from public;

grant execute on function
  public.submit_episode_for_qc(uuid),
  public.approve_episode(uuid, text),
  public.reject_episode(uuid, text),
  public.reopen_episode(uuid),
  public.archive_episode(uuid),
  public.schedule_episode(uuid, uuid, timestamptz, timestamptz, text),
  public.cancel_schedule(uuid, text),
  public.start_broadcast(uuid),
  public.end_broadcast(),
  public.sync_broadcast_state()
to authenticated;

grant select on public.v_schedule_details, public.v_current_broadcast, public.v_next_broadcast
to authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000004_rls_policies.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 04 ROW LEVEL SECURITY
--
-- This file is the real security boundary. The React app only decides what to
-- draw; the database decides what is allowed. Every policy below was written
-- against the assumption that an attacker holds a valid JWT and is calling
-- PostgREST directly with curl.
--
-- Note on FORCE ROW LEVEL SECURITY: it is deliberately NOT used. Tables are
-- owned by `postgres`, and the SECURITY DEFINER workflow functions run as that
-- owner. FORCE would apply policies to the owner too and break them. Clients
-- never connect as the owner -- they connect as `anon` or `authenticated`.
--
-- `anon` gets nothing at all. This is an internal station tool.
-- A deactivated profile makes app.current_role() return NULL, which fails every
-- USING clause below: deactivation is an immediate, database-level cut-off.
-- =============================================================================

alter table public.profiles       enable row level security;
alter table public.programs       enable row level security;
alter table public.episodes       enable row level security;
alter table public.audio_files    enable row level security;
alter table public.qc_reviews     enable row level security;
alter table public.schedules      enable row level security;
alter table public.broadcast_state enable row level security;
alter table public.activity_logs  enable row level security;

-- -----------------------------------------------------------------------------
-- Base grants. Without these, RLS policies never even get evaluated.
-- -----------------------------------------------------------------------------
grant usage on schema public to anon, authenticated, service_role;

revoke all on all tables in schema public from anon;

grant select on all tables in schema public to authenticated;
grant insert, update on public.programs    to authenticated;
grant insert, update on public.episodes    to authenticated;
grant insert, update, delete on public.audio_files to authenticated;
grant insert, update on public.schedules   to authenticated;
grant update on public.profiles            to authenticated;
grant all on all tables in schema public to service_role;

-- =============================================================================
-- profiles
-- =============================================================================
create policy "profiles_select_station_members"
  on public.profiles for select to authenticated
  using (app.current_role() is not null);

-- A user may edit their own name and avatar. The guard trigger in migration 02
-- rejects any attempt to change `role` or `active` without being an admin, and
-- rejects even an admin changing their own -- so self-escalation is impossible
-- through this policy.
create policy "profiles_update_self_or_admin"
  on public.profiles for update to authenticated
  using (id = auth.uid() or app.is_admin())
  with check (id = auth.uid() or app.is_admin());

-- No INSERT policy: profiles are created by the on_auth_user_created trigger.
-- No DELETE policy: users are deactivated, never deleted (business rule 13).

-- =============================================================================
-- programs
-- =============================================================================
create policy "programs_select_station_members"
  on public.programs for select to authenticated
  using (app.current_role() is not null);

create policy "programs_insert_producers"
  on public.programs for insert to authenticated
  with check (app.has_role('ADMIN', 'PRODUCER') and created_by = auth.uid());

create policy "programs_update_producers"
  on public.programs for update to authenticated
  using (app.has_role('ADMIN', 'PRODUCER'))
  with check (app.has_role('ADMIN', 'PRODUCER'));

-- No DELETE policy: deactivate instead.

-- =============================================================================
-- episodes
-- =============================================================================
create policy "episodes_select_station_members"
  on public.episodes for select to authenticated
  using (app.current_role() is not null);

create policy "episodes_insert_content_roles"
  on public.episodes for insert to authenticated
  with check (
    app.has_role('ADMIN', 'PRODUCER', 'RJ')
    and created_by = auth.uid()
    and status = 'DRAFT'
  );

-- app.can_edit_episode() encodes ownership AND the content freeze:
-- only DRAFT/REJECTED episodes are writable, and an RJ only reaches their own
-- or assigned episodes. QC can never write content.
create policy "episodes_update_owner_or_producer"
  on public.episodes for update to authenticated
  using (app.can_edit_episode(id))
  with check (app.can_edit_episode(id));

-- No DELETE policy: archive instead.

-- =============================================================================
-- audio_files
-- =============================================================================
create policy "audio_select_station_members"
  on public.audio_files for select to authenticated
  using (app.current_role() is not null);

create policy "audio_insert_episode_editors"
  on public.audio_files for insert to authenticated
  with check (app.can_edit_episode(episode_id) and uploaded_by = auth.uid());

create policy "audio_update_episode_editors"
  on public.audio_files for update to authenticated
  using (app.can_edit_episode(episode_id))
  with check (app.can_edit_episode(episode_id));

create policy "audio_delete_episode_editors"
  on public.audio_files for delete to authenticated
  using (app.can_edit_episode(episode_id));

-- =============================================================================
-- qc_reviews -- readable by all, written only by approve_episode/reject_episode
-- =============================================================================
create policy "qc_reviews_select_station_members"
  on public.qc_reviews for select to authenticated
  using (app.current_role() is not null);

-- Intentionally no INSERT / UPDATE / DELETE policy. The QC ledger is immutable
-- and can only grow through the SECURITY DEFINER workflow functions.

-- =============================================================================
-- schedules
-- =============================================================================
create policy "schedules_select_station_members"
  on public.schedules for select to authenticated
  using (app.current_role() is not null);

create policy "schedules_insert_producers"
  on public.schedules for insert to authenticated
  with check (app.has_role('ADMIN', 'PRODUCER') and created_by = auth.uid());

-- Times and notes may be edited directly; `status` changes are blocked by the
-- guard trigger and must go through start_broadcast/end_broadcast/cancel_schedule.
create policy "schedules_update_producers"
  on public.schedules for update to authenticated
  using (app.has_role('ADMIN', 'PRODUCER'))
  with check (app.has_role('ADMIN', 'PRODUCER'));

-- No DELETE policy: cancel instead.

-- =============================================================================
-- broadcast_state -- read by everyone, written only by the broadcast functions
-- =============================================================================
create policy "broadcast_state_select_station_members"
  on public.broadcast_state for select to authenticated
  using (app.current_role() is not null);

-- =============================================================================
-- activity_logs -- append-only audit trail
-- =============================================================================
create policy "activity_logs_select_scoped"
  on public.activity_logs for select to authenticated
  using (
    app.has_role('ADMIN', 'PRODUCER')
    or (app.current_role() is not null and user_id = auth.uid())
  );

-- Intentionally no write policy of any kind: only app.log() (SECURITY DEFINER)
-- inserts here, so the audit trail cannot be forged or erased by a client.


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000005_storage.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 05 STORAGE BUCKET AND POLICIES
--
-- Bucket layout:  radio-audio/episodes/{episode_id}/{filename}
--
-- The bucket is PRIVATE. Files are reached through short-lived signed URLs
-- created by the service layer, never through a public URL.
--
-- Storage authorisation reuses exactly the same rule as the table layer:
-- app.can_edit_episode(). A user who cannot edit the episode cannot write,
-- replace or delete its audio, whatever path they type.
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'radio-audio',
  'radio-audio',
  false,
  209715200, -- 200 MB
  array['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav',
        'audio/aac', 'audio/mp4', 'audio/x-m4a', 'audio/ogg']
)
on conflict (id) do update
set public             = excluded.public,
    file_size_limit    = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- Extracts {episode_id} from "episodes/{episode_id}/{filename}".
-- Returns NULL for any other shape, which makes every policy below fail closed.
create or replace function app.storage_episode_id(p_name text)
returns uuid
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select case
           when (string_to_array(p_name, '/'))[1] = 'episodes'
            and (string_to_array(p_name, '/'))[2] ~*
                '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           then ((string_to_array(p_name, '/'))[2])::uuid
         end;
$$;

grant execute on function app.storage_episode_id(text) to authenticated, service_role;

-- storage.objects belongs to supabase_storage_admin and already has RLS enabled
-- on a hosted project, where `postgres` is not its owner. Enable it only if it
-- is actually off, and treat a refusal as "Supabase already manages this".
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'storage.objects'::regclass) then
    execute 'alter table storage.objects enable row level security';
  end if;
exception
  when insufficient_privilege then
    raise notice 'storage.objects RLS is managed by Supabase; leaving it as is';
end;
$$;

-- Dropped first so this file can be re-applied without colliding with policies
-- left behind by an earlier run.
drop policy if exists "radio_audio_read_station_members"    on storage.objects;
drop policy if exists "radio_audio_insert_episode_editors"  on storage.objects;
drop policy if exists "radio_audio_update_episode_editors"  on storage.objects;
drop policy if exists "radio_audio_delete_episode_editors"  on storage.objects;

-- Anyone signed in to the station may listen: QC has to hear the audio it is
-- reviewing, and the schedule view previews what is going out.
create policy "radio_audio_read_station_members"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'radio-audio'
    and app.current_role() is not null
  );

create policy "radio_audio_insert_episode_editors"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'radio-audio'
    and app.can_edit_episode(app.storage_episode_id(name))
  );

create policy "radio_audio_update_episode_editors"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'radio-audio'
    and app.can_edit_episode(app.storage_episode_id(name))
  )
  with check (
    bucket_id = 'radio-audio'
    and app.can_edit_episode(app.storage_episode_id(name))
  );

create policy "radio_audio_delete_episode_editors"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'radio-audio'
    and app.can_edit_episode(app.storage_episode_id(name))
  );


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000006_mp3_only.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 06 RESTRICT AUDIO TO MP3
--
-- Station policy: episode audio must be MP3. Migrations 01 and 05 accepted WAV,
-- M4A, AAC and OGG as well; this narrows both the table constraint and the
-- storage bucket to MP3 only.
--
-- Written as a new migration rather than an edit to 01/05 because those have
-- already been applied to live projects. Applying this to a fresh database on
-- top of them lands in the same place.
--
-- 'audio/mp3' is kept alongside the correct 'audio/mpeg' because some browsers
-- report that non-standard type for a .mp3 file. Both mean MP3.
-- =============================================================================

-- Removing audio from an episode that is past DRAFT is exactly what the status
-- guard exists to prevent, so this maintenance transaction announces itself.
-- Session-scoped (false) rather than transaction-scoped so the file also works
-- when pasted into the Supabase SQL Editor, which may not wrap it in one
-- transaction.
select set_config('app.workflow', 'on', false);

-- -----------------------------------------------------------------------------
-- Clear out any audio that is no longer allowed.
--
-- Existing rows would make the new CHECK constraint fail to apply, so they are
-- removed first. On a station database this only ever affects files uploaded
-- before the MP3 rule; the episodes themselves are untouched and simply end up
-- with no audio, which puts them back in the "upload before QC" state.
-- -----------------------------------------------------------------------------
do $$
declare
  v_paths text[];
  v_count integer;
begin
  select coalesce(array_agg(storage_path), '{}'), count(*)
    into v_paths, v_count
  from public.audio_files
  where mime_type not in ('audio/mpeg', 'audio/mp3');

  if v_count = 0 then
    raise notice 'No non-MP3 audio found.';
    return;
  end if;

  raise notice 'Removing % non-MP3 audio file(s).', v_count;

  -- Detach first: the FK is ON DELETE SET NULL, and that implicit update would
  -- otherwise hit the episode status guard.
  update public.episodes
     set audio_file_id = null
   where audio_file_id in (
     select id from public.audio_files
     where mime_type not in ('audio/mpeg', 'audio/mp3')
   );

  delete from public.audio_files
   where mime_type not in ('audio/mpeg', 'audio/mp3');

  -- Best effort: drop the matching storage rows so no metadata is left pointing
  -- at a file the CMS no longer knows about. storage.objects belongs to
  -- supabase_storage_admin, so a refusal here is not fatal.
  begin
    delete from storage.objects
     where bucket_id = 'radio-audio' and name = any (v_paths);
  exception
    when insufficient_privilege then
      raise notice 'Could not remove storage objects; delete them from the dashboard: %', v_paths;
  end;
end;
$$;

-- -----------------------------------------------------------------------------
-- Narrow the table constraint
-- -----------------------------------------------------------------------------
alter table public.audio_files
  drop constraint if exists audio_files_mime_type_check;

alter table public.audio_files
  drop constraint if exists audio_files_mp3_only;

alter table public.audio_files
  add constraint audio_files_mp3_only
  check (mime_type in ('audio/mpeg', 'audio/mp3'));

comment on column public.audio_files.mime_type is
  'MP3 only. audio/mpeg is correct; audio/mp3 is the alias some browsers send.';

-- -----------------------------------------------------------------------------
-- Narrow the storage bucket. This is enforced by the storage API on upload, so
-- a non-MP3 is rejected before any row is written.
-- -----------------------------------------------------------------------------
update storage.buckets
   set allowed_mime_types = array['audio/mpeg', 'audio/mp3']
 where id = 'radio-audio';

select set_config('app.workflow', 'off', false);


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000007_public_site_and_registration.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 07 PUBLIC HOMEPAGE AND SELF-REGISTRATION
--
-- Two changes, both of which touch the security model, so read the reasoning:
--
-- 1. A public homepage needs anonymous visitors to see what is on air. The
--    tables stay closed to `anon`; instead two narrow views expose a curated
--    handful of columns. They are SECURITY DEFINER views (the PostgreSQL
--    default) so they read past RLS as their owner -- which is exactly why the
--    column and row filters are written into the view body and not left to a
--    policy. Nothing that is not listed below is reachable anonymously.
--
-- 2. Registration is "request access", not "sign up and you are in". A person
--    who registers gets an INACTIVE profile with the lowest role. Because
--    app.current_role() returns NULL for an inactive profile, every existing
--    policy already denies them everything -- no new checks were needed. An
--    administrator activates them from the Users page.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Tell "waiting for approval" apart from "removed from the station".
-- Both are active = false, and an administrator needs to know which is which.
-- -----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists approved_at timestamptz;

comment on column public.profiles.approved_at is
  'When an administrator first activated this account. NULL = still awaiting approval.';

-- Everyone who exists before this migration is already an approved member.
update public.profiles
   set approved_at = coalesce(approved_at, created_at)
 where active;

-- -----------------------------------------------------------------------------
-- New accounts start pending unless they were provisioned with an explicit role
-- -----------------------------------------------------------------------------
create or replace function app.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role     public.user_role := 'RJ';
  v_claim    text;
  v_approved boolean := false;
begin
  -- SECURITY: raw_user_meta_data is supplied by the signing-up user and must
  -- never decide a role. raw_app_meta_data can only be written with the
  -- service-role key, so it is the one trustworthy source -- and its presence
  -- is also what marks an account as deliberately provisioned rather than
  -- self-registered.
  v_claim := new.raw_app_meta_data ->> 'role';
  if v_claim in ('ADMIN', 'PRODUCER', 'RJ', 'QC') then
    v_role := v_claim::public.user_role;
    v_approved := true;
  end if;

  insert into public.profiles (id, full_name, email, role, active, approved_at)
  values (
    new.id,
    coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
             split_part(new.email, '@', 1)),
    new.email,
    v_role,
    v_approved,
    case when v_approved then now() end
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

-- Stamp approved_at the first time an administrator switches someone on.
create or replace function app.record_profile_approval()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.active and not old.active and new.approved_at is null then
    new.approved_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_record_approval on public.profiles;
create trigger profiles_record_approval
  before update on public.profiles
  for each row execute function app.record_profile_approval();

-- -----------------------------------------------------------------------------
-- Public read views.
--
-- SECURITY DEFINER on purpose: `anon` has no table grants at all, so these are
-- the only things it can read, and it can only read the columns written here.
-- No ids beyond the schedule row key, no descriptions, no profile data, no
-- audio paths, nothing about content that has not been broadcast.
-- -----------------------------------------------------------------------------
create or replace view public.v_public_now_playing
with (security_invoker = off) as
select
  bs.status                          as broadcast_status,
  bs.started_at,
  p.name                             as program_name,
  e.title                            as episode_title,
  coalesce(e.host_name, p.host_name) as host_name,
  s.start_time,
  s.end_time
from public.broadcast_state bs
left join public.schedules s on s.id = bs.current_schedule_id
left join public.programs  p on p.id = s.program_id
left join public.episodes  e on e.id = s.episode_id
where bs.id;

comment on view public.v_public_now_playing is
  'Anonymous-safe "what is on air" for the public homepage.';

create or replace view public.v_public_schedule_today
with (security_invoker = off) as
select
  s.id,
  p.name                             as program_name,
  e.title                            as episode_title,
  coalesce(e.host_name, p.host_name) as host_name,
  s.start_time,
  s.end_time,
  s.status
from public.schedules s
join public.programs p on p.id = s.program_id
left join public.episodes e on e.id = s.episode_id
where s.status <> 'CANCELLED'
  -- Station-local day, so "today" means today in Vellore.
  and (s.start_time at time zone 'Asia/Kolkata')::date
      = (now() at time zone 'Asia/Kolkata')::date;

comment on view public.v_public_schedule_today is
  'Anonymous-safe schedule for the current station day. Cancelled slots hidden.';

grant select on public.v_public_now_playing      to anon, authenticated;
grant select on public.v_public_schedule_today   to anon, authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000008_public_shows_and_episodes.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 08 PUBLIC SHOWS AND AIRED EPISODES
--
-- The public homepage gained a "Featured Shows" and a "Latest Uploads" section.
-- Anonymous visitors could previously read only what is on air and today's
-- grid, so those sections had no data source at all.
--
-- Same approach as migration 07: the tables stay closed to `anon`, and two more
-- SECURITY DEFINER views expose a fixed, curated set of columns.
--
-- The rule for episodes is deliberately strict: an episode is public ONLY once
-- it has actually been broadcast (a COMPLETED schedule row exists for it).
-- Being approved, or merely scheduled, is not enough. Unaired content never
-- leaks to the public site, no matter what the frontend asks for.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Active programmes, for the Featured Shows section.
-- No created_by, no timestamps, no inactive shows.
-- -----------------------------------------------------------------------------
create or replace view public.v_public_programs
with (security_invoker = off) as
select
  p.id,
  p.name,
  p.description,
  p.category,
  p.host_name,
  p.artwork_url,
  -- How many of its episodes have actually aired: lets the UI rank shows by
  -- real activity instead of by insertion order.
  (
    select count(distinct s.episode_id)
    from public.schedules s
    where s.program_id = p.id
      and s.status = 'COMPLETED'
      and s.episode_id is not null
  ) as aired_episode_count,
  (
    select max(s.end_time)
    from public.schedules s
    where s.program_id = p.id and s.status = 'COMPLETED'
  ) as last_aired_at
from public.programs p
where p.active;

comment on view public.v_public_programs is
  'Anonymous-safe list of active programmes for the public site.';

-- -----------------------------------------------------------------------------
-- Episodes that have been on air, for the Latest Uploads section.
-- -----------------------------------------------------------------------------
create or replace view public.v_public_recent_episodes
with (security_invoker = off) as
select
  e.id,
  e.title,
  e.description,
  e.episode_number,
  coalesce(e.host_name, p.host_name) as host_name,
  p.id                               as program_id,
  p.name                             as program_name,
  p.category                         as program_category,
  coalesce(a.duration_seconds, e.duration_seconds) as duration_seconds,
  max(s.end_time)                    as aired_at
from public.episodes e
join public.schedules s on s.episode_id = e.id and s.status = 'COMPLETED'
join public.programs  p on p.id = e.program_id
left join public.audio_files a on a.id = e.audio_file_id
where e.status <> 'ARCHIVED'
  and p.active
group by e.id, e.title, e.description, e.episode_number, e.host_name,
         p.id, p.name, p.category, p.host_name, a.duration_seconds, e.duration_seconds;

comment on view public.v_public_recent_episodes is
  'Anonymous-safe archive: only episodes with a COMPLETED broadcast. No storage paths.';

grant select on public.v_public_programs         to anon, authenticated;
grant select on public.v_public_recent_episodes  to anon, authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000009_station_slots.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 09 THE FIXED POINT CHART
--
-- A radio station runs to a Fixed Point Chart: a recurring weekly template that
-- says what occupies each part of the broadcast day. That is NOT the same thing
-- as `schedules`, which records concrete, dated broadcasts of specific episodes.
--
--   station_slots  =  "09:30-11:59 Mon-Fri is the rotating talk block"   (template)
--   schedules      =  "Anubava Medai episode 7 aired 09:30 on 9 Sep"     (fact)
--
-- Keeping them apart matters:
--   * schedules carries an EXCLUDE constraint so two broadcasts can never
--     overlap. The FPC legitimately overlaps -- The Campus Quiz at 17:00 sits
--     inside the 15:00-18:00 rebroadcast. Forcing the chart into `schedules`
--     would make the real chart unstorable.
--   * the chart changes a few times a year; broadcasts change daily.
--
-- Times are `time without time zone` and are ALWAYS station-local (Asia/Kolkata).
-- There is no date here, so there is nothing for a timezone to apply to.
-- =============================================================================

create type public.slot_kind as enum (
  'ANNOUNCEMENT',    -- station idents, opening and closing announcements
  'SEGMENT',         -- a short fixed strand in the morning band
  'ROTATING_BLOCK',  -- a window filled from a pool of programmes
  'REBROADCAST',     -- a repeat of an earlier band
  'FEATURE'          -- a named item sitting inside another slot
);

create table public.station_slots (
  id             uuid primary key default gen_random_uuid(),
  title          text not null check (char_length(btrim(title)) between 2 and 160),
  kind           public.slot_kind not null default 'SEGMENT',
  start_time     time not null,
  end_time       time not null,
  -- ISO day numbers: 1 = Monday ... 7 = Sunday. The chart is Mon-Fri.
  days           smallint[] not null default '{1,2,3,4,5}',
  -- Optional link to the programme that fills this slot. NULL for announcements,
  -- for the rotating block (many programmes share it), and for slots whose chart
  -- text names two alternating strands.
  program_id     uuid references public.programs (id) on delete set null,
  notes          text check (char_length(notes) <= 500),
  effective_from date not null default current_date,
  active         boolean not null default true,
  created_by     uuid references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  constraint station_slots_time_order check (end_time > start_time),
  constraint station_slots_days_present check (array_length(days, 1) between 1 and 7),
  constraint station_slots_days_valid check (
    days <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]
  )
  -- Deliberately NO overlap constraint: see the header. Nested features are
  -- part of how a Fixed Point Chart is written.
);

create index station_slots_start_idx   on public.station_slots (start_time);
create index station_slots_active_idx  on public.station_slots (active, start_time);
create index station_slots_program_idx on public.station_slots (program_id);

comment on table public.station_slots is
  'The Fixed Point Chart: the recurring weekly broadcast template. Station-local times.';
comment on column public.station_slots.days is
  'ISO day numbers, 1 = Monday. The published chart runs Monday to Friday.';

create trigger station_slots_set_updated_at
  before update on public.station_slots
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- Audit
-- -----------------------------------------------------------------------------
create or replace function app.log_station_slot_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    perform app.log('SLOT_CREATED', 'SCHEDULE', new.id,
      jsonb_build_object('title', new.title, 'start_time', new.start_time));
  elsif new.active is distinct from old.active then
    perform app.log(
      case when new.active then 'SLOT_ACTIVATED' else 'SLOT_DEACTIVATED' end,
      'SCHEDULE', new.id, jsonb_build_object('title', new.title));
  else
    perform app.log('SLOT_UPDATED', 'SCHEDULE', new.id,
      jsonb_build_object('title', new.title));
  end if;
  return null;
end;
$$;

create trigger station_slots_log
  after insert or update on public.station_slots
  for each row execute function app.log_station_slot_change();

-- -----------------------------------------------------------------------------
-- RLS: everyone in the station reads it, producers and admins maintain it.
-- -----------------------------------------------------------------------------
alter table public.station_slots enable row level security;

grant select on public.station_slots to authenticated;
grant insert, update on public.station_slots to authenticated;
grant all on public.station_slots to service_role;

create policy "slots_select_station_members"
  on public.station_slots for select to authenticated
  using (app.current_role() is not null);

create policy "slots_insert_producers"
  on public.station_slots for insert to authenticated
  with check (app.has_role('ADMIN', 'PRODUCER') and created_by = auth.uid());

create policy "slots_update_producers"
  on public.station_slots for update to authenticated
  using (app.has_role('ADMIN', 'PRODUCER'))
  with check (app.has_role('ADMIN', 'PRODUCER'));

-- No DELETE policy: a retired slot is deactivated so the chart's history stays.

-- -----------------------------------------------------------------------------
-- Public view -- the chart is published information, so this is the one part of
-- the station that anonymous visitors are meant to see in full.
-- -----------------------------------------------------------------------------
create or replace view public.v_public_fixed_point_chart
with (security_invoker = off) as
select
  s.id,
  s.title,
  s.kind,
  s.start_time,
  s.end_time,
  s.days,
  s.notes,
  s.effective_from,
  p.name     as program_name,
  p.category as program_category
from public.station_slots s
left join public.programs p on p.id = s.program_id and p.active
where s.active
order by s.start_time, s.end_time;

comment on view public.v_public_fixed_point_chart is
  'The published Fixed Point Chart. Readable by anonymous visitors.';

grant select on public.v_public_fixed_point_chart to anon, authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000010_real_station_lineup.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 10 THE REAL STATION LINE-UP
--
-- The actual programmes and Fixed Point Chart for VIT Community Radio 90.8,
-- transcribed from the published chart "W.E.F 25th August 2026".
--
-- This is a DATA migration, not a schema one, and it carries real operational
-- data rather than the development samples in seed.sql. It is idempotent:
--   * programmes conflict on the existing unique lower(btrim(name)) index
--   * the chart inserts only if no chart for that effective date is present
-- so running it twice changes nothing.
--
-- Programme names are transcribed exactly as printed on the chart, including
-- "Vallunar Paarvai" -- if the intended spelling is "Valluvar Paarvai", rename
-- it in the CMS rather than editing this file.
-- =============================================================================

-- Attribute the rows to an administrator if one exists; NULL is acceptable and
-- simply means "created during setup".
create temporary table if not exists _setup_actor as
select id from public.profiles where role = 'ADMIN' order by created_at limit 1;

-- -----------------------------------------------------------------------------
-- Programmes. Durations reflect the chart: the morning strands are five-minute
-- segments, the rotating talk programmes share the 09:30-11:59 window.
-- -----------------------------------------------------------------------------
insert into public.programs (name, description, category, default_duration_minutes, requires_audio, active, created_by)
select v.name, v.description, v.category, v.minutes, true, true, (select id from _setup_actor)
from (values
  -- Morning band, 09:05 - 09:30
  ('Vanakkam Vellore',        'Morning welcome for Vellore and the VIT campus.',                    'CAMPUS',       5),
  ('Andru Indru',             'Then and now: a look back at the day in history.',                   'HISTORY',      5),
  ('Dhinam Oru Thiravukool',  'A key idea a day.',                                                  'KNOWLEDGE',    5),
  ('Manvaasanai',             'The scent of the soil: folk and rural life.',                        'CULTURE',      5),
  ('Dhinam Oru Velan Seithi', 'A daily bulletin for the farming community.',                        'AGRICULTURE',  5),
  ('Sevichelvam',             'The wealth of listening.',                                           'CULTURE',      5),
  ('Data Chunks',             'Short data and technology briefings.',                               'TECHNOLOGY',   5),

  -- Rotating block, 09:30 - 11:59
  ('Anubava Medai',           'The experience stage: people on what they have lived through.',      'TALK',        30),
  ('Arivom Aayiram',          'A thousand things worth knowing.',                                   'KNOWLEDGE',   30),
  ('Exchange of Ideas',       'Conversation across disciplines and departments.',                   'TALK',        30),
  ('Experts Talk',            'Specialists in conversation on their field.',                        'TALK',        30),
  ('Kaarasaram',              'Sharp, opinionated discussion.',                                     'TALK',        30),
  ('Karuthukalam',            'An open forum for opinion and debate.',                              'TALK',        30),
  ('Maruthuva Neram',         'The medical hour: health advice and discussion.',                    'HEALTH',      30),
  ('Noble Lectures',          'Lectures worth hearing, from campus and beyond.',                    'EDUCATION',   30),
  ('Pallikoodam',             'School: learning, teaching and the classroom.',                      'EDUCATION',   30),
  ('Second Look',             'A closer second look at what deserves it.',                          'REVIEW',      30),
  ('Thiraikadaloodi',         'Across the seas: literature, cinema and journeys.',                  'LITERATURE',  30),
  ('Travel Bonanza',          'Places, journeys and the people met along the way.',                 'TRAVEL',      30),
  ('VIT Achievers',           'The students and staff of VIT, and what they have achieved.',        'CAMPUS',      30),
  ('Vallunar Paarvai',        'A Valluvar-eyed view of everyday life.',                             'LITERATURE',  30),
  ('Special Talks',           'One-off talks that do not fit a regular strand.',                    'TALK',        30),
  ('Special Shows',           'Festival, occasion and outside-broadcast specials.',                 'SPECIAL',     30),
  ('Chatty Chatty',           'Light, unhurried campus conversation.',                              'TALK',        30),

  -- Afternoon feature
  ('The Campus Quiz',         'Can you answer this? The daily campus quiz.',                        'QUIZ',        30)
) as v(name, description, category, minutes)
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- The Fixed Point Chart itself, effective 25 August 2026, Monday to Friday.
--
-- Two slots carry no programme link on purpose: the chart prints them as a pair
-- of alternating strands ("Vanakkam Vellore / Andru Indru"), and the chart text
-- is the authority on what actually goes out.
-- -----------------------------------------------------------------------------
insert into public.station_slots
  (title, kind, start_time, end_time, days, program_id, notes, effective_from, created_by)
select
  v.title,
  v.kind::public.slot_kind,
  v.start_time::time,
  v.end_time::time,
  '{1,2,3,4,5}'::smallint[],
  (select p.id from public.programs p where lower(btrim(p.name)) = lower(v.program_name)),
  v.notes,
  date '2026-08-25',
  (select id from _setup_actor)
from (values
  ('Signature Tune & Radio Anthem',           'ANNOUNCEMENT',   '09:00', '09:05', '',                         null),
  ('Vanakkam Vellore / Andru Indru',          'SEGMENT',        '09:05', '09:10', '',                         'Alternating strands, as printed on the chart.'),
  ('Dhinam Oru Thiravukool',                  'SEGMENT',        '09:10', '09:15', 'Dhinam Oru Thiravukool',   null),
  ('Manvaasanai / Dhinam Oru Velan Seithi',   'SEGMENT',        '09:15', '09:20', '',                         'Alternating strands, as printed on the chart.'),
  ('Sevichelvam',                             'SEGMENT',        '09:20', '09:25', 'Sevichelvam',              null),
  ('Data Chunks',                             'SEGMENT',        '09:25', '09:30', 'Data Chunks',              null),
  ('Rotating programmes',                     'ROTATING_BLOCK', '09:30', '11:59', '',                         'Filled from the rotating pool: Anubava Medai, Arivom Aayiram, Exchange of Ideas, Experts Talk, Kaarasaram, Karuthukalam, Maruthuva Neram, Noble Lectures, Pallikoodam, Second Look, Thiraikadaloodi, Travel Bonanza, VIT Achievers, Vallunar Paarvai, Special Talks, Special Shows, Chatty Chatty.'),
  ('Closing Announcement (Morning)',           'ANNOUNCEMENT',   '11:59', '12:00', '',                        null),
  ('Rebroadcast - I',                          'REBROADCAST',    '12:00', '14:59', '',                        'Repeat of the morning band.'),
  ('Closing Announcement (Afternoon)',         'ANNOUNCEMENT',   '14:59', '15:00', '',                        null),
  ('Rebroadcast - II',                         'REBROADCAST',    '15:00', '18:00', '',                        'Second repeat of the morning band.'),
  ('The Campus Quiz',                          'FEATURE',        '17:00', '17:30', 'The Campus Quiz',         'Sits inside Rebroadcast - II. Printed on the chart as "1700 Hrs - The Campus Quiz, Can you answer this?"'),
  ('Closing Announcement (Evening)',           'ANNOUNCEMENT',   '18:00', '18:05', '',                        'Close of the broadcast day.')
) as v(title, kind, start_time, end_time, program_name, notes)
where not exists (
  select 1 from public.station_slots where effective_from = date '2026-08-25'
);

drop table if exists _setup_actor;


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000011_roles_and_studio_bookings.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 11 EDITOR / SECTION HEAD ROLES, AND STUDIO BOOKING
--
-- Stage A of the production workflow: the two missing roles, the contact details
-- registration now collects, and the studio booking system with every booking
-- rule enforced in SQL.
--
-- WHY THERE IS NO `studio_slots` TABLE
-- The bookable grid (Mon-Fri, 09:00-18:00, 30 minutes, no 13:00-14:00) is a
-- RULE, not data. Materialising ~180 rows a week would create a second source of
-- truth that can drift from the rule, and would need a job to keep extending it.
-- Instead the rule lives in CHECK constraints here, and the calendar is computed
-- from (rule - bookings). A slot exists because the rule says so.
--
-- Double booking is prevented by a UNIQUE constraint on (booking_date,
-- start_time) filtered to live bookings, so two RJs pressing Confirm at the same
-- instant cannot both succeed -- the loser gets a constraint violation, not a
-- corrupted calendar. Application-level checking cannot promise that.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Roles
-- -----------------------------------------------------------------------------
alter type public.user_role add value if not exists 'EDITOR';
alter type public.user_role add value if not exists 'SECTION_HEAD';

comment on type public.user_role is
  'ADMIN, PRODUCER, RJ, QC, EDITOR (cuts audio), SECTION_HEAD (approves scripts).';

-- -----------------------------------------------------------------------------
-- Contact details collected at registration.
-- Phone is optional at the database level because the five seeded accounts and
-- any admin-provisioned user predate the field; the registration form requires
-- it. Format is checked, not merely length.
-- -----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists phone text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'profiles_phone_format'
  ) then
    alter table public.profiles
      add constraint profiles_phone_format check (
        phone is null
        or phone ~ '^[+]?[0-9][0-9 ()-]{6,19}$'
      );
  end if;
end;
$$;

comment on column public.profiles.phone is
  'Contact number collected at registration. Never shown on the public calendar.';

-- =============================================================================
-- Studio bookings
-- =============================================================================
create type public.booking_status as enum (
  'CONFIRMED',
  'CANCELLED',
  'COMPLETED',
  'NO_SHOW'
);

create type public.booking_origin as enum (
  'RJ',             -- booked by the RJ, subject to the 24-hour rule
  'ADMIN_OVERRIDE'  -- booked by an administrator, rule waived, reason required
);

create type public.show_language as enum (
  'TAMIL',
  'ENGLISH',
  'HINDI',
  'TELUGU',
  'MALAYALAM'
);

create type public.script_approval as enum ('YES', 'NO', 'PENDING');

create table public.studio_bookings (
  id            uuid primary key default gen_random_uuid(),

  -- Human-facing reference, e.g. VCR-2026-000123. Filled by a trigger.
  reference     text unique,

  -- Who the studio is booked for. An admin override books on someone's behalf,
  -- so this is not necessarily the person who created the row.
  rj_id         uuid not null references public.profiles (id) on delete restrict,

  booking_date  date not null,
  start_time    time not null,
  end_time      time not null,

  -- Show details captured at booking time.
  show_name     text not null check (char_length(btrim(show_name)) between 2 and 160),
  language      public.show_language not null,
  script_status public.script_approval not null default 'PENDING',
  script_approver text check (char_length(script_approver) <= 120),

  -- Editing: either the RJ edits it themselves, or an editor is requested.
  self_edit     boolean not null default false,
  editor_id     uuid references public.profiles (id) on delete set null,

  status        public.booking_status not null default 'CONFIRMED',
  origin        public.booking_origin not null default 'RJ',
  override_reason text check (char_length(override_reason) <= 500),

  -- Private to the station; never exposed on the public calendar.
  notes         text check (char_length(notes) <= 1000),

  -- Set once the recording exists, tying booking -> show -> audio together.
  episode_id    uuid references public.episodes (id) on delete set null,

  created_by    uuid references public.profiles (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  -- ---- the studio grid, enforced ----
  constraint bookings_time_order check (end_time > start_time),

  -- Exactly 30 minutes.
  constraint bookings_half_hour check (end_time - start_time = interval '30 minutes'),

  -- Starts on a half hour.
  constraint bookings_on_grid check (
    extract(minute from start_time) in (0, 30)
    and extract(second from start_time) = 0
  ),

  -- Operating hours 09:00-18:00.
  constraint bookings_operating_hours check (
    start_time >= time '09:00' and end_time <= time '18:00'
  ),

  -- Lunch 13:00-14:00 is not bookable.
  constraint bookings_not_lunch check (
    start_time < time '13:00' or start_time >= time '14:00'
  ),

  -- Monday to Friday only. ISO dow: 1 = Monday ... 7 = Sunday.
  constraint bookings_weekday_only check (
    extract(isodow from booking_date) between 1 and 5
  ),

  -- An override must say why.
  constraint bookings_override_needs_reason check (
    origin <> 'ADMIN_OVERRIDE'
    or char_length(btrim(coalesce(override_reason, ''))) >= 5
  ),

  -- Either you edit it yourself, or you name an editor -- not both, not neither.
  constraint bookings_editor_choice check (
    (self_edit and editor_id is null) or (not self_edit)
  )
);

-- One live booking per slot. CANCELLED rows are excluded so a cancelled slot is
-- immediately bookable again, while the cancelled row is kept for the audit.
create unique index studio_bookings_slot_key
  on public.studio_bookings (booking_date, start_time)
  where status <> 'CANCELLED';

create index studio_bookings_rj_idx     on public.studio_bookings (rj_id, booking_date desc);
create index studio_bookings_date_idx   on public.studio_bookings (booking_date, start_time);
create index studio_bookings_editor_idx on public.studio_bookings (editor_id)
  where editor_id is not null;
create index studio_bookings_episode_idx on public.studio_bookings (episode_id)
  where episode_id is not null;

comment on table public.studio_bookings is
  'Studio reservations. The bookable grid is a rule (see constraints), not a table.';

create trigger studio_bookings_set_updated_at
  before update on public.studio_bookings
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- Booking reference: VCR-<year>-<six digits>, allocated per calendar year.
-- -----------------------------------------------------------------------------
create sequence if not exists public.booking_reference_seq;

-- SECURITY DEFINER so the sequence stays owner-only: a client that could call
-- nextval() directly could burn reference numbers and leave gaps in the series.
create or replace function app.assign_booking_reference()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.reference is null then
    new.reference := 'VCR-' || to_char(new.booking_date, 'YYYY') || '-' ||
                     lpad(nextval('public.booking_reference_seq')::text, 6, '0');
  end if;
  return new;
end;
$$;

create trigger studio_bookings_reference
  before insert on public.studio_bookings
  for each row execute function app.assign_booking_reference();

-- -----------------------------------------------------------------------------
-- The 24-hour rule, and who may waive it.
--
-- This is the check that must NOT live only in the browser: an RJ calling
-- PostgREST directly would otherwise book a slot for twenty minutes' time.
-- -----------------------------------------------------------------------------
create or replace function app.enforce_booking_window()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role  public.user_role := app.current_role();
  v_start timestamptz;
begin
  -- The slot's start as a real instant, in station time.
  v_start := (new.booking_date + new.start_time) at time zone 'Asia/Kolkata';

  if new.origin = 'ADMIN_OVERRIDE' then
    -- Only an administrator may waive the rule, and only deliberately.
    if not app.is_trusted_session() and v_role is distinct from 'ADMIN' then
      raise exception 'Only an administrator can create an override booking'
        using errcode = '42501';
    end if;
    return new;
  end if;

  -- Normal bookings: at least 24 hours ahead.
  if v_start < now() + interval '24 hours' then
    raise exception
      'Studio bookings must be made at least 24 hours in advance. For a slot sooner than that, contact the VIT Community Radio administrator.'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

create trigger studio_bookings_window
  before insert on public.studio_bookings
  for each row execute function app.enforce_booking_window();

-- -----------------------------------------------------------------------------
-- An editor must actually be an editor, and an RJ must actually be an RJ.
-- -----------------------------------------------------------------------------
create or replace function app.validate_booking_people()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_editor_role public.user_role;
begin
  if new.editor_id is not null then
    -- Business rule: an RJ cannot nominate themselves as their own editor;
    -- that is what self_edit is for, and it keeps the editor queue honest.
    if new.editor_id = new.rj_id then
      raise exception 'Choose "I will edit it myself" rather than assigning yourself as editor'
        using errcode = '23514';
    end if;

    select role into v_editor_role
    from public.profiles where id = new.editor_id and active;

    if v_editor_role is null then
      raise exception 'That editor account is not active' using errcode = '23503';
    end if;

    if v_editor_role not in ('EDITOR', 'PRODUCER', 'ADMIN') then
      raise exception 'That person is not an editor' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

create trigger studio_bookings_validate_people
  before insert or update on public.studio_bookings
  for each row execute function app.validate_booking_people();

-- -----------------------------------------------------------------------------
-- Audit
-- -----------------------------------------------------------------------------
create or replace function app.log_booking_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    perform app.log(
      case when new.origin = 'ADMIN_OVERRIDE' then 'BOOKING_OVERRIDE_CREATED'
           else 'BOOKING_CREATED' end,
      'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference, 'show_name', new.show_name,
                         'date', new.booking_date, 'start_time', new.start_time,
                         'rj_id', new.rj_id, 'reason', new.override_reason));
  elsif new.status is distinct from old.status then
    perform app.log('BOOKING_' || new.status::text, 'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference, 'show_name', new.show_name));
  elsif new.editor_id is distinct from old.editor_id then
    perform app.log('BOOKING_EDITOR_CHANGED', 'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference, 'editor_id', new.editor_id));
  else
    perform app.log('BOOKING_UPDATED', 'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference));
  end if;
  return null;
end;
$$;

create trigger studio_bookings_log
  after insert or update on public.studio_bookings
  for each row execute function app.log_booking_change();

-- -----------------------------------------------------------------------------
-- RLS
--
-- Everyone signed in can see that a slot is taken (they need to, to book around
-- it), but the private columns are filtered by the public view below for
-- anonymous visitors.
-- -----------------------------------------------------------------------------
alter table public.studio_bookings enable row level security;

grant select on public.studio_bookings to authenticated;
grant insert, update on public.studio_bookings to authenticated;
grant all on public.studio_bookings to service_role;

create policy "bookings_select_station_members"
  on public.studio_bookings for select to authenticated
  using (app.current_role() is not null);

-- An RJ books for themselves only, as a normal booking. Admins may book for
-- anyone; the override path is additionally gated by the window trigger.
create policy "bookings_insert"
  on public.studio_bookings for insert to authenticated
  with check (
    created_by = auth.uid()
    and (
      app.has_role('ADMIN')
      or (
        app.has_role('RJ', 'PRODUCER')
        and rj_id = auth.uid()
        and origin = 'RJ'
      )
    )
  );

-- An RJ may amend their own upcoming booking; admins and producers may amend
-- any. Status transitions are further constrained by the guard below.
create policy "bookings_update"
  on public.studio_bookings for update to authenticated
  using (
    app.has_role('ADMIN', 'PRODUCER')
    or (rj_id = auth.uid() and status = 'CONFIRMED')
  )
  with check (
    app.has_role('ADMIN', 'PRODUCER')
    or (rj_id = auth.uid() and status in ('CONFIRMED', 'CANCELLED'))
  );

-- No DELETE policy anywhere: bookings are cancelled, never erased.

-- -----------------------------------------------------------------------------
-- Public calendar view.
--
-- This is what an anonymous visitor sees. It deliberately carries NO rj name,
-- email, phone, show name, notes or approval information -- only that a slot is
-- taken. Adding a column here is the only way to widen it, which makes widening
-- a deliberate act rather than an accident.
-- -----------------------------------------------------------------------------
create or replace view public.v_public_studio_calendar
with (security_invoker = off) as
select
  b.booking_date,
  b.start_time,
  b.end_time
from public.studio_bookings b
where b.status <> 'CANCELLED'
  and b.booking_date >= current_date - 7;

comment on view public.v_public_studio_calendar is
  'Anonymous-safe studio occupancy: date and time only. No identity, no show details.';

grant select on public.v_public_studio_calendar to anon, authenticated;

-- -----------------------------------------------------------------------------
-- Fix: handle_new_user() had the four original roles hard-coded, so an account
-- provisioned as EDITOR or SECTION_HEAD fell through to an INACTIVE RJ -- the
-- role was silently downgraded and the account never activated.
--
-- Rewritten to validate the claim against the enum itself, so adding a role in
-- future needs no change here.
-- -----------------------------------------------------------------------------
create or replace function app.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role     public.user_role := 'RJ';
  v_claim    text;
  v_approved boolean := false;
begin
  -- SECURITY: raw_user_meta_data is supplied by the signing-up user and must
  -- never decide a role. raw_app_meta_data can only be written with the
  -- service-role key, so it is the one trustworthy source -- and its presence
  -- is also what marks an account as deliberately provisioned rather than
  -- self-registered.
  v_claim := new.raw_app_meta_data ->> 'role';

  if v_claim is not null and exists (
    select 1
    from pg_catalog.pg_enum e
    join pg_catalog.pg_type t on t.oid = e.enumtypid
    where t.typname = 'user_role' and e.enumlabel = v_claim
  ) then
    v_role := v_claim::public.user_role;
    v_approved := true;
  end if;

  insert into public.profiles (id, full_name, email, phone, role, active, approved_at)
  values (
    new.id,
    coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
             split_part(new.email, '@', 1)),
    new.email,
    nullif(btrim(new.raw_user_meta_data ->> 'phone'), ''),
    v_role,
    v_approved,
    case when v_approved then now() end
  )
  on conflict (id) do nothing;

  return new;
end;
$$;


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000012_booking_cancellation_window.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 12 CANCELLATION WINDOW
--
-- WHAT THIS PROTECTS AGAINST
-- Migration 11 lets an RJ update their own CONFIRMED booking, and the RLS
-- WITH CHECK allows the new status to be CANCELLED. Nothing looked at the
-- clock. So an RJ who failed to turn up could cancel the slot afterwards and
-- erase the evidence: the studio sat empty, someone else was refused that time,
-- and the record would end up saying the booking never stood.
--
-- After this migration a booking can only be cancelled by its RJ while the slot
-- is still in the future. Once the slot has started it is the station's record
-- of what happened, and only an administrator or producer can change it (to
-- COMPLETED or NO_SHOW, or to cancel on the RJ's behalf).
--
-- WHY A TRIGGER, NOT AN RPC
-- Cancellation already flows through a plain UPDATE governed by RLS -- there is
-- no cancellation function to extend. A BEFORE UPDATE guard is the same pattern
-- already used by app.guard_schedule_status() and app.guard_episode_update(),
-- so this adds a rule to the existing path instead of a competing one.
--
-- Deliberately additive. Migration 11 is untouched: no policy, constraint,
-- trigger or grant is altered or dropped, and admin behaviour is unchanged.
-- =============================================================================

create or replace function app.guard_booking_status_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.user_role := app.current_role();
  v_starts  timestamptz;
begin
  -- Only status transitions are governed here. Editing notes, the show name or
  -- the editor stays subject to the existing RLS policy alone.
  if new.status is not distinct from old.status then
    return new;
  end if;

  -- Seeds, migrations and service-role maintenance are trusted, and station
  -- staff keep the behaviour they had before this migration.
  if app.is_trusted_session() or v_role in ('ADMIN', 'PRODUCER') then
    return new;
  end if;

  -- The slot's start as a real instant. Booking dates and times are
  -- station-local, and IST has no daylight saving, so this is exact.
  v_starts := (old.booking_date + old.start_time) at time zone 'Asia/Kolkata';

  if v_starts <= now() then
    raise exception
      'This booking has already started, so it can no longer be cancelled here. Contact the VIT Community Radio administrator.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

comment on function app.guard_booking_status_change() is
  'Stops an RJ cancelling a booking after its slot has started. Admins and producers are unaffected.';

create trigger studio_bookings_guard_status
  before update on public.studio_bookings
  for each row execute function app.guard_booking_status_change();


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000013_revoke_anon_on_new_tables.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 13 CLOSE THE anon GRANTS ON LATER TABLES
--
-- WHAT THIS FIXES
-- Migration 04 ran `revoke all on all tables in schema public from anon`, which
-- only affects tables that existed AT THAT MOMENT. Supabase ships a default
-- privilege rule --
--     alter default privileges in schema public grant all on tables
--       to anon, authenticated, service_role;
-- -- so every table created afterwards is born with ALL privileges granted to
-- anon again. `station_slots` (09) and `studio_bookings` (11) were created
-- later and therefore carried SELECT, INSERT, UPDATE, DELETE and TRUNCATE for
-- anonymous visitors.
--
-- Nothing leaked: RLS is enabled on both tables and neither has a policy for
-- anon, so every anonymous read returned zero rows and every write was refused.
-- This is defence in depth, not an incident. But the grant is one accidental
-- permissive policy -- or one `disable row level security` -- away from being a
-- real hole, and the intent of migration 04 was that anon holds nothing.
--
-- Found by inspecting the live database after deploying 08-12. It does not
-- reproduce in the test harness, because PGlite has no Supabase default
-- privileges: there is nothing there to re-grant. That is exactly why this
-- check belongs against a real project.
--
-- NOTE FOR FUTURE MIGRATIONS: any new table in `public` needs its own
-- `revoke all ... from anon`, or it inherits the same grants.
-- =============================================================================

revoke all on public.station_slots from anon;
revoke all on public.studio_bookings from anon;

-- The public views are meant to be readable by anonymous visitors -- that is the
-- whole point of them -- but only readable. They were granted ALL for the same
-- reason, so reset them to SELECT alone.
revoke all on public.v_public_now_playing        from anon;
revoke all on public.v_public_schedule_today     from anon;
revoke all on public.v_public_programs           from anon;
revoke all on public.v_public_recent_episodes    from anon;
revoke all on public.v_public_fixed_point_chart  from anon;
revoke all on public.v_public_studio_calendar    from anon;

grant select on public.v_public_now_playing        to anon;
grant select on public.v_public_schedule_today     to anon;
grant select on public.v_public_programs           to anon;
grant select on public.v_public_recent_episodes    to anon;
grant select on public.v_public_fixed_point_chart  to anon;
grant select on public.v_public_studio_calendar    to anon;


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000014_own_profile_always_readable.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 14 A USER CAN ALWAYS READ THEIR OWN PROFILE
--
-- WHAT THIS FIXES
-- `profiles_select_station_members` (migration 04) gates reads on
-- app.current_role(), which returns NULL for an inactive profile. That is
-- correct for everyone else's data, but it also hid the reader's OWN row -- so
-- a pending registrant could read nothing at all, not even the record that says
-- they are pending.
--
-- The consequence only appears once email confirmation is switched off. With
-- confirmation on, a self-registered account could never obtain a session, so
-- the case was unreachable. Without it the account signs in immediately, and
-- authService.getProfile() -- which is written to say "your access request is
-- still waiting for approval" -- instead received NULL and reported
-- "We could not find that item."
--
-- This adds a second SELECT policy. PostgreSQL ORs permissive policies
-- together, so the existing one is untouched and nothing else widens: the new
-- clause is `id = auth.uid()`, which is the caller's own row and nobody else's.
--
-- Deactivated staff are equally covered, and get the accurate message
-- ("this account has been deactivated") rather than a confusing not-found.
-- =============================================================================

create policy "profiles_select_own_always"
  on public.profiles for select to authenticated
  using (id = auth.uid());

comment on policy "profiles_select_own_always" on public.profiles is
  'A signed-in user can always read their own row, including while pending approval or deactivated.';


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000015_delete_user.sql
-- ###########################################################################


-- =============================================================================
-- 15. Permanently delete an account
--
-- Deactivating an account stops access but leaves the person listed forever,
-- which is wrong for the accounts an open registration form actually collects:
-- typos, duplicates, and people who never came back. Those should be removable.
--
-- Removing an account means deleting the auth.users row, and only the service
-- role can do that over the API. The service-role key must never be in frontend
-- code, so the capability is exposed instead as a SECURITY DEFINER function the
-- browser can call with an ordinary signed-in session. The function is owned by
-- the migration role, so it -- and only it -- reaches into auth.
--
-- The profile disappears by cascade (profiles.id references auth.users on
-- delete cascade), and every other reference is `on delete set null`.
--
-- Which is exactly the danger. Station records outlive people: an episode still
-- happened after the RJ graduates. Silently detaching a year of episodes from
-- their creator is not a delete anyone asked for, so this refuses when anything
-- is attached and says what, leaving Deactivate as the answer for people who
-- did work here. Delete is for accounts that produced nothing.
--
-- Activity logs are deliberately NOT counted. Every account has them from the
-- moment it registers, so counting them would mean nothing is ever deletable.
-- Those rows null their actor and survive as audit history, and the deletion
-- itself is logged with the email so the trail still names who went.
-- =============================================================================

create or replace function public.delete_user(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_profile public.profiles%rowtype;
  v_admins  bigint;
  v_blocks  text[] := '{}';
  v_count   bigint;
begin
  if not app.is_admin() then
    raise exception 'Only an administrator can delete an account'
      using errcode = '42501';
  end if;

  -- The same rule the profile guard trigger enforces for role and activation:
  -- an administrator must not be able to remove themselves.
  if p_user_id = auth.uid() then
    raise exception 'You cannot delete your own account'
      using errcode = '42501';
  end if;

  select * into v_profile from public.profiles where id = p_user_id;
  if not found then
    raise exception 'User not found' using errcode = 'P0002';
  end if;

  -- Never leave the station with no way in.
  if v_profile.role = 'ADMIN' then
    select count(*) into v_admins
      from public.profiles
     where role = 'ADMIN' and active and id <> p_user_id;

    if v_admins = 0 then
      raise exception 'This is the last administrator account and cannot be deleted'
        using errcode = '42501';
    end if;
  end if;

  -- What would be detached or refused. Counted in the order an administrator
  -- would think of them, and reported all at once rather than one per attempt.
  select count(*) into v_count from public.episodes
   where created_by = p_user_id or assigned_rj = p_user_id;
  if v_count > 0 then v_blocks := v_blocks || format('%s episode(s)', v_count); end if;

  select count(*) into v_count from public.studio_bookings
   where rj_id = p_user_id or editor_id = p_user_id or created_by = p_user_id;
  if v_count > 0 then v_blocks := v_blocks || format('%s studio booking(s)', v_count); end if;

  select count(*) into v_count from public.audio_files where uploaded_by = p_user_id;
  if v_count > 0 then v_blocks := v_blocks || format('%s audio file(s)', v_count); end if;

  select count(*) into v_count from public.qc_reviews where reviewer_id = p_user_id;
  if v_count > 0 then v_blocks := v_blocks || format('%s QC review(s)', v_count); end if;

  select count(*) into v_count from public.schedules where created_by = p_user_id;
  if v_count > 0 then v_blocks := v_blocks || format('%s schedule(s)', v_count); end if;

  select count(*) into v_count from public.programs where created_by = p_user_id;
  if v_count > 0 then v_blocks := v_blocks || format('%s programme(s)', v_count); end if;

  select count(*) into v_count from public.station_slots where created_by = p_user_id;
  if v_count > 0 then v_blocks := v_blocks || format('%s chart slot(s)', v_count); end if;

  select count(*) into v_count from public.broadcast_state where updated_by = p_user_id;
  if v_count > 0 then v_blocks := v_blocks || 'the current broadcast state'; end if;

  if array_length(v_blocks, 1) is not null then
    raise exception
      '% has % on the station record. Deactivate the account instead so the station keeps its history.',
      v_profile.full_name, array_to_string(v_blocks, ', ')
      using errcode = '23503';
  end if;

  -- Logged before the row goes, so the email is still available to record.
  perform app.log('PROFILE_DELETED', 'PROFILE', p_user_id, jsonb_build_object(
    'email', v_profile.email,
    'full_name', v_profile.full_name,
    'role', v_profile.role,
    'was_approved', v_profile.approved_at is not null
  ));

  -- Cascades to public.profiles, and to the auth session and identity rows.
  delete from auth.users where id = p_user_id;

  return jsonb_build_object(
    'id', p_user_id,
    'email', v_profile.email,
    'full_name', v_profile.full_name
  );
end;
$$;

comment on function public.delete_user(uuid) is
  'Permanently remove an account that has no station records. Administrators only.';

-- Hosted Supabase grants EXECUTE on new public functions to anon and
-- authenticated by default, and `revoke ... from public` does not undo a grant
-- made to a role by name -- the same trap migration 13 covers for tables. An
-- anon caller has no auth.uid() so app.is_admin() would refuse anyway, but a
-- function that deletes accounts should not be reachable unauthenticated at
-- all, so the grant is removed explicitly rather than left to the guard.
revoke execute on function public.delete_user(uuid) from public;
revoke execute on function public.delete_user(uuid) from anon;
grant  execute on function public.delete_user(uuid) to authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000016_tidy_chart_notes.sql
-- ###########################################################################


-- =============================================================================
-- 16. Take the production notes off the published chart
--
-- Three chart rows carried notes written for whoever was transcribing the
-- printed Fixed Point Chart rather than for a listener reading the site:
--
--   "Alternating strands, as printed on the chart."          (two rows)
--   "Sits inside Rebroadcast - II. Printed on the chart as
--    \"1700 Hrs - The Campus Quiz, Can you answer this?\""
--
-- They explain how the chart was copied, which is of no interest to somebody
-- checking what is on at five o'clock. The remaining notes stay, because they
-- tell a listener something real -- which programmes fill the rotating block,
-- and that the afternoon is a repeat of the morning.
--
-- Cleared here rather than edited into migration 10, which has already been
-- applied: the seed still writes them and this removes them, so a fresh
-- project and the live one end up in the same place.
-- =============================================================================

update public.station_slots
   set notes = null
 where notes is not null
   and (
     notes like 'Alternating strands%'
     or notes like 'Sits inside Rebroadcast%'
   );


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000017_homepage_featured_and_raw_audio.sql
-- ###########################################################################


-- =============================================================================
-- 17. The homepage Top 10, and expiry for audio that never aired
--
-- Two related things, both about which recordings matter and for how long.
--
-- PART A -- homepage_featured_audio
--
-- The front page needs a curated ten, in an order an administrator sets, not
-- "the ten newest". So the order is stored rather than derived.
--
-- Only QC-cleared episodes may be featured. That is not a detail: this station
-- reviews everything before broadcast, and a table that could publish a DRAFT
-- to the front page would be a way round QC. APPROVED and ARCHIVED are the two
-- states that have been through it.
--
-- PART B -- raw audio expiry
--
-- There is no separate raw file in this schema: an episode has exactly one
-- recording. "Raw" therefore means a recording that never got anywhere -- an
-- episode still DRAFT or REJECTED long after it was uploaded.
--
-- Anything that reached QC, was scheduled, went out, or is featured on the
-- front page is out of reach of the sweep, by construction rather than by
-- being careful in application code.
--
-- Storage objects cannot be deleted from SQL on hosted Supabase, so this side
-- only decides WHAT should go and records what went. The deleting is done by a
-- scheduled server-side job holding the service-role key, which calls
-- mark_raw_audio_deleted() once the object is actually gone.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- The retention window, in one place.
-- -----------------------------------------------------------------------------
create or replace function app.raw_audio_retention_days()
returns integer
language sql
immutable
as $$
  select 30;
$$;

comment on function app.raw_audio_retention_days() is
  'How long an unaired recording is kept. Change here, nowhere else.';

-- -----------------------------------------------------------------------------
-- PART A: the curated ten
-- -----------------------------------------------------------------------------
create table public.homepage_featured_audio (
  id            uuid primary key default gen_random_uuid(),

  -- The playable unit is an episode; the audio hangs off it.
  episode_id    uuid not null unique references public.episodes (id) on delete cascade,

  -- One to ten, and the upper bound is what caps the list at ten rows: with a
  -- unique constraint as well, an eleventh has nowhere to go.
  display_order integer not null check (display_order between 1 and 10),

  -- Take an item off the front page without losing its place in the order.
  is_active     boolean not null default true,

  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  -- Deferrable, so a reorder can swap two rows inside one transaction without
  -- tripping over itself halfway through.
  constraint homepage_featured_order_unique
    unique (display_order) deferrable initially deferred
);

comment on table public.homepage_featured_audio is
  'The front page Top 10, in the order an administrator chose.';

create index homepage_featured_order_idx
  on public.homepage_featured_audio (display_order)
  where is_active;

create trigger homepage_featured_touch
  before update on public.homepage_featured_audio
  for each row execute function app.set_updated_at();

-- Only QC-cleared episodes, and only ones that have audio to play.
create or replace function app.guard_featured_episode()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_episode public.episodes%rowtype;
begin
  select * into v_episode from public.episodes where id = new.episode_id;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  if v_episode.status not in ('APPROVED', 'ARCHIVED') then
    raise exception
      'Only QC-approved episodes can appear on the front page (this one is %)',
      v_episode.status
      using errcode = '42501';
  end if;

  if v_episode.audio_file_id is null then
    raise exception 'That episode has no audio, so there is nothing to play'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

create trigger homepage_featured_guard
  before insert or update on public.homepage_featured_audio
  for each row execute function app.guard_featured_episode();

alter table public.homepage_featured_audio enable row level security;

-- Anyone signed in may look; only an administrator may arrange.
create policy homepage_featured_select on public.homepage_featured_audio
  for select to authenticated using (true);

create policy homepage_featured_insert on public.homepage_featured_audio
  for insert to authenticated with check (app.is_admin());

create policy homepage_featured_update on public.homepage_featured_audio
  for update to authenticated using (app.is_admin()) with check (app.is_admin());

create policy homepage_featured_delete on public.homepage_featured_audio
  for delete to authenticated using (app.is_admin());

grant select on public.homepage_featured_audio to authenticated;
grant insert, update, delete on public.homepage_featured_audio to authenticated;
grant all on public.homepage_featured_audio to service_role;
revoke all on public.homepage_featured_audio from anon;

-- -----------------------------------------------------------------------------
-- What the public site reads. A view, so anon never touches the table and the
-- columns on offer are a deliberate list rather than whatever exists.
-- -----------------------------------------------------------------------------
create or replace view public.v_public_top_audio
with (security_invoker = off) as
select
  f.display_order,
  e.id            as episode_id,
  e.title,
  e.description,
  e.host_name,
  e.duration_seconds,
  p.name          as program_name,
  p.category      as program_category,
  a.storage_path,
  a.file_name,
  a.duration_seconds as audio_duration_seconds,
  e.created_at
from public.homepage_featured_audio f
join public.episodes e on e.id = f.episode_id
join public.programs p on p.id = e.program_id
join public.audio_files a on a.id = e.audio_file_id
where f.is_active
  and e.status in ('APPROVED', 'ARCHIVED')
order by f.display_order;

comment on view public.v_public_top_audio is
  'The front page Top 10. Readable by anonymous visitors.';

grant select on public.v_public_top_audio to anon, authenticated;

-- -----------------------------------------------------------------------------
-- PART B: expiry for recordings that never aired
-- -----------------------------------------------------------------------------
alter table public.audio_files
  add column if not exists deleted_at timestamptz;

comment on column public.audio_files.deleted_at is
  'Set when the storage object has actually been removed by the cleanup job.';

create index if not exists audio_files_live_idx
  on public.audio_files (created_at)
  where deleted_at is null;

/**
 * Which recordings the sweep may take.
 *
 * Everything that matters is excluded by a join rather than by remembering to
 * check it: anything past QC, anything scheduled, anything featured, anything
 * already gone.
 */
create or replace function public.raw_audio_candidates()
returns table (
  audio_file_id uuid,
  episode_id    uuid,
  storage_path  text,
  file_name     text,
  file_size     bigint,
  uploaded_at   timestamptz,
  age_days      integer
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    a.id,
    e.id,
    a.storage_path,
    a.file_name,
    a.file_size,
    a.created_at,
    extract(day from now() - a.created_at)::integer
  from public.audio_files a
  join public.episodes e on e.id = a.episode_id
  where a.deleted_at is null
    and e.status in ('DRAFT', 'REJECTED')
    and a.created_at < now() - make_interval(days => app.raw_audio_retention_days())
    and not exists (select 1 from public.schedules s where s.episode_id = e.id)
    and not exists (
      select 1 from public.homepage_featured_audio f where f.episode_id = e.id
    )
  order by a.created_at;
$$;

comment on function public.raw_audio_candidates() is
  'Unaired recordings past the retention window. Read-only; deletes nothing.';

/**
 * Record that a storage object has gone.
 *
 * Called by the cleanup job AFTER the object is actually deleted, so the
 * database never claims a file is gone while it is still sitting in the
 * bucket. Idempotent: running it twice on the same file changes nothing the
 * second time, which is what makes the whole sweep safe to repeat.
 */
create or replace function public.mark_raw_audio_deleted(p_audio_file_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_audio public.audio_files%rowtype;
  v_still_eligible boolean;
begin
  select * into v_audio from public.audio_files where id = p_audio_file_id;
  if not found then
    return false;
  end if;
  if v_audio.deleted_at is not null then
    return false; -- already recorded; nothing to do
  end if;

  -- Check again here rather than trusting the caller: between listing the
  -- candidates and deleting the object, the episode may have been approved.
  select exists (
    select 1 from public.raw_audio_candidates() c where c.audio_file_id = p_audio_file_id
  ) into v_still_eligible;

  if not v_still_eligible then
    raise exception 'That recording is no longer eligible for cleanup'
      using errcode = '42501';
  end if;

  update public.audio_files set deleted_at = now() where id = p_audio_file_id;

  -- The episode keeps its row and its history; it simply has no audio again.
  update public.episodes set audio_file_id = null where audio_file_id = p_audio_file_id;

  insert into public.activity_logs (user_id, action, entity_type, entity_id, metadata)
  values (
    null,
    'RAW_AUDIO_EXPIRED',
    'AUDIO_FILE',
    p_audio_file_id,
    jsonb_build_object(
      'storage_path', v_audio.storage_path,
      'file_name', v_audio.file_name,
      'file_size', v_audio.file_size,
      'retention_days', app.raw_audio_retention_days()
    )
  );

  return true;
end;
$$;

revoke execute on function public.raw_audio_candidates() from public, anon;
revoke execute on function public.mark_raw_audio_deleted(uuid) from public, anon;
grant execute on function public.raw_audio_candidates() to authenticated, service_role;
grant execute on function public.mark_raw_audio_deleted(uuid) to service_role;


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000018_delete_episode.sql
-- ###########################################################################


-- =============================================================================
-- 18. Deleting an episode
--
-- The schema was written so episodes are never deleted -- ARCHIVED exists so a
-- retired episode keeps its history and its logs. That is still the right
-- default, and this does not change it: what follows is a deliberate exception
-- for the case archiving does not cover, a mistake that should never have been
-- a record at all.
--
-- So the rule is: an episode that has been anywhere near the air cannot be
-- deleted. Scheduled, broadcast, reviewed by QC, or on the front page -- all
-- refused, with a message saying to archive instead. What is left is drafts and
-- rejects, which is what people actually want to clear out.
--
-- Storage is not touched here. Objects in the bucket cannot be removed from
-- SQL on hosted Supabase, so the caller deletes them FIRST and then calls this.
-- That order matters and is not interchangeable: deleting the row first strands
-- the object, because the policy that authorises the delete no longer matches
-- anything. This exact mistake has been made in this project before.
-- =============================================================================

create or replace function public.delete_episode(p_episode_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_episode public.episodes%rowtype;
  v_blocks  text[] := '{}';
  v_count   bigint;
  v_audio   jsonb;
begin
  if not app.is_admin() then
    raise exception 'Only an administrator can delete an episode'
      using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  -- Anything that means this episode is part of the station's record.
  if v_episode.status in ('APPROVED', 'ARCHIVED') then
    v_blocks := v_blocks || format('it is %s', lower(v_episode.status::text));
  end if;

  select count(*) into v_count from public.schedules where episode_id = p_episode_id;
  if v_count > 0 then
    v_blocks := v_blocks || format('it is on the schedule %s time(s)', v_count);
  end if;

  select count(*) into v_count from public.qc_reviews where episode_id = p_episode_id;
  if v_count > 0 then
    v_blocks := v_blocks || format('QC has reviewed it %s time(s)', v_count);
  end if;

  select count(*) into v_count
    from public.homepage_featured_audio where episode_id = p_episode_id;
  if v_count > 0 then
    v_blocks := v_blocks || 'it is on the front page';
  end if;

  if array_length(v_blocks, 1) is not null then
    raise exception
      'This episode cannot be deleted because %. Archive it instead, so the station keeps its history.',
      array_to_string(v_blocks, ', and ')
      using errcode = '42501';
  end if;

  -- Reported back so the caller can tell whether it cleared the bucket first.
  select coalesce(
           jsonb_agg(jsonb_build_object('id', a.id, 'storage_path', a.storage_path)),
           '[]'::jsonb
         )
    into v_audio
    from public.audio_files a
   where a.episode_id = p_episode_id;

  -- Logged before the row goes, so the title is still there to record. The log
  -- row outlives the episode: activity_logs.entity_id is deliberately not a
  -- foreign key.
  perform app.log('EPISODE_DELETED', 'EPISODE', p_episode_id, jsonb_build_object(
    'title', v_episode.title,
    'status', v_episode.status,
    'program_id', v_episode.program_id,
    'audio', v_audio
  ));

  -- audio_files cascades from episodes; the storage objects are the caller's.
  delete from public.episodes where id = p_episode_id;

  return jsonb_build_object(
    'id', p_episode_id,
    'title', v_episode.title,
    'audio', v_audio
  );
end;
$$;

comment on function public.delete_episode(uuid) is
  'Permanently remove a draft or rejected episode. Administrators only. Delete its storage objects first.';

-- Hosted Supabase grants EXECUTE on new public functions to anon by default,
-- and `revoke ... from public` does not undo a grant made to a role by name.
revoke execute on function public.delete_episode(uuid) from public;
revoke execute on function public.delete_episode(uuid) from anon;
grant  execute on function public.delete_episode(uuid) to authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000019_booking_to_schedule.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 19 AUTOMATIC SCHEDULE CREATION FROM BOOKINGS
-- =============================================================================

-- 1. Add program_id to studio_bookings
alter table public.studio_bookings
add column if not exists program_id uuid references public.programs (id) on delete restrict;

-- 2. Link existing bookings to a program based on name, or create a dummy one
do $$
declare
  v_dummy_id uuid;
begin
  -- Try to match existing bookings by show_name, if the column exists
  if exists (
    select 1 
    from information_schema.columns 
    where table_schema = 'public' 
      and table_name = 'studio_bookings' 
      and column_name = 'show_name'
  ) then
    execute '
      update public.studio_bookings b
      set program_id = p.id
      from public.programs p
      where lower(btrim(b.show_name)) = lower(btrim(p.name))
        and b.program_id is null;
    ';
  end if;

  -- Create a dummy program for any remaining unmatched bookings
  if exists (select 1 from public.studio_bookings where program_id is null) then
    insert into public.programs (name, category, default_duration_minutes)
    values ('Legacy Bookings', 'GENERAL', 30)
    returning id into v_dummy_id;

    update public.studio_bookings set program_id = v_dummy_id where program_id is null;
  end if;
end;
$$;

-- 3. Make program_id NOT NULL and drop show_name (since program_id replaces it)
-- Note: wrapping alter column set not null isn't directly 'if exists', but it should be fine if already not null.
alter table public.studio_bookings alter column program_id set not null;
alter table public.studio_bookings drop column if exists show_name;

-- 4. Create trigger to automatically insert/cancel a schedule row
create or replace function app.propagate_booking_to_schedule()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_start_time timestamptz;
  v_end_time timestamptz;
begin
  -- Convert date + time to station-local timestamp
  v_start_time := (new.booking_date + new.start_time) at time zone 'Asia/Kolkata';
  v_end_time := (new.booking_date + new.end_time) at time zone 'Asia/Kolkata';

  if tg_op = 'INSERT' then
    if new.status = 'CONFIRMED' then
      -- Do not insert if there is already a schedule (avoids conflict on retry)
      if not exists (
        select 1 from public.schedules 
        where start_time = v_start_time 
          and end_time = v_end_time 
          and status <> 'CANCELLED'
      ) then
        insert into public.schedules (program_id, start_time, end_time, notes, created_by)
        values (
          new.program_id,
          v_start_time,
          v_end_time,
          'Auto-scheduled from booking ' || new.reference,
          new.created_by
        );
      end if;
    end if;
  elsif tg_op = 'UPDATE' then
    -- If a booking is cancelled, cancel the corresponding auto-created schedule
    if new.status = 'CANCELLED' and old.status = 'CONFIRMED' then
      delete from public.schedules
      where start_time = v_start_time
        and end_time = v_end_time
        and status = 'SCHEDULED'
        and notes like 'Auto-scheduled from booking ' || new.reference;
    end if;
  end if;

  return null;
end;
$$;

create trigger studio_bookings_to_schedule
  after insert or update on public.studio_bookings
  for each row execute function app.propagate_booking_to_schedule();

-- 5. Fix app.log_booking_change to not read the deleted show_name column
create or replace function app.log_booking_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    perform app.log(
      case when new.origin = 'ADMIN_OVERRIDE' then 'BOOKING_OVERRIDE_CREATED'
           else 'BOOKING_CREATED' end,
      'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference, 'program_id', new.program_id,
                         'date', new.booking_date, 'start_time', new.start_time,
                         'rj_id', new.rj_id, 'reason', new.override_reason));
  elsif new.status is distinct from old.status then
    perform app.log('BOOKING_' || new.status::text, 'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference, 'program_id', new.program_id));
  elsif new.editor_id is distinct from old.editor_id then
    perform app.log('BOOKING_EDITOR_CHANGED', 'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference, 'editor_id', new.editor_id));
  else
    perform app.log('BOOKING_UPDATED', 'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference));
  end if;
  return null;
end;
$$;


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000020_public_approved_episodes.sql
-- ###########################################################################


create or replace view public.v_public_approved_episodes
with (security_invoker = off) as
select
  e.id            as episode_id,
  e.title,
  e.description,
  coalesce(e.host_name, p.host_name) as host_name,
  e.duration_seconds,
  p.name          as program_name,
  p.category      as program_category,
  a.storage_path,
  a.file_name,
  a.duration_seconds as audio_duration_seconds,
  e.created_at
from public.episodes e
join public.programs p on p.id = e.program_id
join public.audio_files a on a.id = e.audio_file_id
where e.status = 'APPROVED'
  and p.active;

comment on view public.v_public_approved_episodes is
  'All approved episodes with their audio paths, for the Whats New section.';

grant select on public.v_public_approved_episodes to anon, authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20250101000021_podcast_episodes_cache.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 21: PODCAST EPISODES CACHE
--
-- A dedicated cache table for episodes pulled from the public Spotify/Anchor
-- RSS feed.  This is intentionally SEPARATE from the CMS `episodes` table:
--   * `episodes`         = internal CMS content created by RJs/Producers
--   * `podcast_episodes` = public RSS feed snapshot, populated by a sync job
--
-- The RSS GUID is the canonical identifier for deduplication.  The sync
-- process performs an UPSERT keyed on rss_guid so it is safe to run
-- repeatedly and incremental updates only touch changed rows.
-- =============================================================================

create table public.podcast_episodes (
  id            uuid        primary key default gen_random_uuid(),
  -- RSS <guid> — the canonical de-duplication key.
  rss_guid      text        not null unique check (char_length(rss_guid) between 1 and 500),
  title         text        not null check (char_length(title) between 1 and 500),
  description   text,
  -- Raw audio URL from <enclosure url="…">. Never stored locally.
  audio_url     text        not null,
  -- Anchor/Spotify canonical episode page.
  spotify_url   text,
  artwork_url   text,
  -- HH:MM:SS or MM:SS string from <itunes:duration>.
  duration      text,
  pub_date      timestamptz,
  episode_number integer,
  -- ISO-8601 timestamp of the last successful RSS sync pass.
  last_synced_at timestamptz not null default now(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Fast ordered pagination (newest-first is the default).
create index podcast_episodes_pub_date_idx  on public.podcast_episodes (pub_date desc nulls last);
-- Point lookup when checking for stale episodes during sync.
create index podcast_episodes_rss_guid_idx  on public.podcast_episodes (rss_guid);
-- Generic PK lookup.
create index podcast_episodes_id_idx        on public.podcast_episodes (id);

comment on table public.podcast_episodes is
  'Server-side cache of episodes from the Spotify/Anchor RSS feed. '
  'Populated by the sync-podcast-episodes Edge Function. '
  'Never contains audio bytes — only metadata.';

-- ---------------------------------------------------------------------------
-- Auto-update updated_at
-- ---------------------------------------------------------------------------
create or replace function public.touch_podcast_episodes_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger podcast_episodes_updated_at
  before update on public.podcast_episodes
  for each row execute function public.touch_podcast_episodes_updated_at();

-- ---------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------
alter table public.podcast_episodes enable row level security;

-- Anyone (including anonymous visitors) can read cached episode metadata.
create policy "podcast_episodes_public_read"
  on public.podcast_episodes for select
  using (true);

-- Only the service-role key (used by the Edge Function) may write.
-- The anon / authenticated roles cannot insert, update, or delete.
-- No explicit write policy is needed: RLS denies by default for non-service roles.

-- Grant read to anonymous and authenticated users.
grant select on public.podcast_episodes to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Manual sync trigger available to admin users via RPC.
-- The Edge Function is the primary sync mechanism; this RPC is a convenience
-- for admins who want to force an immediate refresh from the dashboard.
-- ---------------------------------------------------------------------------
create or replace function public.admin_trigger_podcast_sync()
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  -- Only ADMIN role may call this.
  if (select role from public.profiles where id = auth.uid()) <> 'ADMIN' then
    raise exception 'Permission denied: admin only';
  end if;

  -- Return last sync metadata so the caller can display it.
  select count(*) into v_count from public.podcast_episodes;
  return json_build_object(
    'cached_episodes', v_count,
    'message', 'Use the Edge Function endpoint to trigger a fresh sync.'
  );
end;
$$;

grant execute on function public.admin_trigger_podcast_sync() to authenticated;

-- ---------------------------------------------------------------------------
-- pg_cron scheduled sync (runs every 20 minutes)
-- Requires the pg_cron extension to be enabled in Supabase Dashboard
-- (Database → Extensions → pg_cron).
--
-- The cron job calls the Edge Function via pg_net (also requires the pg_net
-- extension). If either extension is not available, comment this block out —
-- the Edge Function can still be called manually from the admin dashboard.
-- ---------------------------------------------------------------------------
-- SELECT cron.schedule(
--   'sync-podcast-episodes',
--   '*/20 * * * *',
--   $$
--     SELECT net.http_post(
--       url     := current_setting('app.edge_function_url') || '/sync-podcast-episodes',
--       headers := jsonb_build_object(
--         'Authorization', 'Bearer ' || current_setting('app.service_role_key'),
--         'Content-Type', 'application/json'
--       ),
--       body    := '{}'::jsonb
--     );
--   $$
-- );


-- ###########################################################################
-- SOURCE: supabase/migrations/20260914000000_station_announcements.sql
-- ###########################################################################


-- =============================================================================
-- Station Announcements
-- =============================================================================

create table public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  message text not null,
  status text not null check (status in ('DRAFT', 'PUBLISHED', 'SCHEDULED', 'ARCHIVED')),
  published_at timestamptz,
  scheduled_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz default now() not null,
  updated_at timestamptz default now() not null,
  created_by uuid references public.profiles(id) not null
);

-- RLS
alter table public.announcements enable row level security;

-- Everyone can read announcements (the application filters out drafts/future ones)
create policy "Announcements are readable by everyone"
  on public.announcements for select
  using (true);

-- Only admins and producers can manage announcements
create policy "Announcements are editable by station staff"
  on public.announcements for all
  using (
    exists (
      select 1 from public.profiles
      where profiles.id = auth.uid()
      and profiles.role in ('ADMIN', 'PRODUCER')
    )
  );

-- Helper trigger for updated_at
create or replace function update_announcements_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

create trigger set_announcements_updated_at
  before update on public.announcements
  for each row
  execute function update_announcements_updated_at();


-- ###########################################################################
-- SOURCE: supabase/migrations/20260914000001_gamification.sql
-- ###########################################################################


-- 20260914000001_gamification.sql
CREATE TYPE badge_rarity AS ENUM ('COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY');

CREATE TABLE gamification_badges (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    badge_key TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    requirement TEXT NOT NULL,
    icon TEXT NOT NULL,
    rarity badge_rarity NOT NULL,
    xp INTEGER NOT NULL,
    threshold INTEGER NOT NULL,
    metric TEXT NOT NULL,
    almost_threshold INTEGER,
    active BOOLEAN DEFAULT true NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL
);

CREATE TABLE gamification_levels (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    level INTEGER UNIQUE NOT NULL,
    title TEXT NOT NULL,
    min_xp INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL
);

CREATE TABLE gamification_xp_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    action TEXT UNIQUE NOT NULL,
    description TEXT NOT NULL,
    xp_reward INTEGER NOT NULL,
    active BOOLEAN DEFAULT true NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT now() NOT NULL
);

CREATE TABLE user_gamification_adjustments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    admin_id UUID NOT NULL REFERENCES profiles(id),
    xp_adjustment INTEGER DEFAULT 0 NOT NULL,
    reason TEXT,
    created_at TIMESTAMPTZ DEFAULT now() NOT NULL
);

-- Insert initial Badge Definitions
INSERT INTO gamification_badges (badge_key, name, description, requirement, icon, rarity, xp, threshold, metric, almost_threshold) VALUES
('mic-drop', 'Mic Drop', 'You stepped up to the mic for the first time.', 'Create your first show', 'mic', 'COMMON', 50, 1, 'episodeCount', NULL),
('slot-locked', 'Slot Locked', 'You claimed your place in the broadcast schedule.', 'Book your first studio slot', 'clock', 'COMMON', 50, 1, 'bookingCount', NULL),
('sound-check', 'Sound Check', 'Your audio is in the system. Ready to roll.', 'Upload your first audio file', 'waveform', 'COMMON', 75, 1, 'audioUploadCount', NULL),
('scripted', 'Scripted', 'Your show is ready for review.', 'Submit an episode for QC', 'script', 'COMMON', 50, 1, 'submittedCount', NULL),
('green-light', 'Green Light', 'Quality checked and broadcast-ready.', 'Get your first episode approved', 'signal', 'UNCOMMON', 100, 1, 'approvedCount', NULL),
('tuned-in', 'Tuned In', 'Five shows deep and still broadcasting.', 'Create 5 episodes', 'tuner', 'UNCOMMON', 100, 5, 'episodeCount', 4),
('first-broadcast', 'First Broadcast', 'Your voice hit the airwaves.', 'Have an episode scheduled for broadcast', 'onair', 'UNCOMMON', 100, 1, 'scheduledCount', NULL),
('voice-rising', 'Voice Rising', 'Your quality is consistently broadcast-ready.', 'Get 5 episodes approved', 'rising', 'UNCOMMON', 150, 5, 'approvedCount', 4),
('first-frequency', 'First Frequency', 'Double digits. You found your frequency.', 'Create 10 episodes', 'frequency', 'RARE', 150, 10, 'episodeCount', 8),
('on-a-roll', 'On A Roll', 'Three approved shows this month — you''re on fire.', 'Get 3 episodes approved in one month', 'fire', 'RARE', 150, 3, 'monthlyApproved', 2),
('frequency-familiar', 'Frequency Familiar', 'The studio knows your name.', 'Book 10 studio slots', 'clock', 'RARE', 150, 10, 'bookingCount', 8),
('request-line', 'Request Line', 'You keep submitting and the station keeps listening.', 'Submit 5 episodes for QC', 'signal', 'RARE', 200, 5, 'submittedCount', 4),
('station-voice', 'Station Voice', 'Fifteen episodes. You''re part of the station now.', 'Create 15 episodes', 'mic', 'RARE', 200, 15, 'episodeCount', 13),
('campus-shout', 'Campus Shout', 'Twenty shows — VIT Community Radio is louder because of you.', 'Create 20 episodes', 'broadcast', 'EPIC', 200, 20, 'episodeCount', 18),
('frequency-hunter', 'Frequency Hunter', 'Ten approved episodes. You hunt the perfect signal.', 'Get 10 episodes approved', 'frequency', 'EPIC', 250, 10, 'approvedCount', 8),
('locked-to-the-frequency', 'Locked To The Frequency', 'Twenty bookings. The studio slot is basically yours.', 'Book 20 studio slots', 'lock', 'EPIC', 200, 20, 'bookingCount', 18),
('voice-of-vit', 'Voice Of VIT', 'Twenty-five shows. You ARE the voice of VIT.', 'Create 25 episodes', 'mic', 'EPIC', 250, 25, 'episodeCount', 23),
('radio-devotion', 'Radio Devotion', 'Thirty bookings. This isn''t a hobby — it''s a calling.', 'Book 30 studio slots', 'broadcast', 'LEGENDARY', 300, 30, 'bookingCount', 27),
('radio-legend', 'Radio Legend', 'Fifty episodes. Your legacy is woven into VIT Community Radio.', 'Create 50 episodes', 'legend', 'LEGENDARY', 500, 50, 'episodeCount', 45)
ON CONFLICT (badge_key) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  requirement = EXCLUDED.requirement,
  icon = EXCLUDED.icon,
  rarity = EXCLUDED.rarity,
  xp = EXCLUDED.xp,
  threshold = EXCLUDED.threshold,
  metric = EXCLUDED.metric,
  almost_threshold = EXCLUDED.almost_threshold;

-- Insert Levels
INSERT INTO gamification_levels (level, title, min_xp) VALUES
(1, 'Radio Newcomer', 0),
(2, 'Signal Seeker', 100),
(3, 'Frequency Finder', 250),
(4, 'Radio Regular', 500),
(5, 'Rising Voice', 850),
(6, 'Broadcast Veteran', 1300),
(7, 'Station Pillar', 1900),
(8, 'Radio Legend', 2700)
ON CONFLICT (level) DO UPDATE SET
  title = EXCLUDED.title,
  min_xp = EXCLUDED.min_xp;

-- Insert XP Rules (based on leaderboardService.ts)
INSERT INTO gamification_xp_rules (action, description, xp_reward) VALUES
('EPISODE_CREATE', 'Create a new show', 10),
('EPISODE_QC_SUBMIT', 'Submit show for QC', 5),
('EPISODE_QC_APPROVE', 'Show is approved', 25),
('STUDIO_BOOKING', 'Book a studio slot', 15)
ON CONFLICT (action) DO UPDATE SET
  description = EXCLUDED.description,
  xp_reward = EXCLUDED.xp_reward;

-- RLS
ALTER TABLE gamification_badges ENABLE ROW LEVEL SECURITY;
ALTER TABLE gamification_levels ENABLE ROW LEVEL SECURITY;
ALTER TABLE gamification_xp_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_gamification_adjustments ENABLE ROW LEVEL SECURITY;

-- Policies
CREATE POLICY "Public read badges" ON gamification_badges FOR SELECT USING (true);
CREATE POLICY "Admin write badges" ON gamification_badges FOR ALL USING (
  EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'ADMIN')
);

CREATE POLICY "Public read levels" ON gamification_levels FOR SELECT USING (true);
CREATE POLICY "Admin write levels" ON gamification_levels FOR ALL USING (
  EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'ADMIN')
);

CREATE POLICY "Public read xp rules" ON gamification_xp_rules FOR SELECT USING (true);
CREATE POLICY "Admin write xp rules" ON gamification_xp_rules FOR ALL USING (
  EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'ADMIN')
);

CREATE POLICY "Public read own adjustments" ON user_gamification_adjustments FOR SELECT USING (
  user_id = auth.uid()
);
CREATE POLICY "Admin read all adjustments" ON user_gamification_adjustments FOR SELECT USING (
  EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'ADMIN')
);
CREATE POLICY "Admin write adjustments" ON user_gamification_adjustments FOR ALL USING (
  EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'ADMIN')
);

-- Realtime replication
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE gamification_badges, gamification_levels, gamification_xp_rules;
  END IF;
END $$;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260914000002_admin_schedule_delete.sql
-- ###########################################################################


create policy "schedules_delete_admin"
  on public.schedules for delete to authenticated
  using (app.has_role('ADMIN'));


-- ###########################################################################
-- SOURCE: supabase/migrations/20260914000003_user_badges.sql
-- ###########################################################################


-- 20260914000003_user_badges.sql
CREATE TABLE user_badges (
    user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    badge_key TEXT NOT NULL,
    earned_at TIMESTAMPTZ DEFAULT now() NOT NULL,
    PRIMARY KEY (user_id, badge_key)
);

ALTER TABLE user_badges ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users read own user_badges" ON user_badges FOR SELECT USING (
    user_id = auth.uid()
);

CREATE POLICY "Admin read all user_badges" ON user_badges FOR SELECT USING (
    EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'ADMIN')
);

CREATE POLICY "Users insert own user_badges" ON user_badges FOR INSERT WITH CHECK (
    user_id = auth.uid()
);

-- Insert the 'first-signal' badge definition if it doesn't already exist
INSERT INTO gamification_badges (badge_key, name, description, requirement, icon, rarity, xp, threshold, metric)
VALUES ('first-signal', 'First Signal', 'Welcome to VIT Community Radio! You signed in for the first time.', 'Sign in to the CMS', 'zap', 'COMMON', 25, 1, 'signInCount')
ON CONFLICT (badge_key) DO NOTHING;

-- Realtime replication
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE user_badges;
  END IF;
END $$;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260914000004_episode_isolation.sql
-- ###########################################################################


-- 20260914000004_episode_isolation.sql

-- Drop the old overly permissive policy
DROP POLICY IF EXISTS "episodes_select_station_members" ON public.episodes;

-- Create the new, strict policy
CREATE POLICY "episodes_select_isolated"
  ON public.episodes FOR SELECT TO authenticated
  USING (
    app.has_role('ADMIN', 'PRODUCER', 'QC')
    OR created_by = auth.uid()
    OR assigned_rj = auth.uid()
  );


-- ###########################################################################
-- SOURCE: supabase/migrations/20260914000005_studio_booking_requests.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- STUDIO BOOKING REQUESTS
-- =============================================================================

create type public.booking_request_status as enum (
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED'
);

create table public.studio_booking_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  program_id uuid not null references public.programs(id) on delete restrict,
  booking_date date not null,
  start_time time not null,
  end_time time not null,
  language public.show_language not null,
  script_status public.script_approval not null,
  script_approver uuid references public.profiles(id) on delete restrict,
  self_edit boolean not null,
  editor_id uuid references public.profiles(id) on delete restrict,
  notes text,
  status public.booking_request_status not null default 'PENDING',
  rejection_reason text,
  reviewed_by uuid references public.profiles(id) on delete restrict,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Protect against duplicate pending requests for the same slot
create unique index idx_studio_booking_requests_duplicate_pending
  on public.studio_booking_requests (user_id, booking_date, start_time)
  where status = 'PENDING';

-- RLS
alter table public.studio_booking_requests enable row level security;

-- RJ can view their own requests
create policy "Users can view their own booking requests"
  on public.studio_booking_requests for select
  using (user_id = auth.uid());

-- Admin/Producer can view all requests
create policy "Station staff can view all booking requests"
  on public.studio_booking_requests for select
  using (app.current_role() in ('ADMIN', 'PRODUCER'));

-- RJ can insert their own requests
create policy "Users can insert their own booking requests"
  on public.studio_booking_requests for insert
  with check (
    user_id = auth.uid()
    and status = 'PENDING'
  );

-- RJ can update their own pending requests (to cancel them)
create policy "Users can cancel their own pending requests"
  on public.studio_booking_requests for update
  using (
    user_id = auth.uid()
    and status = 'PENDING'
  )
  with check (
    status = 'CANCELLED'
  );

-- Admin/Producer can update any request
create policy "Station staff can manage booking requests"
  on public.studio_booking_requests for update
  using (app.current_role() in ('ADMIN', 'PRODUCER'));


-- ###########################################################################
-- SOURCE: supabase/migrations/20260914000006_fix_script_approver.sql
-- ###########################################################################


alter table public.studio_booking_requests
drop constraint if exists studio_booking_requests_script_approver_fkey;

alter table public.studio_booking_requests
alter column script_approver type text;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260914000008_episode_id_sequence.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS
-- Add permanent unique episode_id sequence to episodes
-- =============================================================================

-- 1. Create a sequence for the episode ID
CREATE SEQUENCE IF NOT EXISTS public.episode_id_seq START 1;
GRANT USAGE ON SEQUENCE public.episode_id_seq TO authenticated;
GRANT USAGE ON SEQUENCE public.episode_id_seq TO service_role;

-- 2. Add the column to the episodes table (initially allowing NULL)
ALTER TABLE public.episodes ADD COLUMN episode_id TEXT;

-- 3. Safely backfill existing episodes
-- We process them in chronological order of creation to maintain timeline consistency
DO $$
DECLARE
  ep_record RECORD;
  seq_val INT;
BEGIN
  -- Bypass the episode lock trigger to backfill APPROVED/PENDING_QC episodes
  PERFORM set_config('app.workflow', 'on', true);
  
  FOR ep_record IN SELECT id FROM public.episodes ORDER BY created_at ASC
  LOOP
    seq_val := nextval('public.episode_id_seq');
    UPDATE public.episodes
    SET episode_id = 'VITCR-EP-' || LPAD(seq_val::text, 4, '0')
    WHERE id = ep_record.id;
  END LOOP;
END $$;

-- 4. Apply constraints now that all rows have a value
ALTER TABLE public.episodes ALTER COLUMN episode_id SET NOT NULL;
ALTER TABLE public.episodes ADD CONSTRAINT episodes_episode_id_unique UNIQUE (episode_id);

CREATE OR REPLACE FUNCTION public.assign_episode_id()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.episode_id IS NULL THEN
    NEW.episode_id := 'VITCR-EP-' || LPAD(nextval('public.episode_id_seq')::text, 4, '0');
  END IF;
  RETURN NEW;
END;
$$;

-- 6. Create the trigger
CREATE TRIGGER tr_episodes_assign_episode_id
BEFORE INSERT ON public.episodes
FOR EACH ROW
EXECUTE FUNCTION public.assign_episode_id();


-- ###########################################################################
-- SOURCE: supabase/migrations/20260914000009_admin_booking_delete.sql
-- ###########################################################################


create policy "studio_bookings_delete_admin"
  on public.studio_bookings for delete to authenticated
  using (app.is_admin());


-- ###########################################################################
-- SOURCE: supabase/migrations/20260914000010_weekend_bookings.sql
-- ###########################################################################


-- Drop the constraint that restricts studio bookings to weekdays
alter table public.studio_bookings drop constraint if exists bookings_weekday_only;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260915000001_admin_audio_upload.sql
-- ###########################################################################


-- Drop existing policies that restrict audio file operations to editable episodes
drop policy if exists "audio_insert_episode_editors" on public.audio_files;
drop policy if exists "audio_update_episode_editors" on public.audio_files;
drop policy if exists "audio_delete_episode_editors" on public.audio_files;

-- Recreate policies allowing Admins to manage audio files anytime, while restricting others
create policy "audio_insert_episode_editors"
  on public.audio_files for insert to authenticated
  with check ((app.is_admin() or app.can_edit_episode(episode_id)) and uploaded_by = auth.uid());

create policy "audio_update_episode_editors"
  on public.audio_files for update to authenticated
  using (app.is_admin() or app.can_edit_episode(episode_id))
  with check (app.is_admin() or app.can_edit_episode(episode_id));

create policy "audio_delete_episode_editors"
  on public.audio_files for delete to authenticated
  using (app.is_admin() or app.can_edit_episode(episode_id));

-- Function for Admins to explicitly attach an audio file to a locked episode
create or replace function public.admin_attach_audio(
  p_episode_id uuid,
  p_audio_file_id uuid,
  p_target_column text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_episode_exists boolean;
begin
  if not app.is_admin() then
    raise exception 'Only administrators can force-attach audio to locked episodes'
      using errcode = '42501';
  end if;

  if p_target_column not in ('audio_file_id', 'final_audio_file_id') then
    raise exception 'Invalid target column: %', p_target_column
      using errcode = '22023';
  end if;

  select exists (select 1 from public.episodes where id = p_episode_id) into v_episode_exists;
  if not v_episode_exists then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  -- Bypass the content freeze trigger
  perform set_config('app.workflow', 'on', true);

  if p_target_column = 'audio_file_id' then
    update public.episodes set audio_file_id = p_audio_file_id where id = p_episode_id;
  else
    update public.episodes set final_audio_file_id = p_audio_file_id where id = p_episode_id;
  end if;

  -- Log the explicit action
  perform app.log(
    'ADMIN_ATTACHED_AUDIO',
    'episodes',
    p_episode_id,
    jsonb_build_object(
      'audio_file_id', p_audio_file_id,
      'target_column', p_target_column,
      'admin_id', auth.uid()
    )
  );
  
  -- We don't strictly need to reset app.workflow because it is scoped to the transaction (true parameter above).
end;
$$;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260915000002_leaderboard_rpc.sql
-- ###########################################################################


-- 20260915000002_leaderboard_rpc.sql

CREATE OR REPLACE FUNCTION public.get_leaderboard_data()
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  res json;
BEGIN
  SELECT json_build_object(
    'profiles', (SELECT COALESCE(json_agg(row_to_json(p)), '[]'::json) FROM (SELECT id, full_name FROM profiles WHERE active = true AND role != 'ADMIN') p),
    'episodes', (SELECT COALESCE(json_agg(row_to_json(e)), '[]'::json) FROM (SELECT id, created_by, status, submitted_at, created_at, reviewed_at, audio_file_id FROM episodes WHERE created_by IS NOT NULL) e),
    'bookings', (SELECT COALESCE(json_agg(row_to_json(b)), '[]'::json) FROM (SELECT id, rj_id, created_at FROM studio_bookings WHERE status != 'CANCELLED' AND rj_id IS NOT NULL) b),
    'schedules', (SELECT COALESCE(json_agg(row_to_json(s)), '[]'::json) FROM (SELECT id, created_by FROM schedules WHERE created_by IS NOT NULL) s),
    'user_badges', (SELECT COALESCE(json_agg(row_to_json(ub)), '[]'::json) FROM (SELECT user_id, badge_key, earned_at FROM user_badges) ub),
    'xp_rules', (SELECT COALESCE(json_agg(row_to_json(xr)), '[]'::json) FROM (SELECT action, xp_reward FROM gamification_xp_rules WHERE active = true) xr),
    'adjustments', (SELECT COALESCE(json_agg(row_to_json(a)), '[]'::json) FROM (SELECT user_id, xp_adjustment, created_at FROM user_gamification_adjustments) a)
  ) INTO res;
  
  RETURN res;
END;
$$;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260915000003_allow_booking_program_creation.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- ALLOW ALL USERS TO CREATE PROGRAMS FOR BOOKINGS
-- =============================================================================

-- 1. Allow all authenticated users (including RJ) to create programs
-- when booking custom shows or special links.
drop policy if exists "programs_insert_producers" on public.programs;

create policy "programs_insert_authenticated"
  on public.programs for insert to authenticated
  with check (created_by = auth.uid());

-- 2. Ensure fallback programs exist for "Other Show" and "Special Link"
insert into public.programs (name, description, category, default_duration_minutes, requires_audio, active)
values
  ('Other Show', 'Custom and other studio shows', 'SPECIAL', 30, true, true),
  ('Special Link', 'Special link studio broadcasts', 'SPECIAL', 30, true, true)
on conflict (lower(btrim(name))) do nothing;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260915000004_allow_delete_cancelled_booking.sql
-- ###########################################################################


-- Allow admins and owners of cancelled/rejected bookings and requests to permanently delete them

drop policy if exists "studio_bookings_delete_admin" on public.studio_bookings;
create policy "studio_bookings_delete_admin_or_own_cancelled"
  on public.studio_bookings for delete to authenticated
  using (app.is_admin() or (rj_id = auth.uid() and status = 'CANCELLED'));

drop policy if exists "studio_booking_requests_delete" on public.studio_booking_requests;
create policy "studio_booking_requests_delete"
  on public.studio_booking_requests for delete to authenticated
  using (app.is_admin() or (user_id = auth.uid() and status in ('CANCELLED', 'REJECTED')));


-- ###########################################################################
-- SOURCE: supabase/migrations/20260915000005_episode_homepage_schedule.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- EPISODE HOMEPAGE SCHEDULING (SPOTIFY-STYLE)
--
-- After QC is done, episodes should NOT automatically show on the homepage.
-- Administrators/producers can schedule when an approved episode appears on
-- the homepage and when it automatically disappears.
-- =============================================================================

-- 1. Add homepage scheduling columns to episodes table
alter table public.episodes
  add column if not exists final_audio_file_id uuid references public.audio_files(id) on delete set null,
  add column if not exists show_on_homepage boolean not null default false,
  add column if not exists homepage_publish_at timestamptz,
  add column if not exists homepage_expires_at timestamptz;

comment on column public.episodes.show_on_homepage is
  'Whether this approved episode is scheduled or active on the public homepage.';
comment on column public.episodes.homepage_publish_at is
  'When this episode should begin showing on the public homepage.';
comment on column public.episodes.homepage_expires_at is
  'When this episode should automatically disappear from the public homepage.';

create index if not exists idx_episodes_homepage_schedule
  on public.episodes (show_on_homepage, homepage_publish_at, homepage_expires_at)
  where status = 'APPROVED';

-- 2. Update v_public_approved_episodes view to only return currently scheduled/live episodes
create or replace view public.v_public_approved_episodes
with (security_invoker = off) as
select
  e.id            as episode_id,
  e.title,
  e.description,
  coalesce(e.host_name, p.host_name) as host_name,
  e.duration_seconds,
  p.name          as program_name,
  p.category      as program_category,
  a.storage_path,
  a.file_name,
  a.duration_seconds as audio_duration_seconds,
  e.created_at,
  e.show_on_homepage,
  e.homepage_publish_at,
  e.homepage_expires_at
from public.episodes e
join public.programs p on p.id = e.program_id
left join public.audio_files a on a.id = coalesce(e.final_audio_file_id, e.audio_file_id)
where e.status = 'APPROVED'
  and p.active
  and e.show_on_homepage = true
  and (e.homepage_publish_at is null or e.homepage_publish_at <= now())
  and (e.homepage_expires_at is null or e.homepage_expires_at > now());

comment on view public.v_public_approved_episodes is
  'All approved episodes scheduled and currently active on the public homepage.';

grant select on public.v_public_approved_episodes to anon, authenticated;

-- 3. RPC function to allow admins/producers to schedule or unschedule homepage episodes
create or replace function public.schedule_episode_homepage(
  p_episode_id          uuid,
  p_show_on_homepage    boolean,
  p_homepage_publish_at timestamptz default null,
  p_homepage_expires_at timestamptz default null
)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.user_role := app.current_role();
  v_episode public.episodes%rowtype;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can schedule homepage episodes'
      using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  if p_show_on_homepage and v_episode.status <> 'APPROVED' then
    raise exception 'Only QC-approved episodes can be scheduled on the homepage'
      using errcode = '42501';
  end if;

  if p_show_on_homepage and p_homepage_publish_at is not null and p_homepage_expires_at is not null then
    if p_homepage_expires_at <= p_homepage_publish_at then
      raise exception 'Expiration time must be after publish time' using errcode = '23514';
    end if;
  end if;

  perform app.begin_workflow();
  update public.episodes
     set show_on_homepage = p_show_on_homepage,
         homepage_publish_at = case when p_show_on_homepage then p_homepage_publish_at else null end,
         homepage_expires_at = case when p_show_on_homepage then p_homepage_expires_at else null end
   where id = p_episode_id
  returning * into v_episode;
  perform app.end_workflow();

  perform app.log('EPISODE_HOMEPAGE_SCHEDULED', 'EPISODE', v_episode.id,
    jsonb_build_object(
      'title', v_episode.title,
      'show_on_homepage', p_show_on_homepage,
      'homepage_publish_at', p_homepage_publish_at,
      'homepage_expires_at', p_homepage_expires_at
    )
  );

  return v_episode;
end;
$$;

grant execute on function public.schedule_episode_homepage(uuid, boolean, timestamptz, timestamptz) to authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260916000000_extend_studio_booking_hours.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- EXTEND STUDIO BOOKING OPERATING HOURS UP TO 8 PM
--
-- Extends studio recording operating hours from 18:00 (6:00 PM) to 20:00 (8:00 PM).
-- Bookings can now be placed in 30-minute slots up to 20:00.
-- =============================================================================

alter table public.studio_bookings drop constraint if exists bookings_operating_hours;

alter table public.studio_bookings add constraint bookings_operating_hours check (
  start_time >= time '09:00' and end_time <= time '20:00'
);


-- ###########################################################################
-- SOURCE: supabase/migrations/20260916000001_fix_schedule_booking_timezone.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- FIX SCHEDULE BOOKING TIMEZONE PROPAGATION
-- =============================================================================

-- 1. Function in app schema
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
  -- Convert date + time in station-local timezone (Asia/Kolkata) to timestamptz
  v_start_time := (new.booking_date + new.start_time) at time zone 'Asia/Kolkata';
  v_end_time   := (new.booking_date + new.end_time)   at time zone 'Asia/Kolkata';

  if tg_op = 'UPDATE' and new.status = 'CANCELLED' and old.status <> 'CANCELLED' then
    delete from public.schedules
     where (notes like '%' || new.reference or (program_id = new.program_id and start_time = v_start_time));
    return new;
  end if;

  if (tg_op = 'INSERT' and new.status = 'CONFIRMED') or
     (tg_op = 'UPDATE' and new.status = 'CONFIRMED' and old.status <> 'CONFIRMED') then
    
    -- Inactive programs cannot receive schedule slots (business rule 9)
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

-- 2. Function in public schema (for compatibility with existing triggers)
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
  -- Convert date + time in station-local timezone (Asia/Kolkata) to timestamptz
  v_start_time := (new.booking_date + new.start_time) at time zone 'Asia/Kolkata';
  v_end_time   := (new.booking_date + new.end_time)   at time zone 'Asia/Kolkata';

  if tg_op = 'UPDATE' and new.status = 'CANCELLED' and old.status <> 'CANCELLED' then
    delete from public.schedules
     where (notes like '%' || new.reference or (program_id = new.program_id and start_time = v_start_time));
    return new;
  end if;

  if (tg_op = 'INSERT' and new.status = 'CONFIRMED') or
     (tg_op = 'UPDATE' and new.status = 'CONFIRMED' and old.status <> 'CONFIRMED') then
    
    -- Inactive programs cannot receive schedule slots (business rule 9)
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

-- 3. Re-bind trigger
drop trigger if exists studio_bookings_to_schedule on public.studio_bookings;
create trigger studio_bookings_to_schedule
  after insert or update on public.studio_bookings
  for each row execute function public.app_propagate_booking_to_schedule();

-- 4. Clean up any leftover test schedules from prior helper scripts
delete from public.schedules
where notes in ('Live Test Schedule', 'Next Up Test Schedule');

-- 5. Safely re-sync all confirmed bookings for active programs into schedules:
-- Delete previous auto-scheduled rows that had wrong UTC timestamps
delete from public.schedules
where notes like 'Auto-scheduled from booking%'
   or notes like 'Auto-scheduled from Studio Booking%';

-- Re-populate schedules with correct Asia/Kolkata timestamps
insert into public.schedules (program_id, episode_id, start_time, end_time, status, notes, created_by)
select
  b.program_id,
  (
    select id from public.episodes e 
    where e.program_id = b.program_id and e.status = 'APPROVED'
    order by e.created_at desc limit 1
  ),
  (b.booking_date + b.start_time) at time zone 'Asia/Kolkata',
  (b.booking_date + b.end_time)   at time zone 'Asia/Kolkata',
  'SCHEDULED',
  'Auto-scheduled from booking ' || b.reference,
  b.created_by
from public.studio_bookings b
join public.programs p on p.id = b.program_id
where b.status = 'CONFIRMED'
  and p.active = true
on conflict on constraint schedules_no_overlap do nothing;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260917000001_homepage_schedule_title_desc.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- EPISODE HOMEPAGE SCHEDULE TITLE & DESCRIPTION
--
-- Extends schedule_episode_homepage to accept customizable title and description
-- for the homepage carousel release.
-- =============================================================================

drop function if exists public.schedule_episode_homepage(uuid, boolean, timestamptz, timestamptz);

create or replace function public.schedule_episode_homepage(
  p_episode_id          uuid,
  p_show_on_homepage    boolean,
  p_homepage_publish_at timestamptz default null,
  p_homepage_expires_at timestamptz default null,
  p_title               text default null,
  p_description         text default null
)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role      public.user_role := app.current_role();
  v_episode   public.episodes%rowtype;
  v_new_title text;
  v_new_desc  text;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can schedule homepage episodes'
      using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  if p_show_on_homepage and v_episode.status <> 'APPROVED' then
    raise exception 'Only QC-approved episodes can be scheduled on the homepage'
      using errcode = '42501';
  end if;

  if p_show_on_homepage and p_homepage_publish_at is not null and p_homepage_expires_at is not null then
    if p_homepage_expires_at <= p_homepage_publish_at then
      raise exception 'Expiration time must be after publish time' using errcode = '23514';
    end if;
  end if;

  if p_show_on_homepage and p_title is not null and trim(p_title) = '' then
    raise exception 'Episode title cannot be empty' using errcode = '23514';
  end if;

  v_new_title := coalesce(nullif(trim(p_title), ''), v_episode.title);
  v_new_desc  := case
    when p_title is not null or p_description is not null then nullif(trim(p_description), '')
    else v_episode.description
  end;

  perform app.begin_workflow();
  update public.episodes
     set show_on_homepage = p_show_on_homepage,
         homepage_publish_at = case when p_show_on_homepage then p_homepage_publish_at else null end,
         homepage_expires_at = case when p_show_on_homepage then p_homepage_expires_at else null end,
         title = v_new_title,
         description = v_new_desc
   where id = p_episode_id
  returning * into v_episode;
  perform app.end_workflow();

  perform app.log('EPISODE_HOMEPAGE_SCHEDULED', 'EPISODE', v_episode.id,
    jsonb_build_object(
      'title', v_episode.title,
      'description', v_episode.description,
      'show_on_homepage', p_show_on_homepage,
      'homepage_publish_at', p_homepage_publish_at,
      'homepage_expires_at', p_homepage_expires_at
    )
  );

  return v_episode;
end;
$$;

grant execute on function public.schedule_episode_homepage(uuid, boolean, timestamptz, timestamptz, text, text) to authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260918000001_studio_holidays.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- STUDIO HOLIDAYS AND CLOSURES
--
-- Enables administrators to block studio bookings on selected dates or ranges.
-- Enforces closure in SQL so direct API calls cannot book blocked dates.
-- =============================================================================

create table if not exists public.studio_holidays (
  id          uuid primary key default gen_random_uuid(),
  start_date  date not null,
  end_date    date not null,
  reason      text check (char_length(btrim(reason)) <= 255),
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  constraint studio_holidays_date_order check (end_date >= start_date)
);

create index if not exists studio_holidays_dates_idx
  on public.studio_holidays (start_date, end_date);

comment on table public.studio_holidays is
  'Studio holidays and scheduled maintenance closures blocking reservations.';

-- -----------------------------------------------------------------------------
-- Validation: date ordering and non-overlapping ranges
-- -----------------------------------------------------------------------------
create or replace function app.validate_holiday_dates()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.end_date < new.start_date then
    raise exception 'Holiday end date cannot be earlier than start date.'
      using errcode = '23514';
  end if;

  if exists (
    select 1 from public.studio_holidays
    where id <> coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid)
      and daterange(start_date, end_date, '[]') && daterange(new.start_date, new.end_date, '[]')
  ) then
    raise exception 'A holiday or closure has already been scheduled that overlaps with this date range.'
      using errcode = '23505';
  end if;

  return new;
end;
$$;

drop trigger if exists studio_holidays_validate on public.studio_holidays;
create trigger studio_holidays_validate
  before insert or update on public.studio_holidays
  for each row execute function app.validate_holiday_dates();

-- -----------------------------------------------------------------------------
-- Updated_at trigger
-- -----------------------------------------------------------------------------
drop trigger if exists studio_holidays_set_updated_at on public.studio_holidays;
create trigger studio_holidays_set_updated_at
  before update on public.studio_holidays
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- Row Level Security
-- -----------------------------------------------------------------------------
alter table public.studio_holidays enable row level security;

drop policy if exists "Holidays are readable by everyone" on public.studio_holidays;
create policy "Holidays are readable by everyone"
  on public.studio_holidays for select
  using (true);

drop policy if exists "Only administrators can insert holidays" on public.studio_holidays;
create policy "Only administrators can insert holidays"
  on public.studio_holidays for insert
  with check (app.current_role() = 'ADMIN');

drop policy if exists "Only administrators can update holidays" on public.studio_holidays;
create policy "Only administrators can update holidays"
  on public.studio_holidays for update
  using (app.current_role() = 'ADMIN')
  with check (app.current_role() = 'ADMIN');

drop policy if exists "Only administrators can delete holidays" on public.studio_holidays;
create policy "Only administrators can delete holidays"
  on public.studio_holidays for delete
  using (app.current_role() = 'ADMIN');

grant select on public.studio_holidays to anon, authenticated;
grant insert, update, delete on public.studio_holidays to authenticated;
grant select, insert, update, delete on public.studio_booking_requests to authenticated;

-- -----------------------------------------------------------------------------
-- Prevent bookings and booking requests on blocked dates
-- -----------------------------------------------------------------------------
create or replace function app.enforce_holiday_closure()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if (TG_OP = 'INSERT' or (TG_OP = 'UPDATE' and new.booking_date <> old.booking_date)) then
    if exists (
      select 1 from public.studio_holidays
      where new.booking_date between start_date and end_date
    ) then
      raise exception 'Studio bookings are unavailable on this date due to a holiday or scheduled closure.'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists studio_bookings_holiday_check on public.studio_bookings;
create trigger studio_bookings_holiday_check
  before insert or update on public.studio_bookings
  for each row execute function app.enforce_holiday_closure();

drop trigger if exists studio_booking_requests_holiday_check on public.studio_booking_requests;
create trigger studio_booking_requests_holiday_check
  before insert or update on public.studio_booking_requests
  for each row execute function app.enforce_holiday_closure();

-- Allow longer notes and submitted scripts on studio bookings
alter table public.studio_bookings drop constraint if exists studio_bookings_notes_check;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260919000001_historical_studio_calendar.sql
-- ###########################################################################


-- -----------------------------------------------------------------------------
-- Enable historical studio calendar occupancy.
--
-- Previously, v_public_studio_calendar had:
--   and b.booking_date >= current_date - 7;
-- which truncated occupied slots older than 7 days from the calendar view.
--
-- This migration updates the view without the 7-day cutoff so administrators
-- and station members can view past occupancy across previous weeks, months, and years.
-- -----------------------------------------------------------------------------
create or replace view public.v_public_studio_calendar
with (security_invoker = off) as
select
  b.booking_date,
  b.start_time,
  b.end_time
from public.studio_bookings b
where b.status <> 'CANCELLED';

comment on view public.v_public_studio_calendar is
  'Anonymous-safe studio occupancy: date and time only. No identity, no show details.';

grant select on public.v_public_studio_calendar to anon, authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260920000001_studio_holiday_slots.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- PARTICULAR SLOT BLOCKING FOR STUDIO HOLIDAYS
--
-- Adds support for blocking specific time slots on a date rather than only
-- full-day closures. Enforces slot-level blocking in SQL trigger.
-- =============================================================================

alter table public.studio_holidays
  add column if not exists slots text[] default null;

comment on column public.studio_holidays.slots is
  'Optional array of specific slot start times (e.g. {09:00, 09:30}) to block. NULL means all-day block.';

-- -----------------------------------------------------------------------------
-- Updated validation: allow non-overlapping slot blocks on the same date
-- -----------------------------------------------------------------------------
create or replace function app.validate_holiday_dates()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.end_date < new.start_date then
    raise exception 'Holiday end date cannot be earlier than start date.'
      using errcode = '23514';
  end if;

  if exists (
    select 1 from public.studio_holidays
    where id <> coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid)
      and daterange(start_date, end_date, '[]') && daterange(new.start_date, new.end_date, '[]')
      and (
        slots is null or cardinality(slots) = 0
        or new.slots is null or cardinality(new.slots) = 0
        or slots && new.slots
      )
  ) then
    raise exception 'A holiday or closure has already been scheduled that overlaps with this date range.'
      using errcode = '23505';
  end if;

  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- Updated booking check: block only matching slots if slots array is set
-- -----------------------------------------------------------------------------
create or replace function app.enforce_holiday_closure()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slot_time text;
  matched_holiday record;
begin
  if (TG_OP = 'INSERT' or (TG_OP = 'UPDATE' and (new.booking_date <> old.booking_date or new.start_time <> old.start_time))) then
    slot_time := to_char(new.start_time, 'HH24:MI');
    select id, slots into matched_holiday
    from public.studio_holidays
    where new.booking_date between start_date and end_date
      and (
        slots is null
        or cardinality(slots) = 0
        or slot_time = any(slots)
      )
    limit 1;

    if matched_holiday.id is not null then
      if matched_holiday.slots is not null and cardinality(matched_holiday.slots) > 0 then
        raise exception 'Studio bookings are unavailable for this slot due to a scheduled holiday or closure.'
          using errcode = '23514';
      else
        raise exception 'Studio bookings are unavailable on this date due to a holiday or scheduled closure.'
          using errcode = '23514';
      end if;
    end if;
  end if;
  return new;
end;
$$;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260921000001_feedback_and_ideas_hub.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- FEEDBACK & IDEAS HUB
--
-- Adds support for user feedback and ideas, supporting both Identified submissions
-- and strictly Anonymous submissions where no user identity is ever linked.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Reference sequence for human-readable IDs (e.g. FB-2026-0042)
-- -----------------------------------------------------------------------------
create sequence if not exists public.feedback_reference_seq start 101;

-- -----------------------------------------------------------------------------
-- Main Feedback Submissions table
-- -----------------------------------------------------------------------------
create table if not exists public.feedback_submissions (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  feedback_type text not null check (feedback_type in ('IDENTIFIED', 'ANONYMOUS')),
  user_id uuid references public.profiles(id) on delete set null,
  category text not null check (category in ('IDEA', 'BUG', 'STUDIO', 'BOOKING', 'TECHNICAL', 'APPRECIATION', 'OTHER')),
  subject text not null check (char_length(trim(subject)) >= 3 and char_length(subject) <= 150),
  message text not null check (char_length(trim(message)) >= 10 and char_length(message) <= 3000),
  rating integer check (rating is null or (rating >= 1 and rating <= 5)),
  status text not null default 'NEW' check (status in ('NEW', 'IN_REVIEW', 'RESOLVED', 'ARCHIVED')),
  admin_response text,
  admin_notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles(id) on delete set null,

  -- Strict database-level anonymity guarantee:
  -- Anonymous feedback CANNOT have a user_id stored.
  -- Identified feedback MUST have a user_id stored.
  constraint feedback_anonymous_identity_guard check (
    (feedback_type = 'ANONYMOUS' and user_id is null) or
    (feedback_type = 'IDENTIFIED' and user_id is not null)
  )
);

create index if not exists feedback_submissions_status_idx on public.feedback_submissions (status);
create index if not exists feedback_submissions_category_idx on public.feedback_submissions (category);
create index if not exists feedback_submissions_type_idx on public.feedback_submissions (feedback_type);
create index if not exists feedback_submissions_user_idx on public.feedback_submissions (user_id);
create index if not exists feedback_submissions_created_idx on public.feedback_submissions (created_at desc);

-- -----------------------------------------------------------------------------
-- Internal admin notes table for audit trail and threaded notes
-- -----------------------------------------------------------------------------
create table if not exists public.feedback_admin_notes (
  id uuid primary key default gen_random_uuid(),
  feedback_id uuid not null references public.feedback_submissions(id) on delete cascade,
  author_id uuid not null references public.profiles(id),
  note text not null check (char_length(trim(note)) > 0),
  created_at timestamptz not null default now()
);

create index if not exists feedback_admin_notes_feedback_idx on public.feedback_admin_notes (feedback_id, created_at asc);

-- -----------------------------------------------------------------------------
-- Trigger: Generate human-friendly reference ID if not provided
-- -----------------------------------------------------------------------------
create or replace function app.set_feedback_reference()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.reference is null or trim(new.reference) = '' then
    new.reference := 'FB-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('public.feedback_reference_seq')::text, 4, '0');
  end if;
  return new;
end;
$$;

drop trigger if exists feedback_reference_trigger on public.feedback_submissions;
create trigger feedback_reference_trigger
  before insert on public.feedback_submissions
  for each row execute function app.set_feedback_reference();

-- -----------------------------------------------------------------------------
-- Trigger: Set updated_at on modification
-- -----------------------------------------------------------------------------
drop trigger if exists feedback_updated_at_trigger on public.feedback_submissions;
create trigger feedback_updated_at_trigger
  before update on public.feedback_submissions
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- Secure view for submitters (My Feedback)
-- Does not contain internal admin notes, only submitter's own identified feedback
-- -----------------------------------------------------------------------------
create or replace view public.v_my_feedback as
  select
    id,
    reference,
    feedback_type,
    user_id,
    category,
    subject,
    message,
    rating,
    status,
    admin_response,
    created_at,
    updated_at,
    resolved_at
  from public.feedback_submissions
  where user_id = auth.uid() and feedback_type = 'IDENTIFIED';

comment on view public.v_my_feedback is
  'Submitters own identified feedback rows, excluding internal admin notes.';

-- -----------------------------------------------------------------------------
-- Row Level Security (RLS) Policies
-- -----------------------------------------------------------------------------
alter table public.feedback_submissions enable row level security;
alter table public.feedback_admin_notes enable row level security;

-- Insert Policy: Authenticated users can submit feedback.
-- If ANONYMOUS, user_id must be null. If IDENTIFIED, user_id must match auth.uid().
drop policy if exists "feedback_insert_authenticated" on public.feedback_submissions;
create policy "feedback_insert_authenticated"
  on public.feedback_submissions for insert to authenticated
  with check (
    (feedback_type = 'ANONYMOUS' and user_id is null) or
    (feedback_type = 'IDENTIFIED' and user_id = auth.uid())
  );

-- Select Policy: Admins can see all feedback.
drop policy if exists "feedback_select_admin" on public.feedback_submissions;
create policy "feedback_select_admin"
  on public.feedback_submissions for select to authenticated
  using (app.is_admin());

-- Select Policy: Regular users can only see their own identified feedback.
drop policy if exists "feedback_select_own_identified" on public.feedback_submissions;
create policy "feedback_select_own_identified"
  on public.feedback_submissions for select to authenticated
  using (user_id = auth.uid() and feedback_type = 'IDENTIFIED');

-- Update Policy: Only administrators can update feedback (status, admin_response, admin_notes, etc.)
drop policy if exists "feedback_update_admin" on public.feedback_submissions;
create policy "feedback_update_admin"
  on public.feedback_submissions for update to authenticated
  using (app.is_admin())
  with check (app.is_admin());

-- Delete Policy: Only administrators can delete feedback
drop policy if exists "feedback_delete_admin" on public.feedback_submissions;
create policy "feedback_delete_admin"
  on public.feedback_submissions for delete to authenticated
  using (app.is_admin());

-- Admin Notes Policies: Only administrators can insert, read, or manage internal notes
drop policy if exists "feedback_notes_admin_all" on public.feedback_admin_notes;
create policy "feedback_notes_admin_all"
  on public.feedback_admin_notes for all to authenticated
  using (app.is_admin())
  with check (app.is_admin());

-- Grants
grant select, insert on public.feedback_submissions to authenticated;
grant update, delete on public.feedback_submissions to authenticated;
grant all on public.feedback_admin_notes to authenticated;
grant select on public.v_my_feedback to authenticated;
grant usage on sequence public.feedback_reference_seq to authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260922000001_admin_booking_override.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- 22 ADMINISTRATOR BOOKING OVERRIDE
--
-- Enables administrators to manually book any time slot:
-- 1. Book past dates, current date, and future dates.
-- 2. Bypass standard operating hours (before 09:00 or after 20:00).
-- 3. Book during lunch breaks (13:00 - 14:00).
-- 4. Bypass holiday and maintenance closures.
-- 5. Bypass the 24-hour advance booking restriction.
-- 6. Support overlapping bookings for administrators with separate recording.
-- 7. Record detailed audit log entries for all overrides.
-- 8. Add studio selection column.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Studio selection column on studio_bookings
-- -----------------------------------------------------------------------------
alter table public.studio_bookings
  add column if not exists studio_name text default 'Studio 1';

comment on column public.studio_bookings.studio_name is
  'Studio identifier/name for multi-studio facility (e.g. Studio 1, Studio 2, Studio 3).';

-- -----------------------------------------------------------------------------
-- 2. Operating hours check: allow ADMIN_OVERRIDE outside 09:00 - 20:00
-- -----------------------------------------------------------------------------
alter table public.studio_bookings drop constraint if exists bookings_operating_hours;
alter table public.studio_bookings add constraint bookings_operating_hours check (
  origin = 'ADMIN_OVERRIDE'
  or (start_time >= time '09:00' and end_time <= time '20:00')
);

-- -----------------------------------------------------------------------------
-- 3. Lunch break check: allow ADMIN_OVERRIDE during 13:00 - 14:00
-- -----------------------------------------------------------------------------
alter table public.studio_bookings drop constraint if exists bookings_not_lunch;
alter table public.studio_bookings add constraint bookings_not_lunch check (
  origin = 'ADMIN_OVERRIDE'
  or (start_time < time '13:00' or start_time >= time '14:00')
);

-- -----------------------------------------------------------------------------
-- 4. Override reason: minimum 5 characters if provided
-- -----------------------------------------------------------------------------
alter table public.studio_bookings drop constraint if exists bookings_override_needs_reason;
alter table public.studio_bookings add constraint bookings_override_needs_reason check (
  origin <> 'ADMIN_OVERRIDE'
  or char_length(btrim(coalesce(override_reason, ''))) >= 5
);

-- -----------------------------------------------------------------------------
-- 5. Allow overlapping bookings for ADMIN_OVERRIDE while preventing double-booking for regular users
-- -----------------------------------------------------------------------------
drop index if exists public.studio_bookings_slot_key;
create unique index studio_bookings_slot_key
  on public.studio_bookings (booking_date, start_time)
  where status <> 'CANCELLED' and origin <> 'ADMIN_OVERRIDE';

-- Trigger function to ensure regular users cannot double book even if an admin override exists
create or replace function app.prevent_regular_double_booking()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.origin <> 'ADMIN_OVERRIDE' then
    if exists (
      select 1 from public.studio_bookings
      where booking_date = new.booking_date
        and start_time = new.start_time
        and status <> 'CANCELLED'
        and id <> coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid)
    ) then
      raise exception 'duplicate key value violates unique constraint "studio_bookings_slot_key"'
        using errcode = '23505';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists studio_bookings_prevent_regular_double_booking on public.studio_bookings;
create trigger studio_bookings_prevent_regular_double_booking
  before insert or update on public.studio_bookings
  for each row execute function app.prevent_regular_double_booking();

-- -----------------------------------------------------------------------------
-- 6. Holiday closures: allow ADMIN_OVERRIDE to bypass
-- -----------------------------------------------------------------------------
create or replace function app.enforce_holiday_closure()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slot_time text;
  matched_holiday record;
begin
  -- Administrator override on studio_bookings bypasses holiday and scheduled closures
  if (to_jsonb(new) ->> 'origin') = 'ADMIN_OVERRIDE' then
    if not app.is_trusted_session() and app.current_role() is distinct from 'ADMIN' then
      raise exception 'Only an administrator can create an override booking'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if (TG_OP = 'INSERT' or (TG_OP = 'UPDATE' and (new.booking_date <> old.booking_date or new.start_time <> old.start_time))) then
    slot_time := to_char(new.start_time, 'HH24:MI');
    select id, slots into matched_holiday
    from public.studio_holidays
    where new.booking_date between start_date and end_date
      and (
        slots is null
        or cardinality(slots) = 0
        or slot_time = any(slots)
      )
    limit 1;

    if matched_holiday.id is not null then
      if matched_holiday.slots is not null and cardinality(matched_holiday.slots) > 0 then
        raise exception 'Studio bookings are unavailable for this slot due to a scheduled holiday or closure.'
          using errcode = '23514';
      else
        raise exception 'Studio bookings are unavailable on this date due to a holiday or scheduled closure.'
          using errcode = '23514';
      end if;
    end if;
  end if;
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. Audit logging: capture all 8 required override audit fields
-- -----------------------------------------------------------------------------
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
begin
  if tg_op = 'INSERT' then
    if new.origin = 'ADMIN_OVERRIDE' then
      -- 1. Check if the slot was already booked (overlapping booking)
      select count(*) into v_existing_count
      from public.studio_bookings
      where booking_date = new.booking_date
        and start_time = new.start_time
        and status <> 'CANCELLED'
        and id <> new.id;

      -- 2. Check if the slot was blocked by a holiday
      select exists (
        select 1 from public.studio_holidays
        where new.booking_date between start_date and end_date
          and (
            slots is null
            or cardinality(slots) = 0
            or to_char(new.start_time, 'HH24:MI') = any(slots)
          )
      ) into v_is_holiday;

      -- 3. Check start time in IST
      v_start_ist := (new.booking_date + new.start_time) at time zone 'Asia/Kolkata';

      -- Determine previous slot status and override type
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
          'studio_name', coalesce(new.studio_name, 'Studio 1'),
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
          'studio_name', coalesce(new.studio_name, 'Studio 1')
        )
      );
    end if;
  elsif new.status is distinct from old.status then
    perform app.log('BOOKING_' || new.status::text, 'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference, 'program_id', new.program_id));
  elsif new.editor_id is distinct from old.editor_id then
    perform app.log('BOOKING_EDITOR_CHANGED', 'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference, 'editor_id', new.editor_id));
  else
    perform app.log('BOOKING_UPDATED', 'SCHEDULE', new.id,
      jsonb_build_object('reference', new.reference));
  end if;
  return null;
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. Distinct public calendar view (handles overlapping bookings cleanly)
-- -----------------------------------------------------------------------------
create or replace view public.v_public_studio_calendar
with (security_invoker = off) as
select distinct
  b.booking_date,
  b.start_time,
  b.end_time
from public.studio_bookings b
where b.status <> 'CANCELLED';

grant select on public.v_public_studio_calendar to anon, authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260923000001_audio_upload_limit_50mb.sql
-- ###########################################################################


-- =============================================================================
-- Migration: 20260923000001_audio_upload_limit_50mb.sql
-- Description: Update audio file upload limit from 200 MB to 50 MB (52,428,800 bytes)
-- =============================================================================

-- 1. Clamp any legacy development / test audio files that exceed 50 MB
update public.audio_files
set file_size = 52428800
where file_size > 52428800;

-- 2. Update audio_files check constraint to 50 MB
alter table public.audio_files
  drop constraint if exists audio_files_file_size_check;

alter table public.audio_files
  add constraint audio_files_file_size_check
  check (file_size > 0 and file_size <= 52428800);

-- 3. Update radio-audio bucket file size limit to 50 MB (52,428,800 bytes)
update storage.buckets
set file_size_limit = 52428800
where id = 'radio-audio';



-- ###########################################################################
-- SOURCE: supabase/migrations/20260924000001_sync_podcast_episodes_rpc.sql
-- ###########################################################################


-- =============================================================================
-- Migration: 20260924000001_sync_podcast_episodes_rpc.sql
-- Description: RPC function to sync podcast episodes from public RSS feed
-- =============================================================================

create or replace function public.sync_podcast_episodes(p_episodes jsonb)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inserted integer := 0;
  v_total integer := 0;
begin
  if p_episodes is null or jsonb_array_length(p_episodes) = 0 then
    select count(*) into v_total from public.podcast_episodes;
    return json_build_object('success', true, 'synced', 0, 'total', v_total);
  end if;

  insert into public.podcast_episodes (
    rss_guid,
    title,
    description,
    audio_url,
    spotify_url,
    artwork_url,
    duration,
    pub_date,
    episode_number,
    last_synced_at
  )
  select
    item->>'rss_guid',
    coalesce(nullif(btrim(item->>'title'), ''), 'Untitled Episode'),
    item->>'description',
    item->>'audio_url',
    item->>'spotify_url',
    item->>'artwork_url',
    item->>'duration',
    nullif(item->>'pub_date', '')::timestamptz,
    nullif(item->>'episode_number', '')::integer,
    now()
  from jsonb_array_elements(p_episodes) as item
  where item->>'rss_guid' is not null
    and item->>'audio_url' is not null
  on conflict (rss_guid) do update set
    title          = excluded.title,
    description    = coalesce(excluded.description, podcast_episodes.description),
    audio_url      = excluded.audio_url,
    spotify_url    = coalesce(excluded.spotify_url, podcast_episodes.spotify_url),
    artwork_url    = coalesce(excluded.artwork_url, podcast_episodes.artwork_url),
    duration       = coalesce(excluded.duration, podcast_episodes.duration),
    pub_date       = coalesce(excluded.pub_date, podcast_episodes.pub_date),
    episode_number = coalesce(excluded.episode_number, podcast_episodes.episode_number),
    last_synced_at = now();

  get diagnostics v_inserted = row_count;
  select count(*) into v_total from public.podcast_episodes;

  return json_build_object(
    'success', true,
    'synced', v_inserted,
    'total', v_total
  );
end;
$$;

-- Allow public and authenticated callers to sync podcast episodes cache
grant execute on function public.sync_podcast_episodes(jsonb) to anon, authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260925000001_approve_studio_request.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- APPROVE STUDIO BOOKING REQUESTS
--
-- Enables Station Staff (Administrators and Producers) to approve pending studio
-- booking requests atomically.
-- Implements public.approve_booking_request(p_request_id uuid) RPC.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- RPC function to approve a studio booking request atomically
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
begin
  -- 1. Check permissions: must be ADMIN or PRODUCER
  if not app.is_trusted_session() and v_caller_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can approve booking requests'
      using errcode = '42501';
  end if;

  -- 2. Fetch the request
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

  -- 3. Check if slot is already occupied by a confirmed booking
  if exists (
    select 1 from public.studio_bookings
    where booking_date = v_req.booking_date
      and start_time = v_req.start_time
      and status <> 'CANCELLED'
  ) then
    raise exception 'This studio slot was just taken by someone else. Please pick another time.'
      using errcode = '23505';
  end if;

  -- 4. Enable trusted workflow context for audit and triggers
  perform set_config('app.workflow', 'on', true);

  -- 5. Create confirmed booking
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
    auth.uid()
  )
  returning id, reference into v_booking_id, v_reference;

  -- 6. Mark request as APPROVED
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
    'status', 'APPROVED'
  );
end;
$$;

comment on function public.approve_booking_request(uuid) is
  'Approves a pending studio booking request atomically and creates the confirmed booking.';

grant execute on function public.approve_booking_request(uuid) to authenticated;


-- ###########################################################################
-- SOURCE: supabase/migrations/20260926000001_admin_schedule_delete_grant_and_rpc.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- ADMIN SCHEDULE DELETE GRANT & RPC
--
-- Enables administrators to delete broadcast schedules.
-- 1. Grants DELETE on public.schedules to authenticated role so RLS can take effect.
-- 2. Ensures public.schedules RLS delete policy restricts deletion to administrators.
-- 3. Provides public.delete_schedule(p_schedule_id uuid) RPC.
-- =============================================================================

-- 1. Grant delete on schedules to authenticated
grant delete on public.schedules to authenticated;

-- 2. Ensure RLS policy restricts deletion strictly to ADMIN
drop policy if exists "schedules_delete_admin" on public.schedules;
create policy "schedules_delete_admin"
  on public.schedules for delete to authenticated
  using (app.has_role('ADMIN'));

-- 3. Dedicated security definer RPC for safe schedule deletion
create or replace function public.delete_schedule(p_schedule_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_status public.schedule_status;
begin
  -- Restrict to ADMIN
  if not app.has_role('ADMIN') and not app.is_trusted_session() then
    raise exception 'Only administrators can delete schedule slots'
      using errcode = '42501';
  end if;

  select status into v_status from public.schedules where id = p_schedule_id;
  if not found then
    raise exception 'Schedule slot not found' using errcode = 'P0002';
  end if;

  if v_status = 'ON_AIR' then
    raise exception 'Cannot delete a broadcast that is currently on air. End the broadcast first.'
      using errcode = '23514';
  end if;

  delete from public.schedules where id = p_schedule_id;
end;
$$;

comment on function public.delete_schedule(uuid) is
  'Allows administrators to delete a broadcast schedule slot.';

grant execute on function public.delete_schedule(uuid) to authenticated;



-- ###########################################################################
-- SOURCE: supabase/migrations/20260927000001_admin_set_user_password_rpc.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- ADMIN SET USER PASSWORD RPC
--
-- Enables administrators to reset or change any user's password securely.
-- Updates auth.users.encrypted_password using extensions.crypt and extensions.gen_salt.
-- Logs the action in public.activity_logs.
-- =============================================================================

create or replace function public.admin_set_user_password(
  p_user_id      uuid,
  p_new_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, extensions, pg_temp
as $$
declare
  v_profile public.profiles%rowtype;
begin
  -- 1. Authorization: Administrator only
  if not app.is_admin() and not app.is_trusted_session() then
    raise exception 'Only administrators can change user passwords'
      using errcode = '42501';
  end if;

  -- 2. Validation: minimum password length
  if p_new_password is null or char_length(p_new_password) < 8 then
    raise exception 'Password must be at least 8 characters long'
      using errcode = '22023';
  end if;

  -- 3. Check profile exists
  select * into v_profile from public.profiles where id = p_user_id;
  if not found then
    raise exception 'User not found' using errcode = 'P0002';
  end if;

  -- 4. Update auth.users password using bcrypt hash
  update auth.users
     set encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf')),
         updated_at = now()
   where id = p_user_id;

  if not found then
    raise exception 'User auth account not found' using errcode = 'P0002';
  end if;

  -- 5. Audit log
  perform app.log('PASSWORD_RESET', 'PROFILE', p_user_id, jsonb_build_object(
    'target_email', v_profile.email,
    'target_name', v_profile.full_name,
    'reset_by', auth.uid()
  ));

  return jsonb_build_object(
    'id', p_user_id,
    'email', v_profile.email,
    'full_name', v_profile.full_name
  );
end;
$$;

comment on function public.admin_set_user_password(uuid, text) is
  'Allows an administrator to change or reset any user account password.';

revoke execute on function public.admin_set_user_password(uuid, text) from public;
revoke execute on function public.admin_set_user_password(uuid, text) from anon;
grant  execute on function public.admin_set_user_password(uuid, text) to authenticated;



-- ###########################################################################
-- SOURCE: supabase/migrations/20261106000001_storage_provider_metadata.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- STORAGE PROVIDER METADATA
--
-- Adds hybrid storage tracking fields to `audio_files`.
-- Defaults to 'supabase' to guarantee 100% backward compatibility for all
-- existing files. New R2 files will explicitly set storage_provider = 'r2'.
--
-- The existing constraint `check (storage_path like 'episodes/%')` and unique
-- constraint are strictly preserved.
-- =============================================================================

alter table public.audio_files
  add column if not exists storage_provider text not null default 'supabase'
    check (storage_provider in ('supabase', 'r2')),
  add column if not exists storage_checksum text,
  add column if not exists storage_migrated_at timestamptz;

comment on column public.audio_files.storage_provider is
  'Underlying storage backend: "supabase" (original Supabase Storage) or "r2" (Cloudflare R2).';
comment on column public.audio_files.storage_checksum is
  'SHA-256 hash of the audio file binary for integrity verification and deduplication.';
comment on column public.audio_files.storage_migrated_at is
  'Timestamp when this object was synchronized/migrated to Cloudflare R2.';

-- Create index on storage_provider for fast filtering of R2 vs Supabase objects
create index if not exists audio_files_storage_provider_idx
  on public.audio_files (storage_provider);



-- ###########################################################################
-- SOURCE: supabase/migrations/20261111000001_content_publishing_lifecycle.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- CONTENT SCHEDULING & PUBLISHING LIFECYCLE
--
-- Fixes content scheduling lifecycle across episodes and announcements:
--   - Persists explicit lifecycle statuses:
--       DRAFT | SCHEDULED | PUBLISHED | EXPIRED | FAILED | ARCHIVED
--   - Prevents published content from ever returning automatically to Draft /
--     Unscheduled once published.
--   - Separates Expiration from Scheduling: content only expires when an
--     explicit expires_at timestamp is configured and reached.
--   - Provides atomic, row-locked, idempotent scheduler RPC
--     (public.sync_content_lifecycle) and triggers safe pg_cron if available.
--   - Protects publishing lifecycle columns via BEFORE UPDATE trigger so direct
--     client table writes cannot bypass transactional workflow RPCs.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Episodes: lifecycle columns & parity columns (idempotent)
-- ---------------------------------------------------------------------------
alter table public.episodes
  add column if not exists raw_file_delete_at timestamptz,
  add column if not exists archived_at timestamptz,
  add column if not exists publish_status text not null default 'DRAFT',
  add column if not exists scheduled_at timestamptz,
  add column if not exists published_at timestamptz,
  add column if not exists expires_at timestamptz,
  add column if not exists publish_error text,
  add column if not exists publish_attempts integer not null default 0,
  add column if not exists last_publish_attempt_at timestamptz;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.episodes'::regclass
      and conname = 'episodes_publish_status_check'
  ) then
    alter table public.episodes
      add constraint episodes_publish_status_check
      check (publish_status in ('DRAFT', 'SCHEDULED', 'PUBLISHED', 'EXPIRED', 'FAILED', 'ARCHIVED'));
  end if;
end $$;

create index if not exists episodes_publish_status_idx
  on public.episodes (publish_status);

create index if not exists episodes_publish_schedule_idx
  on public.episodes (scheduled_at)
  where publish_status = 'SCHEDULED';

create index if not exists episodes_publish_expiry_idx
  on public.episodes (expires_at)
  where publish_status = 'PUBLISHED' and expires_at is not null;

comment on column public.episodes.publish_status is
  'Persisted content publishing lifecycle: DRAFT | SCHEDULED | PUBLISHED | EXPIRED | FAILED | ARCHIVED.';
comment on column public.episodes.scheduled_at is
  'Target publication timestamp when scheduled.';
comment on column public.episodes.published_at is
  'Actual UTC timestamp when this episode transitioned to PUBLISHED.';
comment on column public.episodes.expires_at is
  'Optional expiry timestamp; content never expires automatically unless expires_at is configured and reached.';
comment on column public.episodes.publish_error is
  'Error message recorded if scheduled publication fails.';

-- ---------------------------------------------------------------------------
-- 2. Announcements: expand status lifecycle & failure/retry metadata
-- ---------------------------------------------------------------------------
do $$
declare
  v_conname text;
begin
  for v_conname in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'public.announcements'::regclass
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%status%'
  loop
    execute format('alter table public.announcements drop constraint if exists %I', v_conname);
  end loop;
end $$;

alter table public.announcements
  add constraint announcements_status_check
  check (status in ('DRAFT', 'SCHEDULED', 'PUBLISHED', 'EXPIRED', 'FAILED', 'ARCHIVED'));

alter table public.announcements
  add column if not exists publish_error text,
  add column if not exists publish_attempts integer not null default 0,
  add column if not exists last_publish_attempt_at timestamptz;

create index if not exists announcements_publish_schedule_idx
  on public.announcements (scheduled_at)
  where status = 'SCHEDULED';

create index if not exists announcements_publish_expiry_idx
  on public.announcements (expires_at)
  where status = 'PUBLISHED' and expires_at is not null;

-- Ensure explicit client table grants exist alongside announcements RLS policies
grant select on public.announcements to anon, authenticated;
grant insert, update, delete on public.announcements to authenticated;
grant all on public.announcements to service_role;

-- ---------------------------------------------------------------------------
-- 3. Guard direct client mutations of publishing lifecycle fields on episodes
-- ---------------------------------------------------------------------------
create or replace function app.guard_episode_publish_fields()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if current_setting('app.workflow', true) = 'on' then
    return new;
  end if;

  if new.publish_status is distinct from old.publish_status
     or new.scheduled_at is distinct from old.scheduled_at
     or new.published_at is distinct from old.published_at
     or new.expires_at is distinct from old.expires_at
     or new.publish_error is distinct from old.publish_error
     or new.publish_attempts is distinct from old.publish_attempts
     or new.last_publish_attempt_at is distinct from old.last_publish_attempt_at
     or new.archived_at is distinct from old.archived_at then
    raise exception 'Publishing lifecycle fields must be changed through workflow functions'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_episode_publish_fields on public.episodes;
create trigger trg_guard_episode_publish_fields
  before update on public.episodes
  for each row
  execute function app.guard_episode_publish_fields();

-- ---------------------------------------------------------------------------
-- 4. Safe idempotent backfill of existing historical records
-- ---------------------------------------------------------------------------
do $$
declare
  v_now timestamptz := now();
begin
  perform app.begin_workflow();

  -- 4a. Episodes marked ARCHIVED
  update public.episodes
  set publish_status = 'ARCHIVED',
      archived_at = coalesce(archived_at, updated_at),
      expires_at = coalesce(expires_at, homepage_expires_at),
      scheduled_at = coalesce(scheduled_at, homepage_publish_at),
      published_at = case
        when published_at is not null then published_at
        when show_on_homepage = true then coalesce(homepage_publish_at, reviewed_at, updated_at)
        else null
      end
  where status = 'ARCHIVED'
    and publish_status = 'DRAFT';

  -- 4b. Approved episodes currently/previously configured for homepage release
  update public.episodes
  set publish_status = case
        when homepage_expires_at is not null and homepage_expires_at <= v_now then 'EXPIRED'
        when homepage_publish_at is not null and homepage_publish_at > v_now then 'SCHEDULED'
        else 'PUBLISHED'
      end,
      scheduled_at = coalesce(scheduled_at, homepage_publish_at),
      published_at = case
        when homepage_publish_at is not null and homepage_publish_at > v_now then published_at
        else coalesce(published_at, homepage_publish_at, reviewed_at, updated_at)
      end,
      expires_at = coalesce(expires_at, homepage_expires_at)
  where status = 'APPROVED'
    and show_on_homepage = true
    and publish_status = 'DRAFT';

  -- 4c. Approved episodes already aired via completed broadcast schedules
  update public.episodes e
  set publish_status = 'PUBLISHED',
      published_at = coalesce(e.published_at, s_done.last_aired_at, e.reviewed_at, e.updated_at)
  from (
    select episode_id, max(coalesce(end_time, start_time)) as last_aired_at
    from public.schedules
    where episode_id is not null
      and (status = 'COMPLETED' or (status in ('SCHEDULED', 'ON_AIR') and end_time <= v_now))
    group by episode_id
  ) s_done
  where e.id = s_done.episode_id
    and e.status = 'APPROVED'
    and e.publish_status = 'DRAFT';

  -- 4d. Approved episodes with upcoming / live broadcast schedules
  update public.episodes e
  set publish_status = 'SCHEDULED',
      scheduled_at = coalesce(e.scheduled_at, s_up.next_start_time)
  from (
    select episode_id, min(start_time) as next_start_time
    from public.schedules
    where episode_id is not null
      and status in ('SCHEDULED', 'ON_AIR')
      and end_time > v_now
    group by episode_id
  ) s_up
  where e.id = s_up.episode_id
    and e.status = 'APPROVED'
    and e.publish_status = 'DRAFT';

  -- 4e. Announcements due / expired backfill
  update public.announcements
  set status = case
        when expires_at is not null and expires_at <= v_now then 'EXPIRED'
        when status = 'SCHEDULED' and scheduled_at is not null and scheduled_at <= v_now then 'PUBLISHED'
        else status
      end,
      published_at = case
        when (status = 'SCHEDULED' and scheduled_at is not null and scheduled_at <= v_now)
          or (status in ('PUBLISHED', 'SCHEDULED') and expires_at is not null and expires_at <= v_now)
          or (status = 'PUBLISHED' and published_at is null)
        then coalesce(published_at, scheduled_at, created_at, v_now)
        else published_at
      end
  where status in ('SCHEDULED', 'PUBLISHED');

  perform app.end_workflow();
exception
  when others then
    perform app.end_workflow();
    raise;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Update public.v_public_approved_episodes (append columns at end only)
-- ---------------------------------------------------------------------------
create or replace view public.v_public_approved_episodes
with (security_invoker = off) as
select
  e.id            as episode_id,
  e.title,
  e.description,
  coalesce(e.host_name, p.host_name) as host_name,
  e.duration_seconds,
  p.name          as program_name,
  p.category      as program_category,
  a.storage_path,
  a.file_name,
  a.duration_seconds as audio_duration_seconds,
  e.created_at,
  e.show_on_homepage,
  e.homepage_publish_at,
  e.homepage_expires_at,
  e.publish_status,
  e.scheduled_at,
  e.published_at,
  e.expires_at
from public.episodes e
join public.programs p on p.id = e.program_id
left join public.audio_files a on a.id = coalesce(e.final_audio_file_id, e.audio_file_id)
where e.status = 'APPROVED'
  and p.active
  and (a.id is null or a.deleted_at is null)
  and (
    e.publish_status = 'PUBLISHED'
    or (
      e.publish_status = 'SCHEDULED'
      and e.show_on_homepage = true
      and coalesce(e.scheduled_at, e.homepage_publish_at) is not null
      and coalesce(e.scheduled_at, e.homepage_publish_at) <= now()
    )
  )
  and (coalesce(e.expires_at, e.homepage_expires_at) is null or coalesce(e.expires_at, e.homepage_expires_at) > now());

comment on view public.v_public_approved_episodes is
  'Approved active-program episodes currently in PUBLISHED (or due-now) non-expired state for the public website.';

grant select on public.v_public_approved_episodes to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Internal helper: validate whether an episode can be published now
-- ---------------------------------------------------------------------------
create or replace function app.episode_publish_failure_reason(p_episode public.episodes)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_prog_active boolean;
  v_audio_id uuid;
  v_audio_deleted timestamptz;
begin
  if p_episode.status <> 'APPROVED' then
    return 'Episode must be QC-approved before publication (current status: ' || p_episode.status || ')';
  end if;

  select active into v_prog_active
  from public.programs
  where id = p_episode.program_id;

  if not found or coalesce(v_prog_active, false) = false then
    return 'Program is inactive or unavailable';
  end if;

  v_audio_id := coalesce(p_episode.final_audio_file_id, p_episode.audio_file_id);
  if v_audio_id is not null then
    select deleted_at into v_audio_deleted
    from public.audio_files
    where id = v_audio_id;

    if not found or v_audio_deleted is not null then
      return 'Linked episode audio file is missing or has been deleted';
    end if;
  end if;

  return null;
end;
$$;

revoke all on function app.episode_publish_failure_reason(public.episodes) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Unified 6-arg schedule_episode_homepage RPC (drop legacy 4-arg overload)
-- ---------------------------------------------------------------------------
drop function if exists public.schedule_episode_homepage(uuid, boolean, timestamptz, timestamptz);

create or replace function public.schedule_episode_homepage(
  p_episode_id          uuid,
  p_show_on_homepage    boolean,
  p_homepage_publish_at timestamptz default null,
  p_homepage_expires_at timestamptz default null,
  p_title               text default null,
  p_description         text default null
)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role         public.user_role := app.current_role();
  v_episode      public.episodes%rowtype;
  v_now          timestamptz := now();
  v_next_title   text;
  v_next_desc    text;
  v_publish_err  text;
  v_new_status   text;
  v_sched_at     timestamptz;
  v_pub_at       timestamptz;
  v_exp_at       timestamptz;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can schedule homepage episodes'
      using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  if p_title is not null then
    v_next_title := btrim(p_title);
    if v_next_title = '' then
      raise exception 'Episode title cannot be empty' using errcode = '22023';
    end if;
  else
    v_next_title := v_episode.title;
  end if;

  if p_description is not null then
    v_next_desc := nullif(btrim(p_description), '');
  else
    v_next_desc := v_episode.description;
  end if;

  if p_show_on_homepage then
    if v_episode.status <> 'APPROVED' then
      raise exception 'Only QC-approved episodes can be scheduled on the homepage'
        using errcode = '42501';
    end if;

    v_publish_err := app.episode_publish_failure_reason(v_episode);
    if v_publish_err is not null then
      raise exception '%', v_publish_err using errcode = '42501';
    end if;

    v_exp_at := p_homepage_expires_at;

    if p_homepage_publish_at is not null and p_homepage_publish_at > v_now then
      if v_exp_at is not null and v_exp_at <= p_homepage_publish_at then
        raise exception 'Expiry time must be after scheduled publish time'
          using errcode = '22023';
      end if;

      v_new_status := 'SCHEDULED';
      v_sched_at := p_homepage_publish_at;
      v_pub_at := null;
    elsif v_episode.publish_status = 'PUBLISHED' then
      -- Preserve existing published_at when updating metadata or expiry of a live episode.
      v_pub_at := coalesce(v_episode.published_at, v_episode.homepage_publish_at, v_now);
      v_sched_at := coalesce(v_episode.scheduled_at, v_episode.homepage_publish_at);

      if v_exp_at is not null and v_exp_at <= v_now then
        v_new_status := 'EXPIRED';
      else
        v_new_status := 'PUBLISHED';
      end if;
    else
      v_pub_at := coalesce(p_homepage_publish_at, v_now);
      if v_pub_at > v_now then
        v_pub_at := v_now;
      end if;
      v_sched_at := p_homepage_publish_at;

      if v_exp_at is not null and v_exp_at <= coalesce(v_sched_at, v_pub_at) then
        raise exception 'Expiry time must be after publish time'
          using errcode = '22023';
      end if;

      if v_exp_at is not null and v_exp_at <= v_now then
        v_new_status := 'EXPIRED';
      else
        v_new_status := 'PUBLISHED';
      end if;
    end if;
  else
    -- Manual unschedule / explicit removal from homepage returns active/scheduled content to DRAFT
    -- (ARCHIVED episodes retain ARCHIVED status).
    if v_episode.status = 'ARCHIVED' or v_episode.publish_status = 'ARCHIVED' then
      v_new_status := 'ARCHIVED';
    else
      v_new_status := 'DRAFT';
    end if;
    v_sched_at := null;
    v_pub_at := null;
    v_exp_at := null;
  end if;

  perform app.begin_workflow();

  update public.episodes
  set title = v_next_title,
      description = v_next_desc,
      show_on_homepage = p_show_on_homepage,
      homepage_publish_at = case
        when not p_show_on_homepage then null
        when v_new_status = 'SCHEDULED' then v_sched_at
        else coalesce(v_sched_at, v_pub_at)
      end,
      homepage_expires_at = case
        when not p_show_on_homepage then null
        else v_exp_at
      end,
      publish_status = v_new_status,
      scheduled_at = v_sched_at,
      published_at = v_pub_at,
      expires_at = v_exp_at,
      publish_error = null
  where id = p_episode_id
  returning * into v_episode;

  perform app.log(
    case
      when not p_show_on_homepage then 'EPISODE_UNSCHEDULED'
      when v_new_status = 'SCHEDULED' then 'EPISODE_HOMEPAGE_SCHEDULED'
      when v_new_status = 'EXPIRED' then 'EPISODE_EXPIRED'
      else 'EPISODE_HOMEPAGE_PUBLISHED'
    end,
    'EPISODE',
    p_episode_id,
    jsonb_build_object(
      'show_on_homepage', p_show_on_homepage,
      'publish_status', v_new_status,
      'scheduled_at', v_sched_at,
      'published_at', v_pub_at,
      'expires_at', v_exp_at
    )
  );

  perform app.end_workflow();
  return v_episode;
exception
  when others then
    perform app.end_workflow();
    raise;
end;
$$;

revoke all on function public.schedule_episode_homepage(uuid, boolean, timestamptz, timestamptz, text, text) from public, anon;
grant execute on function public.schedule_episode_homepage(uuid, boolean, timestamptz, timestamptz, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. Explicit episode lifecycle RPCs: unschedule, retry, fail, archive, activate, reopen
-- ---------------------------------------------------------------------------
create or replace function public.unschedule_episode_homepage(p_episode_id uuid)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.user_role := app.current_role();
  v_episode public.episodes%rowtype;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can unschedule episodes'
      using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  if v_episode.status = 'ARCHIVED' or v_episode.publish_status = 'ARCHIVED' then
    raise exception 'Archived episodes cannot be moved directly to Draft; reactivate first'
      using errcode = '42501';
  end if;

  perform app.begin_workflow();

  update public.episodes
  set show_on_homepage = false,
      homepage_publish_at = null,
      homepage_expires_at = null,
      publish_status = 'DRAFT',
      scheduled_at = null,
      published_at = null,
      expires_at = null,
      publish_error = null
  where id = p_episode_id
  returning * into v_episode;

  perform app.log(
    'EPISODE_UNSCHEDULED',
    'EPISODE',
    p_episode_id,
    jsonb_build_object('publish_status', 'DRAFT')
  );

  perform app.end_workflow();
  return v_episode;
exception
  when others then
    perform app.end_workflow();
    raise;
end;
$$;

revoke all on function public.unschedule_episode_homepage(uuid) from public, anon;
grant execute on function public.unschedule_episode_homepage(uuid) to authenticated, service_role;

create or replace function public.fail_episode_publish(
  p_episode_id uuid,
  p_error      text
)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.user_role := app.current_role();
  v_episode public.episodes%rowtype;
  v_err     text := coalesce(nullif(btrim(p_error), ''), 'Scheduled publication failed');
begin
  if v_role is not null and v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can mark publication failure'
      using errcode = '42501';
  elsif v_role is null
        and current_setting('role', true) not in ('service_role', 'supabase_admin', 'postgres')
        and current_user not in ('postgres', 'supabase_admin', 'service_role') then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  if v_episode.publish_status not in ('SCHEDULED', 'FAILED') then
    raise exception 'Only SCHEDULED or FAILED episodes can be marked FAILED (current: %)', v_episode.publish_status
      using errcode = '22023';
  end if;

  perform app.begin_workflow();

  update public.episodes
  set publish_status = 'FAILED',
      publish_error = v_err,
      publish_attempts = coalesce(publish_attempts, 0) + 1,
      last_publish_attempt_at = now(),
      published_at = null
  where id = p_episode_id
  returning * into v_episode;

  perform app.log(
    'EPISODE_PUBLISH_FAILED',
    'EPISODE',
    p_episode_id,
    jsonb_build_object('error', v_err, 'attempts', v_episode.publish_attempts)
  );

  perform app.end_workflow();
  return v_episode;
exception
  when others then
    perform app.end_workflow();
    raise;
end;
$$;

revoke all on function public.fail_episode_publish(uuid, text) from public, anon;
grant execute on function public.fail_episode_publish(uuid, text) to authenticated, service_role;

create or replace function public.retry_episode_publish(
  p_episode_id   uuid,
  p_scheduled_at timestamptz default null
)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role        public.user_role := app.current_role();
  v_episode     public.episodes%rowtype;
  v_target_time timestamptz;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can retry publication'
      using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  if v_episode.publish_status <> 'FAILED' then
    raise exception 'Only FAILED episodes can be retried (current: %)', v_episode.publish_status
      using errcode = '22023';
  end if;

  v_target_time := coalesce(p_scheduled_at, v_episode.scheduled_at, v_episode.homepage_publish_at, now());

  perform app.begin_workflow();

  update public.episodes
  set publish_status = 'SCHEDULED',
      publish_error = null,
      show_on_homepage = true,
      scheduled_at = v_target_time,
      homepage_publish_at = v_target_time
  where id = p_episode_id
  returning * into v_episode;

  perform app.log(
    'EPISODE_PUBLISH_RETRIED',
    'EPISODE',
    p_episode_id,
    jsonb_build_object('scheduled_at', v_target_time)
  );

  perform app.end_workflow();
  return v_episode;
exception
  when others then
    perform app.end_workflow();
    raise;
end;
$$;

revoke all on function public.retry_episode_publish(uuid, timestamptz) from public, anon;
grant execute on function public.retry_episode_publish(uuid, timestamptz) to authenticated, service_role;

create or replace function public.archive_episode(p_episode_id uuid)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role     public.user_role := app.current_role();
  v_episode  public.episodes%rowtype;
  v_blocking integer;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can archive episodes'
      using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  select count(*) into v_blocking
  from public.schedules
  where episode_id = p_episode_id
    and status in ('SCHEDULED', 'ON_AIR');

  if v_blocking > 0 then
    raise exception 'This episode has % upcoming or live slot(s). Cancel them first.', v_blocking
      using errcode = '42501';
  end if;

  perform app.begin_workflow();

  update public.episodes
  set status = 'ARCHIVED',
      publish_status = 'ARCHIVED',
      archived_at = coalesce(archived_at, now()),
      show_on_homepage = false
  where id = p_episode_id
  returning * into v_episode;

  perform app.log(
    'EPISODE_ARCHIVED',
    'EPISODE',
    p_episode_id,
    jsonb_build_object('title', v_episode.title, 'publish_status', 'ARCHIVED', 'published_at', v_episode.published_at)
  );

  perform app.end_workflow();
  return v_episode;
exception
  when others then
    perform app.end_workflow();
    raise;
end;
$$;

revoke all on function public.archive_episode(uuid) from public, anon;
grant execute on function public.archive_episode(uuid) to authenticated, service_role;

create or replace function public.activate_episode(p_episode_id uuid)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role    public.user_role := app.current_role();
  v_episode public.episodes%rowtype;
  v_next_editorial public.episode_status;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can reactivate episodes'
      using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  if v_episode.status <> 'ARCHIVED' then
    raise exception 'Only ARCHIVED episodes can be reactivated' using errcode = '42501';
  end if;

  v_next_editorial := case when v_episode.reviewed_at is not null then 'APPROVED' else 'DRAFT' end;

  perform app.begin_workflow();

  update public.episodes
  set status = v_next_editorial,
      archived_at = null,
      publish_status = 'DRAFT',
      show_on_homepage = false
  where id = p_episode_id
  returning * into v_episode;

  perform app.log(
    'EPISODE_ACTIVATED',
    'EPISODE',
    p_episode_id,
    jsonb_build_object('status', v_next_editorial, 'publish_status', 'DRAFT')
  );

  perform app.end_workflow();
  return v_episode;
exception
  when others then
    perform app.end_workflow();
    raise;
end;
$$;

revoke all on function public.activate_episode(uuid) from public, anon;
grant execute on function public.activate_episode(uuid) to authenticated, service_role;

create or replace function public.reopen_episode(p_episode_id uuid)
returns public.episodes
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role     public.user_role := app.current_role();
  v_episode  public.episodes%rowtype;
  v_blocking integer;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can reopen episodes'
      using errcode = '42501';
  end if;

  select * into v_episode from public.episodes where id = p_episode_id for update;
  if not found then
    raise exception 'Episode not found' using errcode = 'P0002';
  end if;

  if v_episode.status not in ('REJECTED', 'APPROVED', 'ARCHIVED') then
    raise exception 'Cannot reopen an episode in % state', v_episode.status
      using errcode = '42501';
  end if;

  select count(*) into v_blocking
  from public.schedules
  where episode_id = p_episode_id
    and status in ('SCHEDULED', 'ON_AIR');

  if v_blocking > 0 then
    raise exception 'Cancel the % scheduled slot(s) for this episode before reopening it', v_blocking
      using errcode = '42501';
  end if;

  perform app.begin_workflow();

  update public.episodes
  set status = 'DRAFT',
      submitted_at = null,
      archived_at = null,
      publish_status = 'DRAFT',
      show_on_homepage = false,
      scheduled_at = null,
      published_at = null,
      expires_at = null,
      homepage_publish_at = null,
      homepage_expires_at = null,
      publish_error = null
  where id = p_episode_id
  returning * into v_episode;

  perform app.log('EPISODE_REOPENED', 'EPISODE', p_episode_id, jsonb_build_object('title', v_episode.title));
  perform app.end_workflow();
  return v_episode;
exception
  when others then
    perform app.end_workflow();
    raise;
end;
$$;

revoke all on function public.reopen_episode(uuid) from public, anon;
grant execute on function public.reopen_episode(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. Explicit announcement lifecycle RPCs: unschedule, fail, retry, archive
-- ---------------------------------------------------------------------------
create or replace function public.unschedule_announcement(p_announcement_id uuid)
returns public.announcements
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role public.user_role := app.current_role();
  v_ann  public.announcements%rowtype;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can unschedule announcements'
      using errcode = '42501';
  end if;

  select * into v_ann from public.announcements where id = p_announcement_id for update;
  if not found then
    raise exception 'Announcement not found' using errcode = 'P0002';
  end if;

  update public.announcements
  set status = 'DRAFT',
      scheduled_at = null,
      published_at = null,
      expires_at = null,
      publish_error = null,
      updated_at = now()
  where id = p_announcement_id
  returning * into v_ann;

  return v_ann;
end;
$$;

revoke all on function public.unschedule_announcement(uuid) from public, anon;
grant execute on function public.unschedule_announcement(uuid) to authenticated, service_role;

create or replace function public.fail_announcement_publish(
  p_announcement_id uuid,
  p_error           text
)
returns public.announcements
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role public.user_role := app.current_role();
  v_ann  public.announcements%rowtype;
  v_err  text := coalesce(nullif(btrim(p_error), ''), 'Announcement publication failed');
begin
  if v_role is not null and v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can mark announcement failure'
      using errcode = '42501';
  elsif v_role is null
        and current_setting('role', true) not in ('service_role', 'supabase_admin', 'postgres')
        and current_user not in ('postgres', 'supabase_admin', 'service_role') then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select * into v_ann from public.announcements where id = p_announcement_id for update;
  if not found then
    raise exception 'Announcement not found' using errcode = 'P0002';
  end if;

  update public.announcements
  set status = 'FAILED',
      publish_error = v_err,
      publish_attempts = coalesce(publish_attempts, 0) + 1,
      last_publish_attempt_at = now(),
      published_at = null,
      updated_at = now()
  where id = p_announcement_id
  returning * into v_ann;

  return v_ann;
end;
$$;

revoke all on function public.fail_announcement_publish(uuid, text) from public, anon;
grant execute on function public.fail_announcement_publish(uuid, text) to authenticated, service_role;

create or replace function public.retry_announcement_publish(
  p_announcement_id uuid,
  p_scheduled_at    timestamptz default null
)
returns public.announcements
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role        public.user_role := app.current_role();
  v_ann         public.announcements%rowtype;
  v_target_time timestamptz;
begin
  if v_role is null or v_role not in ('ADMIN', 'PRODUCER') then
    raise exception 'Only administrators and producers can retry announcement publication'
      using errcode = '42501';
  end if;

  select * into v_ann from public.announcements where id = p_announcement_id for update;
  if not found then
    raise exception 'Announcement not found' using errcode = 'P0002';
  end if;

  if v_ann.status <> 'FAILED' then
    raise exception 'Only FAILED announcements can be retried' using errcode = '22023';
  end if;

  v_target_time := coalesce(p_scheduled_at, v_ann.scheduled_at, now());

  update public.announcements
  set status = 'SCHEDULED',
      publish_error = null,
      scheduled_at = v_target_time,
      updated_at = now()
  where id = p_announcement_id
  returning * into v_ann;

  return v_ann;
end;
$$;

revoke all on function public.retry_announcement_publish(uuid, timestamptz) from public, anon;
grant execute on function public.retry_announcement_publish(uuid, timestamptz) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 10. Transactional & idempotent content lifecycle scheduler RPC
-- ---------------------------------------------------------------------------
create or replace function app._run_content_lifecycle_sync()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now                   timestamptz := now();
  v_ep                    public.episodes%rowtype;
  v_ann                   public.announcements%rowtype;
  v_sched                 record;
  v_closed_ids            uuid[];
  v_err                   text;
  v_exp                   timestamptz;
  v_promoted_episodes     integer := 0;
  v_expired_episodes      integer := 0;
  v_failed_episodes       integer := 0;
  v_promoted_ann          integer := 0;
  v_expired_ann           integer := 0;
  v_failed_ann            integer := 0;
  v_synced_schedules      integer := 0;
begin
  perform app.begin_workflow();

  -- 10a. Close overdue broadcast schedules (SCHEDULED / ON_AIR with end_time <= now)
  with closed as (
    update public.schedules
    set status = 'COMPLETED'
    where status in ('SCHEDULED', 'ON_AIR')
      and end_time <= v_now
    returning id, episode_id, start_time, end_time
  )
  select array_agg(id) into v_closed_ids from closed;

  if v_closed_ids is not null then
    v_synced_schedules := coalesce(array_length(v_closed_ids, 1), 0);

    update public.broadcast_state
    set status = 'OFF_AIR',
        current_schedule_id = null,
        started_at = null,
        updated_at = v_now
    where id = true
      and current_schedule_id = any(v_closed_ids);

    -- Ensure episodes that aired via completed broadcast schedules transition
    -- cleanly to PUBLISHED instead of dropping back to DRAFT/Not Scheduled.
    for v_sched in
      select distinct on (s.episode_id)
        s.episode_id,
        coalesce(s.end_time, s.start_time) as aired_at
      from public.schedules s
      where s.id = any(v_closed_ids)
        and s.episode_id is not null
    loop
      update public.episodes
      set publish_status = 'PUBLISHED',
          published_at = coalesce(published_at, v_sched.aired_at, v_now),
          publish_error = null
      where id = v_sched.episode_id
        and status = 'APPROVED'
        and publish_status in ('DRAFT', 'SCHEDULED')
        and show_on_homepage = false;
    end loop;
  end if;

  -- 10b. Promote due SCHEDULED episodes and expire PUBLISHED episodes with expires_at <= now()
  -- Uses FOR UPDATE SKIP LOCKED for strict idempotency under concurrent execution.
  for v_ep in
    select *
    from public.episodes
    where (
      publish_status = 'SCHEDULED'
      and coalesce(scheduled_at, homepage_publish_at) is not null
      and coalesce(scheduled_at, homepage_publish_at) <= v_now
    ) or (
      publish_status = 'PUBLISHED'
      and coalesce(expires_at, homepage_expires_at) is not null
      and coalesce(expires_at, homepage_expires_at) <= v_now
    )
    for update skip locked
  loop
    v_exp := coalesce(v_ep.expires_at, v_ep.homepage_expires_at);

    if v_ep.publish_status = 'SCHEDULED' then
      v_err := app.episode_publish_failure_reason(v_ep);

      if v_err is not null then
        update public.episodes
        set publish_status = 'FAILED',
            publish_error = v_err,
            publish_attempts = coalesce(publish_attempts, 0) + 1,
            last_publish_attempt_at = v_now,
            published_at = null
        where id = v_ep.id;

        perform app.log(
          'EPISODE_PUBLISH_FAILED',
          'EPISODE',
          v_ep.id,
          jsonb_build_object('error', v_err, 'attempts', coalesce(v_ep.publish_attempts, 0) + 1)
        );
        v_failed_episodes := v_failed_episodes + 1;
      elsif v_exp is not null and v_exp <= v_now then
        update public.episodes
        set publish_status = 'EXPIRED',
            published_at = coalesce(published_at, coalesce(scheduled_at, homepage_publish_at), v_now),
            expires_at = v_exp,
            homepage_expires_at = v_exp,
            publish_error = null,
            publish_attempts = coalesce(publish_attempts, 0) + 1,
            last_publish_attempt_at = v_now
        where id = v_ep.id;

        perform app.log(
          'EPISODE_EXPIRED',
          'EPISODE',
          v_ep.id,
          jsonb_build_object('expires_at', v_exp)
        );
        v_expired_episodes := v_expired_episodes + 1;
      else
        update public.episodes
        set publish_status = 'PUBLISHED',
            published_at = coalesce(published_at, v_now),
            expires_at = v_exp,
            homepage_expires_at = v_exp,
            publish_error = null,
            publish_attempts = coalesce(publish_attempts, 0) + 1,
            last_publish_attempt_at = v_now
        where id = v_ep.id;

        perform app.log(
          'EPISODE_PUBLISHED',
          'EPISODE',
          v_ep.id,
          jsonb_build_object('published_at', v_now, 'expires_at', v_exp)
        );
        v_promoted_episodes := v_promoted_episodes + 1;
      end if;
    elsif v_ep.publish_status = 'PUBLISHED' and v_exp is not null and v_exp <= v_now then
      update public.episodes
      set publish_status = 'EXPIRED',
          expires_at = v_exp,
          homepage_expires_at = v_exp
      where id = v_ep.id;

      perform app.log(
        'EPISODE_EXPIRED',
        'EPISODE',
        v_ep.id,
        jsonb_build_object('expires_at', v_exp, 'published_at', v_ep.published_at)
      );
      v_expired_episodes := v_expired_episodes + 1;
    end if;
  end loop;

  -- 10c. Promote due SCHEDULED announcements and expire PUBLISHED announcements with expires_at <= now()
  for v_ann in
    select *
    from public.announcements
    where (
      status = 'SCHEDULED'
      and scheduled_at is not null
      and scheduled_at <= v_now
    ) or (
      status = 'PUBLISHED'
      and expires_at is not null
      and expires_at <= v_now
    )
    for update skip locked
  loop
    if v_ann.status = 'SCHEDULED' then
      if coalesce(btrim(v_ann.title), '') = '' or coalesce(btrim(v_ann.message), '') = '' then
        update public.announcements
        set status = 'FAILED',
            publish_error = 'Announcement title and message cannot be empty',
            publish_attempts = coalesce(publish_attempts, 0) + 1,
            last_publish_attempt_at = v_now,
            updated_at = v_now
        where id = v_ann.id;
        v_failed_ann := v_failed_ann + 1;
      elsif v_ann.expires_at is not null and v_ann.expires_at <= v_ann.scheduled_at then
        update public.announcements
        set status = 'FAILED',
            publish_error = 'Announcement expiry time must be after scheduled publish time',
            publish_attempts = coalesce(publish_attempts, 0) + 1,
            last_publish_attempt_at = v_now,
            updated_at = v_now
        where id = v_ann.id;
        v_failed_ann := v_failed_ann + 1;
      elsif v_ann.expires_at is not null and v_ann.expires_at <= v_now then
        update public.announcements
        set status = 'EXPIRED',
            published_at = coalesce(published_at, v_now),
            publish_error = null,
            publish_attempts = coalesce(publish_attempts, 0) + 1,
            last_publish_attempt_at = v_now,
            updated_at = v_now
        where id = v_ann.id;
        v_expired_ann := v_expired_ann + 1;
      else
        update public.announcements
        set status = 'PUBLISHED',
            published_at = coalesce(published_at, v_now),
            publish_error = null,
            publish_attempts = coalesce(publish_attempts, 0) + 1,
            last_publish_attempt_at = v_now,
            updated_at = v_now
        where id = v_ann.id;
        v_promoted_ann := v_promoted_ann + 1;
      end if;
    elsif v_ann.status = 'PUBLISHED' and v_ann.expires_at is not null and v_ann.expires_at <= v_now then
      update public.announcements
      set status = 'EXPIRED',
          updated_at = v_now
      where id = v_ann.id;
      v_expired_ann := v_expired_ann + 1;
    end if;
  end loop;

  perform app.end_workflow();

  return jsonb_build_object(
    'promoted_episodes', v_promoted_episodes,
    'expired_episodes', v_expired_episodes,
    'failed_episodes', v_failed_episodes,
    'promoted_announcements', v_promoted_ann,
    'expired_announcements', v_expired_ann,
    'failed_announcements', v_failed_ann,
    'synced_schedules', v_synced_schedules,
    'synced_at', v_now
  );
exception
  when others then
    perform app.end_workflow();
    raise;
end;
$$;

revoke all on function app._run_content_lifecycle_sync() from public, anon, authenticated;

create or replace function public.sync_content_lifecycle()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if app.current_role() is null
     and current_setting('role', true) not in ('service_role', 'supabase_admin', 'postgres')
     and current_user not in ('postgres', 'supabase_admin', 'service_role') then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  return app._run_content_lifecycle_sync();
end;
$$;

revoke all on function public.sync_content_lifecycle() from public, anon;
grant execute on function public.sync_content_lifecycle() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 11. Conditional pg_cron registration (runs every minute in production DB)
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    begin
      perform cron.unschedule('vit-radio-content-lifecycle-sync');
    exception
      when others then null;
    end;

    perform cron.schedule(
      'vit-radio-content-lifecycle-sync',
      '* * * * *',
      'select public.sync_content_lifecycle();'
    );
  end if;
exception
  when others then
    -- Safe no-op if pg_cron schema/permissions are absent (e.g. PGlite local tests)
    null;
end $$;


-- ###########################################################################
-- SOURCE: supabase/migrations/20261114000001_audio_upload_limit_100mb.sql
-- ###########################################################################


-- =============================================================================
-- Migration: 20261114000001_audio_upload_limit_100mb.sql
-- Description: Update audio file upload limit from 50 MB to 100 MB (104,857,600 bytes)
-- =============================================================================

-- 1. Update audio_files check constraint to 100 MB
alter table public.audio_files
  drop constraint if exists audio_files_file_size_check;

alter table public.audio_files
  add constraint audio_files_file_size_check
  check (file_size > 0 and file_size <= 104857600);

-- 2. Update radio-audio bucket file size limit to 100 MB (104,857,600 bytes)
update storage.buckets
set file_size_limit = 104857600
where id = 'radio-audio';


-- ###########################################################################
-- SOURCE: supabase/seed.sql
-- ###########################################################################


-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- DEVELOPMENT SEED
--
-- !! DEVELOPMENT DATA ONLY !!
-- Every account below uses the same well-known password and every record is
-- marked as sample data. Never run this file against a production project.
--
-- Dev password for all accounts: radio-dev-2025
--
--   admin@vitradio.dev      ADMIN      Ananya Krishnan
--   producer@vitradio.dev   PRODUCER   Rohit Menon
--   rj.sneha@vitradio.dev   RJ         Sneha Iyer
--   rj.karthik@vitradio.dev RJ         Karthik Rao
--   qc@vitradio.dev         QC         Meera Nair
--
-- Extra Admin:
--   vitcr@vit.ac.in         ADMIN      (password: growiota@vitcr)
--
-- The audio rows point at storage paths that are NOT uploaded by this script.
-- Playback of seeded episodes will 404 until a real file is uploaded through
-- the app -- that is expected, and keeps the seed free of binary blobs.
-- =============================================================================

-- Seeding legitimately writes states that the workflow normally owns, so the
-- guard triggers are told this transaction is a workflow transaction.
select set_config('app.workflow', 'on', false);

-- -----------------------------------------------------------------------------
-- Auth users. The on_auth_user_created trigger creates the matching profiles;
-- roles come from raw_app_meta_data, which is the service-role-only field.
-- -----------------------------------------------------------------------------
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
values
  ('11111111-1111-4111-8111-111111111111', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'admin@vitradio.dev',
   extensions.crypt('radio-dev-2025', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"],"role":"ADMIN"}'::jsonb,
   '{"full_name":"Ananya Krishnan"}'::jsonb, now(), now()),

  ('22222222-2222-4222-8222-222222222222', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'producer@vitradio.dev',
   extensions.crypt('radio-dev-2025', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"],"role":"PRODUCER"}'::jsonb,
   '{"full_name":"Rohit Menon"}'::jsonb, now(), now()),

  ('33333333-3333-4333-8333-333333333333', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'rj.sneha@vitradio.dev',
   extensions.crypt('radio-dev-2025', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"],"role":"RJ"}'::jsonb,
   '{"full_name":"Sneha Iyer"}'::jsonb, now(), now()),

  ('44444444-4444-4444-8444-444444444444', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'rj.karthik@vitradio.dev',
   extensions.crypt('radio-dev-2025', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"],"role":"RJ"}'::jsonb,
   '{"full_name":"Karthik Rao"}'::jsonb, now(), now()),

   ('55555555-5555-4555-8555-555555555555', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'qc@vitradio.dev',
   extensions.crypt('radio-dev-2025', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"],"role":"QC"}'::jsonb,
   '{"full_name":"Meera Nair"}'::jsonb, now(), now()),

  ('66666666-6666-4666-8666-666666666666', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'vitcr@vit.ac.in',
   extensions.crypt('growiota@vitcr', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"],"role":"ADMIN"}'::jsonb,
   '{"full_name":"VIT Community Radio"}'::jsonb, now(), now())
on conflict (id) do nothing;

-- GoTrue scans the token columns of auth.users into non-nullable Go strings, so
-- a NULL left by a hand-written INSERT makes every login fail with
-- "Database error querying schema" (HTTP 500). They must be empty strings, not
-- NULL. The column list differs between GoTrue versions, so each one is
-- normalised only if it exists rather than being named in the INSERT above.
do $$
declare
  v_col text;
begin
  foreach v_col in array array[
    'confirmation_token', 'recovery_token', 'email_change', 'email_change_token_new',
    'email_change_token_current', 'phone_change', 'phone_change_token',
    'reauthentication_token'
  ]
  loop
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'auth' and table_name = 'users' and column_name = v_col
    ) then
      execute format(
        'update auth.users set %I = coalesce(%I, %L) where email like %L or email = %L',
        v_col, v_col, '', '%@vitradio.dev', 'vitcr@vit.ac.in'
      );
    end if;
  end loop;
end;
$$;

-- Email/password identity rows, required by GoTrue for password sign-in.
insert into auth.identities (user_id, provider_id, provider, identity_data, created_at, updated_at)
select u.id, u.id::text, 'email',
       jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
       now(), now()
from auth.users u
where u.email like '%@vitradio.dev' or u.email = 'vitcr@vit.ac.in'
on conflict (provider, provider_id) do nothing;

-- -----------------------------------------------------------------------------
-- Programs
-- -----------------------------------------------------------------------------
insert into public.programs
  (id, name, description, host_name, category, default_duration_minutes,
   requires_audio, active, created_by)
values
  ('a0000000-0000-4000-8000-000000000001', 'VIT Campus Connect',
   'SAMPLE DATA. Weekly round-up of campus news, notices and student initiatives.',
   'Sneha Iyer', 'CAMPUS NEWS', 60, true, true, '22222222-2222-4222-8222-222222222222'),

  ('a0000000-0000-4000-8000-000000000002', 'Campus Pulse',
   'SAMPLE DATA. Music, requests and dedications from across the VIT hostels.',
   'Karthik Rao', 'MUSIC', 60, true, true, '22222222-2222-4222-8222-222222222222'),

  ('a0000000-0000-4000-8000-000000000003', 'VIT Voices',
   'SAMPLE DATA. Long-form interviews with faculty, alumni and student leaders.',
   'Rohit Menon', 'TALK', 45, true, true, '22222222-2222-4222-8222-222222222222'),

  ('a0000000-0000-4000-8000-000000000004', 'Student Spotlight',
   'SAMPLE DATA. One student, one story, every week.',
   'Sneha Iyer', 'FEATURE', 30, true, true, '11111111-1111-4111-8111-111111111111'),

  -- Kept inactive so business rule 9 (no new schedules for inactive programs)
  -- is visible in the dev data.
  ('a0000000-0000-4000-8000-000000000005', 'Exam Week Special',
   'SAMPLE DATA. Runs only during end-semester exams. Currently off the air.',
   'Rohit Menon', 'SEASONAL', 30, false, false, '11111111-1111-4111-8111-111111111111')
on conflict (id) do nothing;

-- -----------------------------------------------------------------------------
-- Episodes, covering every content state
-- -----------------------------------------------------------------------------
insert into public.episodes
  (id, program_id, title, description, episode_number, host_name, assigned_rj,
   status, submitted_at, reviewed_at, duration_seconds, created_by)
values
  -- APPROVED, already broadcast
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
   'Orientation Week Round-Up', 'SAMPLE DATA. Everything first-years need to know.',
   12, 'Sneha Iyer', '33333333-3333-4333-8333-333333333333',
   'APPROVED', now() - interval '5 days', now() - interval '4 days', 3480,
   '33333333-3333-4333-8333-333333333333'),

  -- APPROVED, aired earlier today
  ('b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002',
   'Hostel Request Hour', 'SAMPLE DATA. Top ten requests from Q block.',
   34, 'Karthik Rao', '44444444-4444-4444-8444-444444444444',
   'APPROVED', now() - interval '3 days', now() - interval '2 days', 3550,
   '44444444-4444-4444-8444-444444444444'),

  -- APPROVED, in the current slot
  ('b0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000003',
   'In Conversation: Robotics Club', 'SAMPLE DATA. Building a Mars rover in Vellore.',
   7, 'Rohit Menon', '33333333-3333-4333-8333-333333333333',
   'APPROVED', now() - interval '2 days', now() - interval '1 day', 2650,
   '22222222-2222-4222-8222-222222222222'),

  -- APPROVED, scheduled next
  ('b0000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000004',
   'The Girl Who Codes at 3 AM', 'SAMPLE DATA. A final-year student on her open-source work.',
   19, 'Sneha Iyer', '33333333-3333-4333-8333-333333333333',
   'APPROVED', now() - interval '2 days', now() - interval '1 day', 1760,
   '33333333-3333-4333-8333-333333333333'),

  -- PENDING_QC, waiting on the QC desk
  ('b0000000-0000-4000-8000-000000000005', 'a0000000-0000-4000-8000-000000000001',
   'Placement Season Explained', 'SAMPLE DATA. What the placement calendar means for you.',
   13, 'Sneha Iyer', '33333333-3333-4333-8333-333333333333',
   'PENDING_QC', now() - interval '6 hours', null, 3300,
   '33333333-3333-4333-8333-333333333333'),

  -- PENDING_QC, second item in the queue
  ('b0000000-0000-4000-8000-000000000006', 'a0000000-0000-4000-8000-000000000002',
   'Retro Bollywood Hour', 'SAMPLE DATA. Playlist from the 90s.',
   35, 'Karthik Rao', '44444444-4444-4444-8444-444444444444',
   'PENDING_QC', now() - interval '2 hours', null, 3600,
   '44444444-4444-4444-8444-444444444444'),

  -- REJECTED, needs a re-record
  ('b0000000-0000-4000-8000-000000000007', 'a0000000-0000-4000-8000-000000000003',
   'Alumni Special (draft cut)', 'SAMPLE DATA. Interview with a 2018 alumnus.',
   8, 'Rohit Menon', '44444444-4444-4444-8444-444444444444',
   'REJECTED', now() - interval '2 days', now() - interval '1 day', 2400,
   '44444444-4444-4444-8444-444444444444'),

  -- DRAFT, still being written
  ('b0000000-0000-4000-8000-000000000008', 'a0000000-0000-4000-8000-000000000004',
   'Spotlight: Athletics Meet', 'SAMPLE DATA. Script in progress, no audio yet.',
   20, 'Sneha Iyer', '33333333-3333-4333-8333-333333333333',
   'DRAFT', null, null, null,
   '33333333-3333-4333-8333-333333333333'),

  -- ARCHIVED, retired from rotation
  ('b0000000-0000-4000-8000-000000000009', 'a0000000-0000-4000-8000-000000000001',
   'Freshers Special 2023', 'SAMPLE DATA. Retired, kept for the archive.',
   1, 'Sneha Iyer', null,
   'ARCHIVED', now() - interval '400 days', now() - interval '399 days', 3000,
   '22222222-2222-4222-8222-222222222222')
on conflict (id) do nothing;

-- -----------------------------------------------------------------------------
-- Audio metadata. Paths follow episodes/{episode_id}/{filename}.
-- -----------------------------------------------------------------------------
insert into public.audio_files
  (id, episode_id, file_name, storage_path, mime_type, file_size, duration_seconds, uploaded_by)
values
  ('c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001',
   'campus-connect-12.mp3',
   'episodes/b0000000-0000-4000-8000-000000000001/campus-connect-12.mp3',
   'audio/mpeg', 45680000, 3480, '33333333-3333-4333-8333-333333333333'),

  ('c0000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000002',
   'campus-pulse-34.mp3',
   'episodes/b0000000-0000-4000-8000-000000000002/campus-pulse-34.mp3',
   'audio/mpeg', 46800000, 3550, '44444444-4444-4444-8444-444444444444'),

  ('c0000000-0000-4000-8000-000000000003', 'b0000000-0000-4000-8000-000000000003',
   'vit-voices-07.mp3',
   'episodes/b0000000-0000-4000-8000-000000000003/vit-voices-07.mp3',
   'audio/mpeg', 42400000, 2650, '22222222-2222-4222-8222-222222222222'),

  ('c0000000-0000-4000-8000-000000000004', 'b0000000-0000-4000-8000-000000000004',
   'spotlight-19.mp3',
   'episodes/b0000000-0000-4000-8000-000000000004/spotlight-19.mp3',
   'audio/mpeg', 28160000, 1760, '33333333-3333-4333-8333-333333333333'),

  ('c0000000-0000-4000-8000-000000000005', 'b0000000-0000-4000-8000-000000000005',
   'campus-connect-13.mp3',
   'episodes/b0000000-0000-4000-8000-000000000005/campus-connect-13.mp3',
   'audio/mpeg', 42800000, 3300, '33333333-3333-4333-8333-333333333333'),

  ('c0000000-0000-4000-8000-000000000006', 'b0000000-0000-4000-8000-000000000006',
   'campus-pulse-35.mp3',
   'episodes/b0000000-0000-4000-8000-000000000006/campus-pulse-35.mp3',
   'audio/mpeg', 47600000, 3600, '44444444-4444-4444-8444-444444444444'),

  ('c0000000-0000-4000-8000-000000000007', 'b0000000-0000-4000-8000-000000000007',
   'vit-voices-08-cut1.mp3',
   'episodes/b0000000-0000-4000-8000-000000000007/vit-voices-08-cut1.mp3',
   'audio/mpeg', 38400000, 2400, '44444444-4444-4444-8444-444444444444'),

  ('c0000000-0000-4000-8000-000000000009', 'b0000000-0000-4000-8000-000000000009',
   'freshers-2023.mp3',
   'episodes/b0000000-0000-4000-8000-000000000009/freshers-2023.mp3',
   'audio/mpeg', 48000000, 3000, '22222222-2222-4222-8222-222222222222')
on conflict (id) do nothing;

-- Point each episode at its current audio file.
update public.episodes e
   set audio_file_id = a.id
  from public.audio_files a
 where a.episode_id = e.id
   and e.audio_file_id is null;

-- -----------------------------------------------------------------------------
-- QC history
-- -----------------------------------------------------------------------------
insert into public.qc_reviews (episode_id, reviewer_id, decision, comment, created_at)
values
  ('b0000000-0000-4000-8000-000000000001', '55555555-5555-4555-8555-555555555555',
   'APPROVED', 'Levels are clean, content approved for air.', now() - interval '4 days'),
  ('b0000000-0000-4000-8000-000000000002', '55555555-5555-4555-8555-555555555555',
   'APPROVED', 'Good to go.', now() - interval '2 days'),
  ('b0000000-0000-4000-8000-000000000003', '55555555-5555-4555-8555-555555555555',
   'APPROVED', 'Approved. Trim the intro next time.', now() - interval '1 day'),
  ('b0000000-0000-4000-8000-000000000004', '55555555-5555-4555-8555-555555555555',
   'APPROVED', 'Lovely piece, approved.', now() - interval '1 day'),
  ('b0000000-0000-4000-8000-000000000007', '55555555-5555-4555-8555-555555555555',
   'REJECTED', 'Background hum through the middle section and the guest name is mispronounced at 04:12. Please re-record and resubmit.',
   now() - interval '1 day')
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- Schedule grid. Times are relative to now() so the dev data always looks live.
-- -----------------------------------------------------------------------------
insert into public.schedules
  (id, program_id, episode_id, start_time, end_time, status, notes, created_by)
values
  ('d0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
   'b0000000-0000-4000-8000-000000000001',
   now() - interval '1 day 6 hours', now() - interval '1 day 5 hours',
   'COMPLETED', 'SAMPLE DATA. Aired yesterday evening.',
   '22222222-2222-4222-8222-222222222222'),

  ('d0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002',
   'b0000000-0000-4000-8000-000000000002',
   now() - interval '3 hours', now() - interval '2 hours',
   'COMPLETED', 'SAMPLE DATA. Aired earlier today.',
   '22222222-2222-4222-8222-222222222222'),

  -- The slot covering "now": ready for an operator to press Go Live.
  ('d0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000003',
   'b0000000-0000-4000-8000-000000000003',
   now() - interval '15 minutes', now() + interval '30 minutes',
   'SCHEDULED', 'SAMPLE DATA. Current slot.',
   '22222222-2222-4222-8222-222222222222'),

  ('d0000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000004',
   'b0000000-0000-4000-8000-000000000004',
   now() + interval '1 hour', now() + interval '1 hour 30 minutes',
   'SCHEDULED', 'SAMPLE DATA. Next up.',
   '11111111-1111-4111-8111-111111111111'),

  -- A live slot with no pre-recorded episode.
  ('d0000000-0000-4000-8000-000000000005', 'a0000000-0000-4000-8000-000000000002',
   null,
   now() + interval '1 day', now() + interval '1 day 1 hour',
   'SCHEDULED', 'SAMPLE DATA. Live request show, no pre-recorded audio.',
   '22222222-2222-4222-8222-222222222222')
on conflict (id) do nothing;

-- The station starts offline. Going on air is an explicit operator action.
update public.broadcast_state
   set status = 'OFFLINE', current_schedule_id = null, started_at = null, updated_at = now()
 where id;

select set_config('app.workflow', 'off', false);
