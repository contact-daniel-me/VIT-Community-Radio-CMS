-- =============================================================================
-- VIT COMMUNITY RADIO CMS -- PROTECTED SUPER ADMIN ROLE & CONSTRAINTS
--
-- Designates vitcr@vit.ac.in as the permanently protected Super Admin of the CMS.
-- Enforces database-level guards preventing other administrators from:
--   1. Changing or downgrading its role from ADMIN
--   2. Deactivating the account
--   3. Deleting the account via delete_user RPC or direct profile deletion
--   4. Resetting the Super Admin's password by another administrator
--   5. Any bulk operation affecting the Super Admin account
-- =============================================================================

-- 1. Ensure Super Admin account in profiles is marked active and ADMIN
update public.profiles
   set role = 'ADMIN',
       active = true,
       approved_at = coalesce(approved_at, now())
 where lower(trim(email)) = 'vitcr@vit.ac.in';

-- 2. Enhanced guard trigger on profiles: prevent role change, deactivation, or unauthorized update of Super Admin
create or replace function app.guard_profile_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_is_super_admin boolean;
begin
  -- Identity columns are owned by auth, not by the app.
  new.id    := old.id;
  new.email := old.email;

  v_is_super_admin := lower(trim(old.email)) = 'vitcr@vit.ac.in';

  -- Super Admin Protection:
  -- The Super Admin account (vitcr@vit.ac.in) is permanent and protected.
  if v_is_super_admin then
    -- Role cannot be changed or downgraded
    if new.role is distinct from old.role then
      raise exception 'The Super Admin account (vitcr@vit.ac.in) role is permanent and cannot be modified or downgraded'
        using errcode = '42501';
    end if;

    -- Cannot be deactivated
    if new.active is distinct from old.active and not new.active then
      raise exception 'The Super Admin account (vitcr@vit.ac.in) is permanently protected and cannot be deactivated'
        using errcode = '42501';
    end if;

    -- Other administrators cannot update the Super Admin account
    if auth.uid() is not null and auth.uid() <> old.id and not app.is_trusted_session() then
      raise exception 'Other administrators cannot modify the Super Admin account'
        using errcode = '42501';
    end if;
  end if;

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

-- 3. Guard against direct or cascading deletion of Super Admin profile row
create or replace function app.guard_profile_delete()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if lower(trim(old.email)) = 'vitcr@vit.ac.in' then
    raise exception 'The Super Admin account (vitcr@vit.ac.in) is permanently protected and cannot be deleted'
      using errcode = '42501';
  end if;
  return old;
end;
$$;

drop trigger if exists profiles_guard_delete on public.profiles;
create trigger profiles_guard_delete
  before delete on public.profiles
  for each row execute function app.guard_profile_delete();

-- 4. Enhanced delete_user RPC: explicitly block deletion of vitcr@vit.ac.in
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
  if not app.is_admin() and not app.is_trusted_session() then
    raise exception 'Only an administrator can delete an account'
      using errcode = '42501';
  end if;

  if p_user_id = auth.uid() then
    raise exception 'You cannot delete your own account'
      using errcode = '42501';
  end if;

  select * into v_profile from public.profiles where id = p_user_id;
  if not found then
    raise exception 'User not found' using errcode = 'P0002';
  end if;

  -- Super Admin Protection
  if lower(trim(v_profile.email)) = 'vitcr@vit.ac.in' then
    raise exception 'The Super Admin account (vitcr@vit.ac.in) is permanently protected and cannot be deleted'
      using errcode = '42501';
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

  -- Station records checks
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
      v_profile.full_name,
      array_to_string(v_blocks, ', ')
      using errcode = '23503';
  end if;

  perform app.log('PROFILE_DELETED', 'PROFILE', p_user_id,
    jsonb_build_object('email', v_profile.email, 'full_name', v_profile.full_name, 'deleted_by', auth.uid()));

  delete from auth.users where id = p_user_id;

  return jsonb_build_object('id', p_user_id, 'email', v_profile.email, 'full_name', v_profile.full_name);
end;
$$;

-- 5. Enhanced admin_set_user_password RPC: prevent other admins from changing Super Admin password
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
  if not app.is_admin() and not app.is_trusted_session() then
    raise exception 'Only administrators can change user passwords'
      using errcode = '42501';
  end if;

  if p_new_password is null or char_length(p_new_password) < 8 then
    raise exception 'Password must be at least 8 characters long'
      using errcode = '22023';
  end if;

  select * into v_profile from public.profiles where id = p_user_id;
  if not found then
    raise exception 'User not found' using errcode = 'P0002';
  end if;

  -- Super Admin password protection: another administrator cannot change Super Admin password
  if lower(trim(v_profile.email)) = 'vitcr@vit.ac.in' and auth.uid() is not null and auth.uid() <> p_user_id and not app.is_trusted_session() then
    raise exception 'Other administrators cannot reset the Super Admin password'
      using errcode = '42501';
  end if;

  update auth.users
     set encrypted_password = extensions.crypt(p_new_password, extensions.gen_salt('bf')),
         updated_at = now()
   where id = p_user_id;

  if not found then
    raise exception 'User auth account not found' using errcode = 'P0002';
  end if;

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
