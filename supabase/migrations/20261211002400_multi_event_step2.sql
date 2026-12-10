-- Multi-event upgrade, step 2: membership-based RLS/API gates.
-- Spec: DAC-TA-DA-SU-KIEN-20261211.md section 4 (approved 2026-12-11).
-- Replaces the single-active-event status logic in can_read_event /
-- event_is_writable with per-event membership + a legacy bridge:
-- an event with NO event_members rows keeps workspace visibility, so
-- old data (deferred by the user) stays visible until backfilled.
begin;

create or replace function public.is_event_leader(p_event_id text)
returns boolean
language sql stable security definer
set search_path to 'public'
as $function$
  select public.is_leader() or exists (
    select 1 from public.event_members em
    where em.event_id = p_event_id
      and em.member_id = public.current_member_id()
      and em.event_role = 'leader'
  );
$function$;

create or replace function public.member_in_event(p_event_id text, p_member_id text)
returns boolean
language sql stable security definer
set search_path to 'public'
as $function$
  select p_member_id is not null and (
    not exists (select 1 from public.event_members em where em.event_id = p_event_id)
    or exists (
      select 1 from public.event_members em
      where em.event_id = p_event_id and em.member_id = p_member_id
    )
  );
$function$;

create or replace function public.can_read_event(p_event_id text)
returns boolean
language sql stable security definer
set search_path to 'public'
as $function$
  select exists (
    select 1 from public.events e
    where e.event_id = p_event_id
      and e.workspace_id = public.my_workspace_id()
      and (
        public.is_leader()
        or not exists (select 1 from public.event_members em where em.event_id = e.event_id)
        or exists (
          select 1 from public.event_members em
          where em.event_id = e.event_id
            and em.member_id = public.current_member_id()
        )
      )
  );
$function$;

create or replace function public.event_is_writable(p_event_id text)
returns boolean
language sql stable security definer
set search_path to 'public'
as $function$
  select exists (
    select 1 from public.events e
    where e.event_id = p_event_id
      and e.workspace_id = public.my_workspace_id()
      and e.status <> 'finished'
      and (
        public.is_leader()
        or not exists (select 1 from public.event_members em where em.event_id = e.event_id)
        or exists (
          select 1 from public.event_members em
          where em.event_id = e.event_id
            and em.member_id = public.current_member_id()
        )
      )
  );
$function$;

-- events: read follows membership; update/delete follow event leader.
-- insert stays workspace-leader only (decision D: workspace leader
-- creates, creator becomes the new event's leader in app step 3).
alter policy events_select on public.events
  using (public.can_read_event(event_id));

alter policy events_leader_update on public.events
  using (public.is_event_leader(event_id) and workspace_id = public.my_workspace_id() and status <> 'finished')
  with check (public.is_event_leader(event_id) and workspace_id = public.my_workspace_id());

alter policy events_leader_delete on public.events
  using (public.is_event_leader(event_id) and workspace_id = public.my_workspace_id() and status = 'draft');

-- tasks: leader writes become event-leader writes; the permissive
-- workspace write now requires event read access (participants or
-- legacy events), closing writes into events a member cannot see.
alter policy tasks_leader_insert on public.tasks
  with check (public.is_event_leader(event_id) and public.event_is_writable(event_id));

alter policy tasks_leader_update on public.tasks
  using (public.is_event_leader(event_id) and public.event_is_writable(event_id))
  with check (public.is_event_leader(event_id) and public.event_is_writable(event_id));

alter policy tasks_leader_delete on public.tasks
  using (public.is_event_leader(event_id) and public.event_is_writable(event_id));

alter policy tasks_workspace_write on public.tasks
  using (public.can_read_event(event_id))
  with check (public.can_read_event(event_id));

-- task_assignments: same event-leader shift; assignees and backups
-- must belong to the event (legacy events without rows keep working).
alter policy task_assignments_leader_write on public.task_assignments
  using (public.is_event_leader(public.task_event_id(task_id)) and public.event_is_writable(public.task_event_id(task_id)))
  with check (
    public.is_event_leader(public.task_event_id(task_id))
    and public.event_is_writable(public.task_event_id(task_id))
    and (member_id is null or (public.member_workspace(member_id) = public.my_workspace_id() and public.member_in_event(public.task_event_id(task_id), member_id)))
    and (backup_member_id is null or (public.member_workspace(backup_member_id) = public.my_workspace_id() and public.member_in_event(public.task_event_id(task_id), backup_member_id)))
  );

alter policy task_assignments_workspace_write on public.task_assignments
  using (public.can_read_event(public.task_event_id(task_id)))
  with check (
    public.can_read_event(public.task_event_id(task_id))
    and (member_id is null or (public.member_workspace(member_id) = public.my_workspace_id() and public.member_in_event(public.task_event_id(task_id), member_id)))
    and (backup_member_id is null or (public.member_workspace(backup_member_id) = public.my_workspace_id() and public.member_in_event(public.task_event_id(task_id), backup_member_id)))
  );

-- comments and attachments derive read access from the task's event.
alter policy "Workspace members can view comments" on public.task_comments
  using (
    workspace_id in (select tm.workspace_id from public.team_members tm where tm.user_id = auth.uid())
    and public.can_read_event(public.task_event_id(task_id))
  );

alter policy "Workspace members can insert comments" on public.task_comments
  with check (
    auth.uid() = user_id
    and workspace_id in (select tm.workspace_id from public.team_members tm where tm.user_id = auth.uid())
    and public.can_read_event(public.task_event_id(task_id))
  );

alter policy task_attachments_select on public.task_attachments
  using (public.can_read_event(public.task_event_id(task_id)));

-- event_members: readable with the event; writable by event leaders
-- (workspace leaders included via is_event_leader, which also covers
-- creating the first row for a brand-new event).
drop policy if exists event_members_select on public.event_members;
create policy event_members_select on public.event_members
  for select using (public.can_read_event(event_id));

drop policy if exists event_members_leader_insert on public.event_members;
create policy event_members_leader_insert on public.event_members
  for insert with check (
    public.is_event_leader(event_id)
    and public.member_workspace(member_id) = public.my_workspace_id()
  );

drop policy if exists event_members_leader_update on public.event_members;
create policy event_members_leader_update on public.event_members
  for update
  using (public.is_event_leader(event_id))
  with check (
    public.is_event_leader(event_id)
    and public.member_workspace(member_id) = public.my_workspace_id()
  );

drop policy if exists event_members_leader_delete on public.event_members;
create policy event_members_leader_delete on public.event_members
  for delete using (public.is_event_leader(event_id));

-- package_minimums: any workspace account may read the config;
-- only workspace leaders change it.
drop policy if exists package_minimums_select on public.package_minimums;
create policy package_minimums_select on public.package_minimums
  for select using (public.my_workspace_id() is not null);

drop policy if exists package_minimums_leader_write on public.package_minimums;
create policy package_minimums_leader_write on public.package_minimums
  for all using (public.is_leader()) with check (public.is_leader());

commit;
