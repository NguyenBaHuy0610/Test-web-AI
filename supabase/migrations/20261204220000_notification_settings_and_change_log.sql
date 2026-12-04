-- Notification settings per user + task change log actor/source (applied live 2026-12-04)

-- Part 1: notification_settings + change contexts + log columns + helpers
create table if not exists public.notification_settings (
  member_id text primary key,
  workspace_id text,
  inapp_task_assigned boolean not null default true,
  inapp_deadline_reminder boolean not null default true,
  inapp_deadline_overdue boolean not null default true,
  inapp_task_comment boolean not null default true,
  inapp_task_mention boolean not null default true,
  email_deadline_reminder boolean not null default true,
  reminder_lead_hours integer not null default 24 check (reminder_lead_hours between 1 and 168),
  updated_at timestamptz not null default now()
);

alter table public.notification_settings enable row level security;

drop policy if exists notification_settings_own_select on public.notification_settings;
create policy notification_settings_own_select on public.notification_settings
  for select using (member_id = public.current_member_id());

drop policy if exists notification_settings_own_insert on public.notification_settings;
create policy notification_settings_own_insert on public.notification_settings
  for insert with check (member_id = public.current_member_id());

drop policy if exists notification_settings_own_update on public.notification_settings;
create policy notification_settings_own_update on public.notification_settings
  for update using (member_id = public.current_member_id())
  with check (member_id = public.current_member_id());

-- Is an in-app notification kind enabled for this member? Default true (no row = all on).
create or replace function public.notif_enabled_for_member(p_member_id text, p_kind text)
returns boolean
language sql stable security definer set search_path to 'public'
as $fn$
  select coalesce(
    (select case p_kind
       when 'task_assigned' then s.inapp_task_assigned
       when 'deadline_reminder' then s.inapp_deadline_reminder
       when 'deadline_overdue' then s.inapp_deadline_overdue
       when 'task_comment' then s.inapp_task_comment
       when 'task_mention' then s.inapp_task_mention
       else true
     end
     from public.notification_settings s where s.member_id = p_member_id),
    true);
$fn$;

create or replace function public.notif_email_enabled_for_member(p_member_id text)
returns boolean
language sql stable security definer set search_path to 'public'
as $fn$
  select coalesce(
    (select s.email_deadline_reminder from public.notification_settings s where s.member_id = p_member_id),
    true);
$fn$;

create or replace function public.notif_lead_hours_for_member(p_member_id text)
returns integer
language sql stable security definer set search_path to 'public'
as $fn$
  select coalesce(
    (select s.reminder_lead_hours from public.notification_settings s where s.member_id = p_member_id),
    24);
$fn$;

-- member_id for an auth user (via team_members), null when unknown
create or replace function public.member_id_for_user(p_user_id uuid)
returns text
language sql stable security definer set search_path to 'public'
as $fn$
  select tm.member_id from public.team_members tm where tm.user_id = p_user_id limit 1;
$fn$;

-- Change-source contexts: frontend marks ACE/planner write batches
create table if not exists public.change_contexts (
  id bigint generated always as identity primary key,
  auth_user_id uuid not null,
  source text not null check (source in ('manual','ace','planner')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '2 minutes')
);
alter table public.change_contexts enable row level security;
-- no direct client access; only via the RPC below

create or replace function public.begin_change_context(p_source text)
returns void
language plpgsql security definer set search_path to 'public'
as $fn$
begin
  if auth.uid() is null then
    return;
  end if;
  if p_source not in ('manual','ace','planner') then
    raise exception 'Invalid change source: %', p_source;
  end if;
  insert into public.change_contexts (auth_user_id, source)
  values (auth.uid(), p_source);
  delete from public.change_contexts where expires_at < now() - interval '1 day';
end;
$fn$;
revoke all on function public.begin_change_context(text) from public;
grant execute on function public.begin_change_context(text) to authenticated;

create or replace function public.current_change_source()
returns text
language sql stable security definer set search_path to 'public'
as $fn$
  select case
    when auth.uid() is null then 'system'
    else coalesce(
      (select c.source from public.change_contexts c
       where c.auth_user_id = auth.uid() and c.expires_at > now()
       order by c.id desc limit 1),
      'manual')
  end;
$fn$;

create or replace function public.current_actor_label()
returns text
language sql stable security definer set search_path to 'public'
as $fn$
  select m.member_label
  from public.team_members tm
  join public.members m on m.member_id = tm.member_id
  where tm.user_id = auth.uid()
  limit 1;
$fn$;

-- Log columns: source + actor name snapshot
alter table public.task_change_logs add column if not exists source text;
alter table public.task_change_logs add column if not exists changed_by_name text;

-- Part 2: change-log triggers record actor + source; assignment log covers backup + DELETE
create or replace function public.aecpt_log_task_changes()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_type    text;
  v_summary text;
  v_actor_member text := public.current_member_id();
  v_actor_name   text := public.current_actor_label();
  v_source       text := public.current_change_source();
begin
  if tg_op = 'INSERT' then
    insert into public.task_change_logs
      (task_id, event_id, member_id, change_type, summary, new_data, changed_by, changed_by_name, source)
    values (
      new.task_id, new.event_id, v_actor_member, 'created',
      'Tạo công việc mới: ' || coalesce(new.task_title, new.task_id),
      jsonb_build_object(
        'task_title', new.task_title,
        'status', new.status,
        'progress', new.progress,
        'package_deadline_at', new.package_deadline_at,
        'package_deadline_date', new.package_deadline_date
      ),
      auth.uid(), v_actor_name, v_source
    );
    return new;

  elsif tg_op = 'UPDATE' then
    if (new.status                is distinct from old.status)
       or (new.post_done          is distinct from old.post_done)
       or (new.progress           is distinct from old.progress)
       or (new.package_deadline_at   is distinct from old.package_deadline_at)
       or (new.package_deadline_date is distinct from old.package_deadline_date)
       or (new.is_cancelled       is distinct from old.is_cancelled)
       or (new.task_title         is distinct from old.task_title)
    then
      if (new.status = 'completed' and old.status is distinct from 'completed')
         or (new.post_done = true and old.post_done is distinct from true)
      then
        v_type := 'completed';
        v_summary := 'Hoàn thành công việc: ' || coalesce(new.task_title, new.task_id);
      else
        v_type := 'updated';
        v_summary := 'Cập nhật công việc: ' || coalesce(new.task_title, new.task_id);
      end if;

      insert into public.task_change_logs
        (task_id, event_id, member_id, change_type, summary, old_data, new_data, changed_by, changed_by_name, source)
      values (
        new.task_id, new.event_id, v_actor_member, v_type, v_summary,
        jsonb_build_object(
          'task_title', old.task_title, 'status', old.status,
          'progress', old.progress,
          'post_done', old.post_done, 'is_cancelled', old.is_cancelled,
          'package_deadline_at', old.package_deadline_at,
          'package_deadline_date', old.package_deadline_date
        ),
        jsonb_build_object(
          'task_title', new.task_title, 'status', new.status,
          'progress', new.progress,
          'post_done', new.post_done, 'is_cancelled', new.is_cancelled,
          'package_deadline_at', new.package_deadline_at,
          'package_deadline_date', new.package_deadline_date
        ),
        auth.uid(), v_actor_name, v_source
      );
    end if;
    return new;

  elsif tg_op = 'DELETE' then
    insert into public.task_change_logs
      (task_id, event_id, member_id, change_type, summary, old_data, changed_by, changed_by_name, source)
    values (
      old.task_id, old.event_id, v_actor_member, 'deleted',
      'Xoá công việc: ' || coalesce(old.task_title, old.task_id),
      jsonb_build_object(
        'task_title', old.task_title,
        'status', old.status,
        'progress', old.progress,
        'post_done', old.post_done, 'is_cancelled', old.is_cancelled,
        'package_deadline_at', old.package_deadline_at,
        'package_deadline_date', old.package_deadline_date
      ),
      auth.uid(), v_actor_name, v_source
    );
    return old;
  end if;

  return null;
end $function$;

create or replace function public.aecpt_log_assignment_changes()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_event_id   text;
  v_task_title text;
  v_type       text;
  v_summary    text;
  v_actor_member text := public.current_member_id();
  v_actor_name   text := public.current_actor_label();
  v_source       text := public.current_change_source();
  v_old_label text;
  v_new_label text;
  v_old_backup_label text;
  v_new_backup_label text;
begin
  select t.event_id, t.task_title
    into v_event_id, v_task_title
  from public.tasks t
  where t.task_id = coalesce(new.task_id, old.task_id)
  limit 1;

  if tg_op = 'INSERT' then
    if new.assignment_state = 'assigned' and new.member_id is not null then
      select member_label into v_new_label from public.members where member_id = new.member_id;
      select member_label into v_new_backup_label from public.members where member_id = new.backup_member_id;
      v_summary := 'Phân công ' || coalesce(v_new_label, new.member_id)
        || ' (' || coalesce(new.role, '') || ') cho ' || coalesce(v_task_title, new.task_id)
        || case when new.backup_member_id is not null
                then ', dự phòng: ' || coalesce(v_new_backup_label, new.backup_member_id)
                else '' end;
      insert into public.task_change_logs
        (task_id, event_id, member_id, change_type, summary, new_data, changed_by, changed_by_name, source)
      values (
        new.task_id, v_event_id, v_actor_member, 'assignment_changed', v_summary,
        jsonb_build_object(
          'member_id', new.member_id, 'member_label', v_new_label,
          'backup_member_id', new.backup_member_id, 'backup_label', v_new_backup_label,
          'role', new.role, 'assignment_state', new.assignment_state, 'is_done', new.is_done
        ),
        auth.uid(), v_actor_name, v_source
      );
    end if;
    return new;

  elsif tg_op = 'UPDATE' then
    if old.member_id is null and new.member_id is null
       and old.backup_member_id is null and new.backup_member_id is null then
      return new;
    end if;

    if (new.assignment_state is distinct from old.assignment_state)
       or (new.is_done       is distinct from old.is_done)
       or (new.member_id     is distinct from old.member_id)
       or (new.backup_member_id is distinct from old.backup_member_id)
       or (new.role          is distinct from old.role)
    then
      select member_label into v_old_label from public.members where member_id = old.member_id;
      select member_label into v_new_label from public.members where member_id = new.member_id;
      select member_label into v_old_backup_label from public.members where member_id = old.backup_member_id;
      select member_label into v_new_backup_label from public.members where member_id = new.backup_member_id;

      if new.is_done = true and old.is_done is distinct from true then
        v_type := 'completed';
        v_summary := 'Hoàn thành phần việc: ' || coalesce(v_task_title, new.task_id);
      elsif new.member_id is distinct from old.member_id then
        v_type := 'assignment_changed';
        v_summary := 'Đổi người phụ trách ' || coalesce(v_task_title, new.task_id) || ': '
          || coalesce(v_old_label, old.member_id, 'chưa gán') || ' → ' || coalesce(v_new_label, new.member_id, 'chưa gán');
      elsif new.backup_member_id is distinct from old.backup_member_id then
        v_type := 'backup_changed';
        v_summary := 'Đổi người dự phòng ' || coalesce(v_task_title, new.task_id) || ': '
          || coalesce(v_old_backup_label, old.backup_member_id, 'chưa có') || ' → ' || coalesce(v_new_backup_label, new.backup_member_id, 'chưa có');
      else
        v_type := 'assignment_changed';
        v_summary := 'Cập nhật phân công/trạng thái: ' || coalesce(v_task_title, new.task_id);
      end if;

      insert into public.task_change_logs
        (task_id, event_id, member_id, change_type, summary, old_data, new_data, changed_by, changed_by_name, source)
      values (
        new.task_id, v_event_id, v_actor_member, v_type, v_summary,
        jsonb_build_object(
          'member_id', old.member_id, 'member_label', v_old_label,
          'backup_member_id', old.backup_member_id, 'backup_label', v_old_backup_label,
          'role', old.role, 'assignment_state', old.assignment_state, 'is_done', old.is_done
        ),
        jsonb_build_object(
          'member_id', new.member_id, 'member_label', v_new_label,
          'backup_member_id', new.backup_member_id, 'backup_label', v_new_backup_label,
          'role', new.role, 'assignment_state', new.assignment_state, 'is_done', new.is_done
        ),
        auth.uid(), v_actor_name, v_source
      );
    end if;
    return new;

  elsif tg_op = 'DELETE' then
    if old.member_id is not null then
      select member_label into v_old_label from public.members where member_id = old.member_id;
      insert into public.task_change_logs
        (task_id, event_id, member_id, change_type, summary, old_data, changed_by, changed_by_name, source)
      values (
        old.task_id, v_event_id, v_actor_member, 'assignment_changed',
        'Gỡ phân công ' || coalesce(v_old_label, old.member_id) || ' khỏi ' || coalesce(v_task_title, old.task_id),
        jsonb_build_object(
          'member_id', old.member_id, 'member_label', v_old_label,
          'backup_member_id', old.backup_member_id,
          'role', old.role, 'assignment_state', old.assignment_state, 'is_done', old.is_done
        ),
        auth.uid(), v_actor_name, v_source
      );
    end if;
    return old;
  end if;

  return new;
end $function$;

drop trigger if exists trg_task_assignments_change_log on public.task_assignments;
create trigger trg_task_assignments_change_log
  after insert or update or delete on public.task_assignments
  for each row execute function public.aecpt_log_assignment_changes();

-- Part 3a: daily-summary email toggle column
alter table public.notification_settings
  add column if not exists email_daily_summary boolean not null default true;

create or replace function public.notif_daily_summary_enabled_for_member(p_member_id text)
returns boolean
language sql stable security definer set search_path to 'public'
as $fn$
  select coalesce(
    (select s.email_daily_summary from public.notification_settings s where s.member_id = p_member_id),
    true);
$fn$;

-- Part 3b: assignment notifications respect settings; backup member gets notified
create or replace function public.aecpt_notify_task_assigned()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_user     uuid;
  v_backup_user uuid;
  v_event    text;
  v_title    text;
  v_deadline timestamptz;
  v_status   text;
  v_cancel   boolean;
  v_ev_state text;
  v_is_new_assignment boolean;
  v_is_new_backup boolean;
begin
  v_is_new_assignment := new.assignment_state = 'assigned' and new.member_id is not null
     and (tg_op = 'INSERT'
          or old.member_id        is distinct from new.member_id
          or old.assignment_state is distinct from new.assignment_state);
  v_is_new_backup := new.assignment_state = 'assigned' and new.backup_member_id is not null
     and (tg_op = 'INSERT'
          or old.backup_member_id is distinct from new.backup_member_id
          or old.assignment_state is distinct from new.assignment_state);

  if not (v_is_new_assignment or v_is_new_backup) then
    return new;
  end if;

  select t.event_id, t.task_title, t.package_deadline_at, t.status, t.is_cancelled, e.status
    into v_event, v_title, v_deadline, v_status, v_cancel, v_ev_state
  from public.tasks t
  join public.events e on e.event_id = t.event_id
  where t.task_id = new.task_id;

  -- Sự kiện chưa bật: chưa báo (sẽ báo khi sự kiện được bật)
  if v_ev_state is distinct from 'active' then
    return new;
  end if;
  if v_status in ('completed','cancelled') or coalesce(v_cancel, false) then
    return new;
  end if;

  if v_is_new_assignment and public.notif_enabled_for_member(new.member_id, 'task_assigned') then
    select tm.user_id into v_user
    from public.team_members tm where tm.member_id = new.member_id;
    if v_user is not null then
      insert into public.notifications
        (user_id, event_id, task_id, title, message, type, priority, metadata)
      values (
        v_user, v_event, new.task_id,
        'Bạn được giao việc mới',
        'Bạn được giao vai trò ' || coalesce(new.role, '') || ' cho công việc "'
          || coalesce(v_title, new.task_id) || '"'
          || case when v_deadline is not null
                  then ', hạn nộp ' || to_char(v_deadline at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY')
                  else '' end || '.',
        'task_assigned', 'normal',
        jsonb_build_object('role', new.role, 'deadline_at', v_deadline)
      );
    end if;
  end if;

  if v_is_new_backup and public.notif_enabled_for_member(new.backup_member_id, 'task_assigned') then
    select tm.user_id into v_backup_user
    from public.team_members tm where tm.member_id = new.backup_member_id;
    if v_backup_user is not null then
      insert into public.notifications
        (user_id, event_id, task_id, title, message, type, priority, metadata)
      values (
        v_backup_user, v_event, new.task_id,
        'Bạn là người dự phòng',
        'Bạn là người dự phòng (' || coalesce(new.role, '') || ') cho công việc "'
          || coalesce(v_title, new.task_id) || '"'
          || case when v_deadline is not null
                  then ', hạn nộp ' || to_char(v_deadline at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY')
                  else '' end || '.',
        'task_assigned', 'normal',
        jsonb_build_object('role', new.role, 'deadline_at', v_deadline, 'is_backup', true)
      );
    end if;
  end if;

  return new;
end $function$;

-- Part 3c: notify trigger must also fire on backup-only updates
drop trigger if exists trg_task_assignments_notify on public.task_assignments;
create trigger trg_task_assignments_notify
  after insert or update of member_id, assignment_state, backup_member_id on public.task_assignments
  for each row execute function public.aecpt_notify_task_assigned();

CREATE OR REPLACE FUNCTION public.aecpt_create_comment(p_task_id text, p_parent_id uuid, p_content text, p_mentions jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
    v_user_id UUID := auth.uid();
    v_workspace_id TEXT;
    v_task_title TEXT;
    v_event_id TEXT;
    v_author_name TEXT;
    v_author_role TEXT;
    v_author_avatar TEXT;
    v_new_comment_id UUID;
    v_comment_row RECORD;
    v_recipient_user_ids UUID[] := ARRAY[]::UUID[];
    v_mention_user_ids UUID[] := ARRAY[]::UUID[];
    v_recipient_id UUID;
    v_parent_author_id UUID;
    v_primary_member_id TEXT;
    v_primary_user_id UUID;
    v_leader_rec RECORD;
    v_mention_item JSONB;
    v_emails_to_send JSONB := '[]'::jsonb;
    v_notif_title TEXT;
    v_notif_message TEXT;
    v_notif_type TEXT;
    v_email_user RECORD;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Yêu cầu đăng nhập trước khi bình luận.';
    END IF;

    IF trim(COALESCE(p_content, '')) = '' THEN
        RAISE EXCEPTION 'Nội dung bình luận không được để trống.';
    END IF;

    -- 1. Lấy thông tin task và workspace
    SELECT 
        t.workspace_id, 
        COALESCE(t.submission_label, t.task_title, 'Công việc'),
        t.event_id
    INTO v_workspace_id, v_task_title, v_event_id
    FROM public.tasks t
    WHERE t.task_id = p_task_id;

    IF v_workspace_id IS NULL THEN
        RAISE EXCEPTION 'Không tìm thấy công việc với mã %', p_task_id;
    END IF;

    -- 2. Lấy thông tin tác giả
    SELECT 
        COALESCE(m.member_label, u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', u.email, 'Thành viên'),
        COALESCE(tm.account_role, 'member'),
        u.raw_user_meta_data->>'avatar_url'
    INTO v_author_name, v_author_role, v_author_avatar
    FROM auth.users u
    LEFT JOIN public.team_members tm ON tm.user_id = u.id AND tm.workspace_id = v_workspace_id
    LEFT JOIN public.members m ON m.member_id = tm.member_id AND m.workspace_id = v_workspace_id
    WHERE u.id = v_user_id;

    -- 3. Chèn bản ghi bình luận
    INSERT INTO public.task_comments (
        task_id,
        workspace_id,
        parent_id,
        user_id,
        author_name,
        author_avatar,
        author_role,
        content,
        mentions,
        is_deleted,
        created_at,
        updated_at
    ) VALUES (
        p_task_id,
        v_workspace_id,
        p_parent_id,
        v_user_id,
        v_author_name,
        v_author_avatar,
        v_author_role,
        p_content,
        COALESCE(p_mentions, '[]'::jsonb),
        false,
        now(),
        now()
    )
    RETURNING comment_id INTO v_new_comment_id;

    -- 4. Xác định người nhận thông báo
    -- 4.1 Xử lý @mention (nếu có)
    IF p_mentions IS NOT NULL AND jsonb_array_length(p_mentions) > 0 THEN
        FOR v_mention_item IN SELECT * FROM jsonb_array_elements(p_mentions)
        LOOP
            -- Mention cá nhân: { "type": "user", "id": "uuid" }
            IF v_mention_item->>'type' = 'user' AND (v_mention_item->>'id') IS NOT NULL THEN
                v_mention_user_ids := array_append(v_mention_user_ids, (v_mention_item->>'id')::UUID);
            
            -- Mention theo role: { "type": "role", "role": "content/design/..." }
            ELSIF v_mention_item->>'type' = 'role' AND (v_mention_item->>'role') IS NOT NULL THEN
                IF lower(trim(v_mention_item->>'role')) = 'leader' THEN
                    FOR v_leader_rec IN
                        SELECT tm.user_id
                        FROM public.team_members tm
                        WHERE tm.workspace_id = v_workspace_id AND tm.account_role = 'leader'
                    LOOP
                        v_mention_user_ids := array_append(v_mention_user_ids, v_leader_rec.user_id);
                    END LOOP;
                ELSE
                    FOR v_leader_rec IN
                        SELECT DISTINCT tm.user_id
                        FROM public.team_members tm
                        LEFT JOIN public.task_assignments ta ON ta.member_id = tm.member_id AND ta.task_id = p_task_id
                        LEFT JOIN public.member_roles mr ON mr.member_id = tm.member_id
                        WHERE tm.workspace_id = v_workspace_id
                          AND (
                            lower(trim(COALESCE(ta.role, ''))) = lower(trim(v_mention_item->>'role'))
                            OR lower(trim(COALESCE(mr.role, ''))) ILIKE '%' || lower(trim(v_mention_item->>'role')) || '%'
                            OR (lower(trim(v_mention_item->>'role')) = 'editor' AND lower(trim(COALESCE(mr.role, ''))) ILIKE '%edit%')

                          )
                    LOOP
                        v_mention_user_ids := array_append(v_mention_user_ids, v_leader_rec.user_id);
                    END LOOP;
                END IF;

            -- Mention @all: { "type": "all" }
            ELSIF v_mention_item->>'type' = 'all' THEN
                FOR v_leader_rec IN
                    SELECT tm.user_id
                    FROM public.team_members tm
                    WHERE tm.workspace_id = v_workspace_id
                LOOP
                    v_mention_user_ids := array_append(v_mention_user_ids, v_leader_rec.user_id);
                END LOOP;
            END IF;
        END LOOP;
    END IF;

    -- 4.2 Xử lý người nhận mặc định khi không @mention hoặc bổ sung
    IF p_parent_id IS NOT NULL THEN
        -- Trường hợp Trả lời (Reply): Báo cho chủ của bình luận được trả lời
        SELECT user_id INTO v_parent_author_id
        FROM public.task_comments
        WHERE comment_id = p_parent_id;

        IF v_parent_author_id IS NOT NULL THEN
            v_recipient_user_ids := array_append(v_recipient_user_ids, v_parent_author_id);
        END IF;
    ELSE
        -- Trường hợp Bình luận gốc (Cấp 1): Báo người phụ trách chính (primary) và toàn bộ Trưởng ban (Leader)
        SELECT tm.user_id INTO v_primary_user_id
        FROM public.task_assignments ta
        JOIN public.team_members tm ON tm.member_id = ta.member_id AND tm.workspace_id = v_workspace_id
        WHERE ta.task_id = p_task_id
        LIMIT 1;

        IF v_primary_user_id IS NOT NULL THEN
            v_recipient_user_ids := array_append(v_recipient_user_ids, v_primary_user_id);
        END IF;

        FOR v_leader_rec IN
            SELECT tm.user_id
            FROM public.team_members tm
            WHERE tm.workspace_id = v_workspace_id AND tm.account_role = 'leader'
        LOOP
            v_recipient_user_ids := array_append(v_recipient_user_ids, v_leader_rec.user_id);
        END LOOP;
    END IF;

    -- 5. Loại bỏ người gửi (Rule 4A) và lọc trùng danh sách (Rule 3A)
    SELECT array_agg(DISTINCT uid) INTO v_recipient_user_ids
    FROM unnest(v_recipient_user_ids || v_mention_user_ids) AS uid
    WHERE uid <> v_user_id;

    -- 6. Tạo thông báo in-app cho từng người nhận
    IF v_recipient_user_ids IS NOT NULL AND array_length(v_recipient_user_ids, 1) > 0 THEN
        FOREACH v_recipient_id IN ARRAY v_recipient_user_ids
        LOOP
            IF v_recipient_id = ANY(v_mention_user_ids) THEN
                v_notif_type := 'task_mention';
                v_notif_title := v_author_name || ' đã nhắc đến bạn trong một bình luận';
                v_notif_message := 'Tại công việc "' || v_task_title || '": "' || left(p_content, 120) || (CASE WHEN length(p_content) > 120 THEN '...' ELSE '' END) || '"';
            ELSIF p_parent_id IS NOT NULL THEN
                v_notif_type := 'task_comment';
                v_notif_title := v_author_name || ' đã trả lời bình luận của bạn';
                v_notif_message := 'Tại công việc "' || v_task_title || '": "' || left(p_content, 120) || (CASE WHEN length(p_content) > 120 THEN '...' ELSE '' END) || '"';
            ELSE
                v_notif_type := 'task_comment';
                v_notif_title := v_author_name || ' đã bình luận về công việc';
                v_notif_message := 'Tại công việc "' || v_task_title || '": "' || left(p_content, 120) || (CASE WHEN length(p_content) > 120 THEN '...' ELSE '' END) || '"';
            END IF;

            -- Tôn trọng cài đặt thông báo của người nhận
            IF NOT public.notif_enabled_for_member(
                (SELECT tm.member_id FROM public.team_members tm
                 WHERE tm.user_id = v_recipient_id AND tm.workspace_id = v_workspace_id
                 LIMIT 1),
                v_notif_type
            ) THEN
                CONTINUE;
            END IF;

            INSERT INTO public.notifications (
                user_id,
                event_id,
                task_id,
                title,
                message,
                type,
                priority,
                is_read,
                metadata
            ) VALUES (
                v_recipient_id,
                v_event_id,
                p_task_id,
                v_notif_title,
                v_notif_message,
                v_notif_type,
                'normal',
                false,
                jsonb_build_object(
                    'comment_id', v_new_comment_id,
                    'parent_id', p_parent_id,
                    'author_name', v_author_name
                )
            );
        END LOOP;
    END IF;

    -- 7. Gom danh sách email cần gửi qua Brevo (Chỉ gửi cho những người được @mention theo Rule 2A)
    IF v_mention_user_ids IS NOT NULL AND array_length(v_mention_user_ids, 1) > 0 THEN
        FOR v_email_user IN
            SELECT DISTINCT 
                u.id AS user_id, 
                COALESCE(m.email, u.email) AS email,
                COALESCE(m.member_label, u.raw_user_meta_data->>'full_name', 'Bạn') AS name
            FROM auth.users u
            LEFT JOIN public.team_members tm ON tm.user_id = u.id AND tm.workspace_id = v_workspace_id
            LEFT JOIN public.members m ON m.member_id = tm.member_id AND m.workspace_id = v_workspace_id
            WHERE u.id = ANY(v_mention_user_ids)
              AND u.id <> v_user_id
              AND COALESCE(m.email, u.email) IS NOT NULL
        LOOP
            v_emails_to_send := v_emails_to_send || jsonb_build_object(
                'user_id', v_email_user.user_id,
                'email', v_email_user.email,
                'name', v_email_user.name,
                'task_title', v_task_title,
                'author_name', v_author_name,
                'content', p_content,
                'task_id', p_task_id
            );
        END LOOP;
    END IF;

    -- 8. Lấy toàn bộ thông tin bản ghi vừa tạo để trả về client
    SELECT * INTO v_comment_row FROM public.task_comments WHERE comment_id = v_new_comment_id;

    RETURN jsonb_build_object(
        'ok', true,
        'comment', to_jsonb(v_comment_row),
        'emails_to_send', v_emails_to_send
    );
END;
$function$

-- Part 4a: deadline scan honours per-member lead hours + in-app toggles
create or replace function public.aecpt_scan_deadlines()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_reminders integer := 0;
  v_overdue   integer := 0;
begin
  -- Nhắc: chưa quá hạn, trong cửa sổ nhắc riêng của từng người nhận (mặc định 24 giờ)
  with due as (
    select t.task_id, t.event_id, t.workspace_id, t.task_title, t.package_deadline_at as deadline_at
    from public.tasks t
    join public.events e on e.event_id = t.event_id and e.status = 'active'
    where t.package_deadline_at is not null
      and t.package_deadline_at >  now()
      and t.package_deadline_at <= now() + interval '168 hours'
      and t.status not in ('completed','cancelled')
      and coalesce(t.is_cancelled, false) = false
  ), recipients as (
    select d.*, tm.user_id, tm.member_id
    from due d
    join public.task_assignments a
      on a.task_id = d.task_id
     and a.assignment_state = 'assigned'
     and coalesce(a.is_done, false) = false
    join public.team_members tm on tm.member_id = a.member_id
    union
    select d.*, tm.user_id, tm.member_id
    from due d
    join public.team_members tm
      on tm.workspace_id = d.workspace_id and tm.account_role = 'leader'
  ), ins as (
    insert into public.notifications
      (user_id, event_id, task_id, title, message, type, priority, metadata, dedupe_key)
    select r.user_id, r.event_id, r.task_id,
           'Sắp đến hạn: ' || coalesce(r.task_title, r.task_id),
           'Công việc "' || coalesce(r.task_title, r.task_id) || '" đến hạn lúc '
             || to_char(r.deadline_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY')
             || ' (sắp đến hạn).',
           'deadline_reminder', 'high',
           jsonb_build_object('deadline_at', r.deadline_at),
           'deadline_reminder:' || extract(epoch from r.deadline_at)::bigint
    from recipients r
    where public.notif_enabled_for_member(r.member_id, 'deadline_reminder')
      and r.deadline_at <= now() + make_interval(hours => public.notif_lead_hours_for_member(r.member_id))
    on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing
    returning 1
  )
  select count(*) into v_reminders from ins;

  -- Quá hạn
  with late as (
    select t.task_id, t.event_id, t.workspace_id, t.task_title, t.package_deadline_at as deadline_at
    from public.tasks t
    join public.events e on e.event_id = t.event_id and e.status = 'active'
    where t.package_deadline_at is not null
      and t.package_deadline_at <= now()
      and t.status not in ('completed','cancelled')
      and coalesce(t.is_cancelled, false) = false
  ), recipients as (
    select l.*, tm.user_id, tm.member_id
    from late l
    join public.task_assignments a
      on a.task_id = l.task_id
     and a.assignment_state = 'assigned'
     and coalesce(a.is_done, false) = false
    join public.team_members tm on tm.member_id = a.member_id
    union
    select l.*, tm.user_id, tm.member_id
    from late l
    join public.team_members tm
      on tm.workspace_id = l.workspace_id and tm.account_role = 'leader'
  ), ins as (
    insert into public.notifications
      (user_id, event_id, task_id, title, message, type, priority, metadata, dedupe_key)
    select r.user_id, r.event_id, r.task_id,
           'Đã quá hạn: ' || coalesce(r.task_title, r.task_id),
           'Công việc "' || coalesce(r.task_title, r.task_id) || '" đã quá hạn từ '
             || to_char(r.deadline_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY') || '.',
           'deadline_overdue', 'urgent',
           jsonb_build_object('deadline_at', r.deadline_at),
           'deadline_overdue:' || extract(epoch from r.deadline_at)::bigint
    from recipients r
    where public.notif_enabled_for_member(r.member_id, 'deadline_overdue')
    on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing
    returning 1
  )
  select count(*) into v_overdue from ins;

  return v_reminders + v_overdue;
end $function$;

CREATE OR REPLACE FUNCTION public.aecpt_get_pending_email_queue(p_force_all boolean DEFAULT false, p_target_workspace_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
    v_now_vn TIMESTAMPTZ := now() AT TIME ZONE 'Asia/Ho_Chi_Minh';
    v_now_vn_time TIME := (v_now_vn)::TIME;
    v_today_vn_str TEXT := to_char(v_now_vn, 'YYYY-MM-DD');

    v_member_reminders JSONB := '[]'::jsonb;
    v_unassigned_reminders JSONB := '[]'::jsonb;
    v_leader_summaries JSONB := '[]'::jsonb;

    v_rec RECORD;
    v_leader_rec RECORD;
    v_tasks_in_48h JSONB;
    v_dedupe_key TEXT;
    v_notif_key TEXT;
BEGIN
    -- --------------------------------------------------------------------------
    -- 1. QUÉT TASK CÒN <= 24H CỦA SỰ KIỆN ACTIVE CÓ NGƯỜI PHỤ TRÁCH (Primary)
    -- --------------------------------------------------------------------------
    FOR v_rec IN
        SELECT DISTINCT ON (t.task_id, m.email)
            t.task_id,
            t.task_no,
            t.task_title,
            t.submission_label,
            t.task_type,
            t.status AS task_status,
            t.package_deadline_at,
            t.workspace_id,
            e.event_id,
            e.event_label,
            m.member_id,
            m.member_label,
            m.email AS member_email,
            tm.user_id AS member_user_id
        FROM public.tasks t
        JOIN public.events e ON e.event_id = t.event_id AND e.workspace_id = t.workspace_id
        JOIN public.task_assignments ta ON ta.task_id = t.task_id
        JOIN public.members m ON m.member_id = ta.member_id AND m.workspace_id = t.workspace_id
        LEFT JOIN public.team_members tm ON tm.member_id = m.member_id AND tm.workspace_id = t.workspace_id
        WHERE e.status = 'active'
          AND (e.is_completed IS FALSE OR e.is_completed IS NULL)
          AND (t.is_cancelled IS FALSE OR t.is_cancelled IS NULL)
          AND t.status <> 'done'
          AND m.is_active = true
          AND m.email IS NOT NULL AND trim(m.email) <> ''
          AND t.package_deadline_at IS NOT NULL
          AND t.package_deadline_at > now()
          AND (t.package_deadline_at <= now() + interval '168 hours 15 minutes' OR p_force_all = true)
          AND (p_target_workspace_id IS NULL OR t.workspace_id = p_target_workspace_id)
        ORDER BY t.task_id, m.email, t.package_deadline_at ASC
    LOOP
        v_dedupe_key := 'member_24h:' || v_rec.task_id || ':' || lower(trim(v_rec.member_email));

        -- Cửa sổ nhắc riêng của từng thành viên (mặc định 24h); force_all bỏ qua cửa sổ
        IF NOT p_force_all
           AND v_rec.package_deadline_at > now() + make_interval(hours => public.notif_lead_hours_for_member(v_rec.member_id)) + interval '15 minutes'
        THEN
            CONTINUE;
        END IF;

        -- Kiểm tra nếu chưa gửi mail cho task này (và thành viên chưa tắt email nhắc việc)
        IF public.notif_email_enabled_for_member(v_rec.member_id)
           AND (p_force_all OR NOT EXISTS (
            SELECT 1 FROM public.email_logs el 
            WHERE el.dedupe_key = v_dedupe_key AND el.status IN ('sent', 'simulated')
        )) THEN
            v_member_reminders := v_member_reminders || jsonb_build_object(
                'task_id', v_rec.task_id,
                'task_no', v_rec.task_no,
                'task_title', COALESCE(v_rec.submission_label, v_rec.task_title),
                'task_type', COALESCE(v_rec.task_type, 'Chung'),
                'task_status', v_rec.task_status,
                'package_deadline_at', v_rec.package_deadline_at,
                'deadline_formatted', to_char(v_rec.package_deadline_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY'),
                'workspace_id', v_rec.workspace_id,
                'event_id', v_rec.event_id,
                'event_label', v_rec.event_label,
                'member_id', v_rec.member_id,
                'member_name', v_rec.member_label,
                'recipient_email', lower(trim(v_rec.member_email)),
                'recipient_user_id', v_rec.member_user_id,
                'dedupe_key', v_dedupe_key,
                'mail_type', 'member_24h_reminder',
                'subject', '[AECPT Nhắc việc] Sắp đến hạn nộp bản nháp: ' || COALESCE(v_rec.submission_label, v_rec.task_title)
            );
        END IF;

            -- Tự động tạo in-app notification cho thành viên (type='deadline_reminder', priority='high')
            IF v_rec.member_user_id IS NOT NULL
               AND public.notif_enabled_for_member(v_rec.member_id, 'deadline_reminder') THEN
                v_notif_key := 'notif_member_24h:' || v_rec.task_id || ':' || v_rec.member_user_id;
                IF NOT EXISTS (
                    SELECT 1 FROM public.notifications n 
                    WHERE n.user_id = v_rec.member_user_id AND n.dedupe_key = v_notif_key
                ) THEN
                    INSERT INTO public.notifications (
                        user_id,
                        member_id,
                        event_id,
                        task_id,
                        title,
                        message,
                        type,
                        priority,
                        is_read,
                        dedupe_key,
                        metadata
                    ) VALUES (
                        v_rec.member_user_id,
                        v_rec.member_id,
                        v_rec.event_id,
                        v_rec.task_id,
                        'Sắp đến hạn nộp nháp: ' || COALESCE(v_rec.submission_label, v_rec.task_title),
                        'Công việc "' || COALESCE(v_rec.submission_label, v_rec.task_title) || '" của sự kiện "' || v_rec.event_label || '" có hạn nộp nháp lúc ' || to_char(v_rec.package_deadline_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY') || '. Vui lòng hoàn tất đúng tiến độ.',
                        'deadline_reminder',
                        'high',
                        false,
                        v_notif_key,
                        jsonb_build_object('deadline_at', v_rec.package_deadline_at, 'task_id', v_rec.task_id)
                    );
                END IF;
            END IF;
    END LOOP;

    -- --------------------------------------------------------------------------
    -- 2. QUÉT TASK CÒN <= 24H CHƯA CÓ NGƯỜI PHỤ TRÁCH -> CẢNH BÁO CHO TẤT CẢ LEADER
    -- --------------------------------------------------------------------------
    FOR v_rec IN
        SELECT
            t.task_id,
            t.task_no,
            t.task_title,
            t.submission_label,
            t.task_type,
            t.status AS task_status,
            t.package_deadline_at,
            t.workspace_id,
            e.event_id,
            e.event_label
        FROM public.tasks t
        JOIN public.events e ON e.event_id = t.event_id AND e.workspace_id = t.workspace_id
        WHERE e.status = 'active'
          AND (e.is_completed IS FALSE OR e.is_completed IS NULL)
          AND (t.is_cancelled IS FALSE OR t.is_cancelled IS NULL)
          AND t.status <> 'done'
          AND t.package_deadline_at IS NOT NULL
          AND t.package_deadline_at > now()
          AND (t.package_deadline_at <= now() + interval '168 hours 15 minutes' OR p_force_all = true)
          AND (p_target_workspace_id IS NULL OR t.workspace_id = p_target_workspace_id)
          AND NOT EXISTS (
              SELECT 1 FROM public.task_assignments ta2 
              WHERE ta2.task_id = t.task_id AND ta2.member_id IS NOT NULL
          )
        ORDER BY t.package_deadline_at ASC
    LOOP
        -- Gửi cho tất cả Leader của Workspace đó
        FOR v_leader_rec IN
            SELECT 
                tm.user_id AS leader_user_id,
                tm.member_id AS leader_member_id,
                tm.workspace_id,
                COALESCE(m.member_label, u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', 'Trưởng ban') AS leader_name,
                COALESCE(m.email, u.email) AS leader_email
            FROM public.team_members tm
            JOIN auth.users u ON u.id = tm.user_id
            LEFT JOIN public.members m ON m.member_id = tm.member_id AND m.workspace_id = tm.workspace_id
            WHERE tm.workspace_id = v_rec.workspace_id
              AND tm.account_role = 'leader'
        LOOP
            IF v_leader_rec.leader_email IS NOT NULL AND trim(v_leader_rec.leader_email) <> '' THEN
                -- Cửa sổ nhắc riêng của Leader
                IF NOT p_force_all
                   AND v_rec.package_deadline_at > now() + make_interval(hours => public.notif_lead_hours_for_member(v_leader_rec.leader_member_id)) + interval '15 minutes'
                THEN
                    CONTINUE;
                END IF;
                v_dedupe_key := 'unassigned_urgent:' || v_rec.task_id || ':' || v_leader_rec.leader_user_id;

                IF public.notif_email_enabled_for_member(v_leader_rec.leader_member_id)
                   AND (p_force_all OR NOT EXISTS (
                    SELECT 1 FROM public.email_logs el 
                    WHERE el.dedupe_key = v_dedupe_key AND el.status IN ('sent', 'simulated')
                )) THEN
                    v_unassigned_reminders := v_unassigned_reminders || jsonb_build_object(
                        'task_id', v_rec.task_id,
                        'task_no', v_rec.task_no,
                        'task_title', COALESCE(v_rec.submission_label, v_rec.task_title),
                        'task_type', COALESCE(v_rec.task_type, 'Chưa xác định'),
                        'package_deadline_at', v_rec.package_deadline_at,
                        'deadline_formatted', to_char(v_rec.package_deadline_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY'),
                        'workspace_id', v_rec.workspace_id,
                        'event_id', v_rec.event_id,
                        'event_label', v_rec.event_label,
                        'leader_name', v_leader_rec.leader_name,
                        'recipient_email', lower(trim(v_leader_rec.leader_email)),
                        'recipient_user_id', v_leader_rec.leader_user_id,
                        'dedupe_key', v_dedupe_key,
                        'mail_type', 'leader_unassigned_urgent',
                        'subject', '[AECPT Khẩn cấp] Task chưa có người phụ trách sắp đến hạn: ' || COALESCE(v_rec.submission_label, v_rec.task_title)
                    );
                END IF;

                    -- In-app notification khẩn cho Leader (type='deadline_reminder', priority='urgent')
                    v_notif_key := 'notif_unassigned_urgent:' || v_rec.task_id || ':' || v_leader_rec.leader_user_id;
                    IF public.notif_enabled_for_member(v_leader_rec.leader_member_id, 'deadline_reminder')
                       AND NOT EXISTS (
                        SELECT 1 FROM public.notifications n 
                        WHERE n.user_id = v_leader_rec.leader_user_id AND n.dedupe_key = v_notif_key
                    ) THEN
                        INSERT INTO public.notifications (
                            user_id,
                            event_id,
                            task_id,
                            title,
                            message,
                            type,
                            priority,
                            is_read,
                            dedupe_key,
                            metadata
                        ) VALUES (
                            v_leader_rec.leader_user_id,
                            v_rec.event_id,
                            v_rec.task_id,
                            'Cảnh báo: Task chưa phân công sắp đến hạn (' || COALESCE(v_rec.submission_label, v_rec.task_title) || ')',
                            'Công việc "' || COALESCE(v_rec.submission_label, v_rec.task_title) || '" của sự kiện "' || v_rec.event_label || '" có hạn nộp nháp lúc ' || to_char(v_rec.package_deadline_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY') || ' nhưng hiện tại chưa có người phụ trách!',
                            'deadline_reminder',
                            'urgent',
                            false,
                            v_notif_key,
                            jsonb_build_object('deadline_at', v_rec.package_deadline_at, 'task_id', v_rec.task_id)
                        );
                    END IF;
            END IF;
        END LOOP;
    END LOOP;

    -- --------------------------------------------------------------------------
    -- 3. QUÉT MAIL TỔNG HỢP HẰNG NGÀY CHO TỪNG LEADER (Khung giờ riêng + 0-48h)
    -- --------------------------------------------------------------------------
    FOR v_leader_rec IN
        SELECT 
            tm.user_id AS leader_user_id,
            tm.member_id AS leader_member_id,
            tm.workspace_id,
            tm.daily_summary_time,
            COALESCE(m.member_label, u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', 'Trưởng ban') AS leader_name,
            COALESCE(m.email, u.email) AS leader_email,
            w.workspace_name
        FROM public.team_members tm
        JOIN auth.users u ON u.id = tm.user_id
        JOIN public.workspaces w ON w.workspace_id = tm.workspace_id
        LEFT JOIN public.members m ON m.member_id = tm.member_id AND m.workspace_id = tm.workspace_id
        WHERE tm.account_role = 'leader'
          AND (p_target_workspace_id IS NULL OR tm.workspace_id = p_target_workspace_id)
    LOOP
        IF v_leader_rec.leader_email IS NOT NULL AND trim(v_leader_rec.leader_email) <> '' THEN
            -- Kiểm tra xem giờ hiện tại có khớp khung giờ nhận mail của Leader không (cho phép lệch ±15 phút theo chu kỳ cron)
            IF p_force_all OR (
                abs(EXTRACT(EPOCH FROM (v_leader_rec.daily_summary_time - v_now_vn_time))) <= 900
                OR (
                    EXTRACT(HOUR FROM v_leader_rec.daily_summary_time) = EXTRACT(HOUR FROM v_now_vn_time)
                    AND abs(EXTRACT(MINUTE FROM v_leader_rec.daily_summary_time) - EXTRACT(MINUTE FROM v_now_vn_time)) <= 15
                )
            ) THEN
                v_dedupe_key := 'leader_daily:' || v_leader_rec.workspace_id || ':' || v_leader_rec.leader_user_id || ':' || v_today_vn_str;

                IF p_force_all OR NOT EXISTS (
                    SELECT 1 FROM public.email_logs el 
                    WHERE el.dedupe_key = v_dedupe_key AND el.status IN ('sent', 'simulated')
                ) THEN
                    -- Gom danh sách công việc còn hạn trong 0 - 48h của sự kiện đang active trong workspace
                    SELECT COALESCE(jsonb_agg(task_row), '[]'::jsonb) INTO v_tasks_in_48h
                    FROM (
                        SELECT
                            t.task_id,
                            t.task_no,
                            COALESCE(t.submission_label, t.task_title) AS task_title,
                            COALESCE(t.task_type, ta.role, 'Chung') AS task_role,
                            t.status AS task_status,
                            t.package_deadline_at,
                            to_char(t.package_deadline_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY') AS deadline_formatted,
                            COALESCE(m.member_label, 'Chưa phân công') AS assignee_name,
                            e.event_label
                        FROM public.tasks t
                        JOIN public.events e ON e.event_id = t.event_id AND e.workspace_id = t.workspace_id
                        LEFT JOIN public.task_assignments ta ON ta.task_id = t.task_id
                        LEFT JOIN public.members m ON m.member_id = ta.member_id AND m.workspace_id = t.workspace_id
                        WHERE t.workspace_id = v_leader_rec.workspace_id
                          AND e.status = 'active'
                          AND (e.is_completed IS FALSE OR e.is_completed IS NULL)
                          AND (t.is_cancelled IS FALSE OR t.is_cancelled IS NULL)
                          AND t.status <> 'done'
                          AND t.package_deadline_at IS NOT NULL
                          AND t.package_deadline_at > now()
                          AND t.package_deadline_at <= now() + interval '48 hours'
                        ORDER BY 
                            COALESCE(t.task_type, ta.role, 'Chung') ASC,
                            t.package_deadline_at ASC
                    ) AS task_row;

                    IF public.notif_daily_summary_enabled_for_member(v_leader_rec.leader_member_id) THEN
                    v_leader_summaries := v_leader_summaries || jsonb_build_object(
                        'leader_name', v_leader_rec.leader_name,
                        'recipient_email', lower(trim(v_leader_rec.leader_email)),
                        'recipient_user_id', v_leader_rec.leader_user_id,
                        'workspace_id', v_leader_rec.workspace_id,
                        'workspace_name', v_leader_rec.workspace_name,
                        'summary_date', v_today_vn_str,
                        'daily_summary_time', v_leader_rec.daily_summary_time,
                        'dedupe_key', v_dedupe_key,
                        'mail_type', 'leader_daily_summary',
                        'subject', '[AECPT Tổng hợp hằng ngày] Tiến độ các công việc trong 48h - ' || v_today_vn_str,
                        'tasks', v_tasks_in_48h,
                        'task_count', jsonb_array_length(v_tasks_in_48h)
                    );
                    END IF;

                    -- Tạo in-app notification cho Leader về việc có báo cáo tổng hợp (type='system', priority='normal')
                    v_notif_key := 'notif_leader_daily:' || v_leader_rec.workspace_id || ':' || v_leader_rec.leader_user_id || ':' || v_today_vn_str;
                    IF NOT EXISTS (
                        SELECT 1 FROM public.notifications n 
                        WHERE n.user_id = v_leader_rec.leader_user_id AND n.dedupe_key = v_notif_key
                    ) THEN
                        INSERT INTO public.notifications (
                            user_id,
                            title,
                            message,
                            type,
                            priority,
                            is_read,
                            dedupe_key,
                            metadata
                        ) VALUES (
                            v_leader_rec.leader_user_id,
                            'Báo cáo tổng hợp công việc hằng ngày (' || v_today_vn_str || ')',
                            'Hệ thống đã lập danh sách ' || jsonb_array_length(v_tasks_in_48h) || ' công việc có hạn nộp nháp trong 48 giờ tới của sự kiện đang diễn ra.',
                            'system',
                            'normal',
                            false,
                            v_notif_key,
                            jsonb_build_object('summary_date', v_today_vn_str, 'task_count', jsonb_array_length(v_tasks_in_48h))
                        );
                    END IF;
                END IF;
            END IF;
        END IF;
    END LOOP;

    RETURN jsonb_build_object(
        'server_time_vn', to_char(v_now_vn, 'YYYY-MM-DD HH24:MI:SS'),
        'member_reminders', v_member_reminders,
        'unassigned_urgent_reminders', v_unassigned_reminders,
        'leader_daily_summaries', v_leader_summaries,
        'total_pending', jsonb_array_length(v_member_reminders) + jsonb_array_length(v_unassigned_reminders) + jsonb_array_length(v_leader_summaries)
    );
END;
$function$

-- Part 5: leader daily-summary time via RPC (direct team_members update is not granted)
create or replace function public.set_daily_summary_time(p_time time)
returns void
language plpgsql security definer set search_path to 'public'
as $fn$
begin
  if auth.uid() is null then
    raise exception 'Chưa đăng nhập';
  end if;
  update public.team_members
     set daily_summary_time = p_time
   where user_id = auth.uid();
  if not found then
    raise exception 'Không tìm thấy hồ sơ thành viên';
  end if;
end;
$fn$;
revoke all on function public.set_daily_summary_time(time) from public;
grant execute on function public.set_daily_summary_time(time) to authenticated;
