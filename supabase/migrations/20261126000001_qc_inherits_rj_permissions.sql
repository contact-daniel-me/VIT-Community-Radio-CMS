-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- QC ROLE INHERITS FULL RJ PERMISSIONS
--
-- Grants the Quality Control (QC) role full Radio Jockey (RJ) capabilities:
-- 1. start_broadcast: QC role can put scheduled broadcasts on air.
-- 2. end_broadcast: QC role can take broadcasts off air.
-- Combined with existing studio booking, episode creation, audio upload,
-- and QC review capabilities, QC now functions as a full-fledged RJ while
-- retaining all existing QC-specific workflows and review capabilities.
-- =============================================================================

-- 1. Update start_broadcast to allow QC users alongside ADMIN, PRODUCER, RJ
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

comment on function public.start_broadcast(uuid) is
  'Puts a scheduled slot on air. Callable by administrators, producers, radio jockeys (RJ), and QC users.';

-- 2. Update end_broadcast to allow QC users alongside ADMIN, PRODUCER, RJ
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

comment on function public.end_broadcast() is
  'Takes the current on-air slot off air. Callable by administrators, producers, radio jockeys (RJ), and QC users.';
