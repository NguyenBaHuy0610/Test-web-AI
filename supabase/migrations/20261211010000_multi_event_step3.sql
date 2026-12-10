-- Multi-event upgrade, step 3: add/remove event members with account
-- reuse by email, plus creator-becomes-leader trigger (decision D).
-- Spec: DAC-TA-DA-SU-KIEN-20261211.md section 3.1-3.2 (approved
-- 2026-12-11). Additive only: no existing row is changed.
-- Baseline before apply (2026-12-11): events=37 members=10 tasks=119
-- assignments=49 event_members=0; members emails unique per workspace
-- (verified: no duplicates, no nulls), so the unique index is safe.
begin;

-- Reuse lookup must be deterministic: one member row per email per
-- workspace. Verified clean on live data before this migration.
create unique index if not exists members_workspace_email_uidx
  on public.members (workspace_id, lower(email))
  where email is not null and email <> '';

-- Add or update one event member by email.
-- Returns jsonb status:
--   reused          existing workspace account added to the event
--   updated         already in the event; function/role updated
--   needs_account   email unknown in this workspace; caller creates
--                   the account (Edge Function) then calls again
--   removed_member  email belongs to a member removed from workspace
--   blocked_last_leader  update would demote the event's only leader
-- Raises: event_not_found (also for other workspaces, no leak),
-- not_event_leader, invalid_email, invalid_function, invalid_role.
create or replace function public.aecpt_add_event_member(
  p_event_id text,
  p_email text,
  p_function_group text,
  p_event_role text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_function text := lower(trim(coalesce(p_function_group, '')));
  v_role text := lower(trim(coalesce(p_event_role, 'member')));
  v_workspace text;
  v_member_id text;
  v_removed_at timestamptz;
  v_existing public.event_members%rowtype;
  v_event_member_id text;
begin
  select workspace_id into v_workspace
    from public.events where event_id = p_event_id;
  if v_workspace is null or v_workspace <> public.my_workspace_id() then
    raise exception 'event_not_found';
  end if;
  if not public.is_event_leader(p_event_id) then
    raise exception 'not_event_leader';
  end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'invalid_email';
  end if;
  if v_function not in ('content', 'design', 'photo', 'edit') then
    raise exception 'invalid_function';
  end if;
  if v_role not in ('leader', 'member') then
    raise exception 'invalid_role';
  end if;

  select member_id, removed_from_workspace_at
    into v_member_id, v_removed_at
    from public.members
   where workspace_id = v_workspace and lower(email) = v_email;
  if v_member_id is null then
    return jsonb_build_object('status', 'needs_account', 'email', v_email);
  end if;
  if v_removed_at is not null then
    return jsonb_build_object('status', 'removed_member', 'member_id', v_member_id);
  end if;

  select * into v_existing
    from public.event_members
   where event_id = p_event_id and member_id = v_member_id;
  if found then
    if v_existing.event_role = 'leader' and v_role = 'member'
       and (select count(*) from public.event_members
             where event_id = p_event_id and event_role = 'leader') <= 1 then
      return jsonb_build_object('status', 'blocked_last_leader', 'member_id', v_member_id);
    end if;
    update public.event_members
       set function_group = v_function,
           event_role = v_role,
           updated_at = now()
     where event_member_id = v_existing.event_member_id;
    return jsonb_build_object(
      'status', 'updated',
      'member_id', v_member_id,
      'event_member_id', v_existing.event_member_id
    );
  end if;

  insert into public.event_members
    (event_id, member_id, function_group, event_role, created_by)
  values
    (p_event_id, v_member_id, v_function, v_role, public.current_member_id())
  returning event_member_id into v_event_member_id;
  return jsonb_build_object(
    'status', 'reused',
    'member_id', v_member_id,
    'event_member_id', v_event_member_id
  );
end;
$function$;

-- Remove one event member. Blocked (returned, not raised) when the
-- member is the event's only leader or still carries open work in
-- the event, so removal never orphans unfinished assignments.
create or replace function public.aecpt_remove_event_member(
  p_event_id text,
  p_member_id text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_workspace text;
  v_existing public.event_members%rowtype;
  v_open_tasks integer;
  v_backup_tasks integer;
begin
  select workspace_id into v_workspace
    from public.events where event_id = p_event_id;
  if v_workspace is null or v_workspace <> public.my_workspace_id() then
    raise exception 'event_not_found';
  end if;
  if not public.is_event_leader(p_event_id) then
    raise exception 'not_event_leader';
  end if;

  select * into v_existing
    from public.event_members
   where event_id = p_event_id and member_id = p_member_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  if v_existing.event_role = 'leader'
     and (select count(*) from public.event_members
           where event_id = p_event_id and event_role = 'leader') <= 1 then
    return jsonb_build_object('status', 'blocked_last_leader');
  end if;

  select
    count(*) filter (where ta.member_id = p_member_id),
    count(*) filter (where ta.backup_member_id = p_member_id)
    into v_open_tasks, v_backup_tasks
    from public.task_assignments ta
    join public.tasks t on t.task_id = ta.task_id
   where t.event_id = p_event_id
     and coalesce(ta.is_done, false) = false
     and (ta.member_id = p_member_id or ta.backup_member_id = p_member_id);
  if coalesce(v_open_tasks, 0) > 0 or coalesce(v_backup_tasks, 0) > 0 then
    return jsonb_build_object(
      'status', 'blocked_open_tasks',
      'open_tasks', coalesce(v_open_tasks, 0),
      'backup_tasks', coalesce(v_backup_tasks, 0)
    );
  end if;

  delete from public.event_members
   where event_member_id = v_existing.event_member_id;
  return jsonb_build_object('status', 'removed');
end;
$function$;

revoke all on function public.aecpt_add_event_member(text, text, text, text) from public;
revoke all on function public.aecpt_remove_event_member(text, text) from public;
grant execute on function public.aecpt_add_event_member(text, text, text, text) to authenticated;
grant execute on function public.aecpt_remove_event_member(text, text) to authenticated;

-- Decision D: the workspace leader who creates an event becomes its
-- first event leader. Runs server-side so every creation path
-- (direct insert, attachment RPC) is covered. Skips silently when
-- there is no signed-in creator (service-role or migration inserts),
-- leaving the legacy bridge in charge of visibility. The creator's
-- function defaults to their first roster function; an event leader
-- can change it later in the members panel.
create or replace function public.aecpt_event_creator_leader()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_member_id text := public.current_member_id();
  v_function text;
begin
  if v_member_id is null then
    return new;
  end if;
  if public.member_workspace(v_member_id) is distinct from new.workspace_id then
    return new;
  end if;
  select lower(role) into v_function
    from public.member_roles
   where member_id = v_member_id
     and lower(role) in ('content', 'design', 'photo', 'edit')
   order by in_roster desc
   limit 1;
  insert into public.event_members
    (event_id, member_id, function_group, event_role, created_by)
  values
    (new.event_id, v_member_id, coalesce(v_function, 'content'), 'leader', v_member_id)
  on conflict (event_id, member_id) do nothing;
  return new;
end;
$function$;

drop trigger if exists trg_event_creator_leader on public.events;
create trigger trg_event_creator_leader
  after insert on public.events
  for each row execute function public.aecpt_event_creator_leader();

-- Step 2 correction found while testing step 3: events_select used
-- can_read_event(event_id), which looks the event up in the events
-- table itself. With INSERT ... RETURNING (the app's create-event
-- path), the new row is not yet visible to that STABLE lookup, so
-- creation failed RLS. The row-based variant below receives the
-- row's own columns instead of re-querying events. It stays
-- SECURITY DEFINER so its event_members checks bypass RLS:
-- inlining those checks in the policy would leak, because a
-- non-participant cannot see event_members rows and the legacy
-- bridge ("no members yet") would wrongly evaluate true.
create or replace function public.event_has_members(p_event_id text)
returns boolean
language sql stable security definer
set search_path to 'public'
as $function$
  select exists (
    select 1 from public.event_members em where em.event_id = p_event_id
  );
$function$;

create or replace function public.can_read_event_row(p_event_id text, p_workspace_id text)
returns boolean
language sql stable security definer
set search_path to 'public'
as $function$
  select p_workspace_id = public.my_workspace_id()
    and (
      public.is_leader()
      or not public.event_has_members(p_event_id)
      or exists (
        select 1 from public.event_members em
        where em.event_id = p_event_id
          and em.member_id = public.current_member_id()
      )
    );
$function$;

alter policy events_select on public.events
  using (public.can_read_event_row(event_id, workspace_id));

commit;
