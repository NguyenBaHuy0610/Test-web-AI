-- Giai doan 2 phan tich AI (2026-12-13): RPC giao dich luu ke hoach planner.
--
-- Van de: savePlanToSupabase ghi events -> tasks -> task_assignments bang
-- nhieu lenh rieng; buoc phan cong loi de lai trang thai luu do
-- ("da luu task, phan cong loi" thay tren live 2026-12-13).
-- RPC nay ghi ca ba bang trong MOT giao dich: loi o bat ky buoc nao thi
-- rollback toan bo, khong con du lieu do, bam luu lai khong trung task.
--
-- Phan quyen kiem o DB, khong chi giao dien:
--   - Su kien moi: chi Leader workspace (is_leader), dung quyet dinh D
--     (workspace leader creates, creator becomes event leader qua trigger
--     trg_event_creator_leader). Nguoi duoc phan cong/du phong duoc them
--     vao event_members (function_group suy tu role) de roster khop phan
--     cong; neu khong, policy task_assignments doi member_in_event se
--     chan phan cong cho su kien moi chi co roster la nguoi tao.
--   - Su kien da co: phai cung workspace, is_event_leader va
--     event_is_writable; nguoi duoc phan cong phai thuoc workspace va
--     member_in_event (su kien legacy chua co roster van qua duoc).
--   - Member thuong goi RPC bi chan bang exception 42501.
--
-- Payload (client dung tu ban nhap da xac nhan):
-- {
--   "event": {event_id, event_label, event_category, category_note,
--             first_on_air_date, last_on_air_date, status, package, color},
--   "tasks": [{task_title, task_type, submission_label, description,
--              on_air_date, on_air_time, on_air_at,
--              package_deadline_date, package_deadline_time,
--              package_deadline_at,
--              assignment: {member_id, backup_member_id, role} | null}]
-- }
-- Tra ve {event_id, event_label, task_count, assigned_count,
--         unassigned_count, assignmentError: null, tasks: [...]}
-- cung hinh dang duong luu cu de dashboard khong phai doi.
--
-- Rollback: drop function if exists public.aecpt_save_plan(jsonb);
-- Client tu dong quay ve duong luu cu khi RPC khong ton tai, nen rollback
-- khong lam hong tinh nang luu ke hoach.

begin;

create or replace function public.aecpt_save_plan(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $fn$
declare
  v_ws          text := public.my_workspace_id();
  v_event       jsonb := p_payload -> 'event';
  v_tasks       jsonb := p_payload -> 'tasks';
  v_event_id    text := nullif(btrim(v_event ->> 'event_id'), '');
  v_existing    public.events%rowtype;
  v_is_new      boolean;
  v_item        jsonb;
  v_assign      jsonb;
  v_member      text;
  v_backup      text;
  v_role        text;
  v_function    text;
  v_no          integer;
  v_task_id     text;
  v_inserted    jsonb := '[]'::jsonb;
  v_assigned    integer := 0;
  v_total       integer;
  v_current     integer;
  v_package     text := nullif(btrim(v_event ->> 'package'), '');
begin
  if auth.uid() is null or v_ws is null then
    raise exception 'Yeu cau dang nhap de luu ke hoach' using errcode = '42501';
  end if;
  if v_event_id is null then
    raise exception 'Thieu event_id' using errcode = '22023';
  end if;
  if jsonb_typeof(v_tasks) is distinct from 'array'
     or jsonb_array_length(v_tasks) = 0
     or jsonb_array_length(v_tasks) > 200 then
    raise exception 'Danh sach task phai co 1-200 muc' using errcode = '22023';
  end if;
  if v_package is not null and v_package not in ('standard', 'advanced', 'vip') then
    raise exception 'package khong hop le: %', v_package using errcode = '22023';
  end if;
  v_total := jsonb_array_length(v_tasks);

  -- Khoa tu van de hai lan luu dong thoi khong trung task_no/event.
  perform pg_advisory_xact_lock(hashtext('aecpt_save_plan'));

  select * into v_existing from public.events e where e.event_id = v_event_id;
  v_is_new := not found;

  if v_is_new then
    if not public.is_leader() then
      raise exception 'Chi truong nhom workspace moi tao duoc su kien moi'
        using errcode = '42501';
    end if;
  else
    if v_existing.workspace_id is distinct from v_ws then
      raise exception 'Su kien khong thuoc workspace hien tai' using errcode = '42501';
    end if;
    if not public.is_event_leader(v_event_id)
       or not public.event_is_writable(v_event_id) then
      raise exception 'Ban khong co quyen luu ke hoach cho su kien nay'
        using errcode = '42501';
    end if;
  end if;

  -- Kiem tra phan cong TRUOC khi ghi bat ky dong nao.
  for v_item in select * from jsonb_array_elements(v_tasks) loop
    if nullif(btrim(v_item ->> 'task_title'), '') is null then
      raise exception 'Task thieu ten' using errcode = '22023';
    end if;
    v_assign := v_item -> 'assignment';
    if v_assign is not null and jsonb_typeof(v_assign) = 'object' then
      v_member := nullif(btrim(v_assign ->> 'member_id'), '');
      v_backup := nullif(btrim(v_assign ->> 'backup_member_id'), '');
      if v_member is not null
         and public.member_workspace(v_member) is distinct from v_ws then
        raise exception 'Thanh vien % khong thuoc workspace hien tai', v_member
          using errcode = '42501';
      end if;
      if v_backup is not null
         and public.member_workspace(v_backup) is distinct from v_ws then
        raise exception 'Nguoi du phong % khong thuoc workspace hien tai', v_backup
          using errcode = '42501';
      end if;
      if not v_is_new then
        if v_member is not null
           and not public.member_in_event(v_event_id, v_member) then
          raise exception 'Thanh vien % khong thuoc roster su kien', v_member
            using errcode = '42501';
        end if;
        if v_backup is not null
           and not public.member_in_event(v_event_id, v_backup) then
          raise exception 'Nguoi du phong % khong thuoc roster su kien', v_backup
            using errcode = '42501';
        end if;
      end if;
    end if;
  end loop;

  -- Nhat ky thay doi mang nguon Planner, cung giao dich.
  perform public.begin_change_context('planner');

  if v_is_new then
    insert into public.events (
      event_id, event_label, event_category, category_note, n_tasks,
      first_on_air_date, last_on_air_date, workspace_id, status, package, color
    ) values (
      v_event_id,
      coalesce(nullif(btrim(v_event ->> 'event_label'), ''), 'Su kien ' || v_event_id),
      coalesce(nullif(btrim(v_event ->> 'event_category'), ''), 'event'),
      coalesce(nullif(btrim(v_event ->> 'category_note'), ''),
               'Lap ke hoach tu dong boi AI Assistant'),
      v_total,
      nullif(v_event ->> 'first_on_air_date', '')::date,
      nullif(v_event ->> 'last_on_air_date', '')::date,
      v_ws,
      coalesce(nullif(btrim(v_event ->> 'status'), ''), 'draft'),
      v_package,
      nullif(btrim(v_event ->> 'color'), '')
    );
    -- Trigger trg_event_creator_leader da them nguoi tao lam leader.
    -- Them nguoi duoc phan cong/du phong vao roster de phan cong hop le.
    for v_item in select * from jsonb_array_elements(v_tasks) loop
      v_assign := v_item -> 'assignment';
      if v_assign is null or jsonb_typeof(v_assign) <> 'object' then
        continue;
      end if;
      v_role := lower(coalesce(nullif(btrim(v_assign ->> 'role'), ''), 'content'));
      v_function := case
        when v_role like '%design%' then 'design'
        when v_role like '%photo%' then 'photo'
        when v_role like '%video%' or v_role like '%edit%' then 'edit'
        else 'content'
      end;
      foreach v_member in array array[
        nullif(btrim(v_assign ->> 'member_id'), ''),
        nullif(btrim(v_assign ->> 'backup_member_id'), '')
      ] loop
        if v_member is not null then
          insert into public.event_members
            (event_id, member_id, function_group, event_role, created_by)
          values
            (v_event_id, v_member, v_function, 'member',
             public.current_member_id())
          on conflict (event_id, member_id) do nothing;
        end if;
      end loop;
    end loop;
  else
    select count(*) into v_current
      from public.tasks t
     where t.event_id = v_event_id
       and coalesce(t.is_cancelled, false) = false;
    update public.events e
       set n_tasks = v_current + v_total,
           first_on_air_date = coalesce(
             e.first_on_air_date,
             nullif(v_event ->> 'first_on_air_date', '')::date),
           last_on_air_date = coalesce(
             e.last_on_air_date,
             nullif(v_event ->> 'last_on_air_date', '')::date),
           package = coalesce(v_package, e.package)
     where e.event_id = v_event_id;
  end if;

  select coalesce(max(task_no), 0) into v_no from public.tasks;

  for v_item in select * from jsonb_array_elements(v_tasks) loop
    v_no := v_no + 1;
    insert into public.tasks (
      task_id, task_no, event_id, workspace_id, task_title, task_type,
      submission_label, description,
      on_air_date, on_air_time, on_air_at,
      package_deadline_date, package_deadline_time, package_deadline_at,
      is_cancelled, post_done, status, progress
    ) values (
      'T' || lpad(v_no::text, 3, '0'),
      v_no,
      v_event_id,
      v_ws,
      btrim(v_item ->> 'task_title'),
      coalesce(nullif(btrim(v_item ->> 'task_type'), ''), 'Product'),
      coalesce(nullif(btrim(v_item ->> 'submission_label'), ''),
               btrim(v_item ->> 'task_title')),
      v_item ->> 'description',
      nullif(v_item ->> 'on_air_date', '')::date,
      nullif(v_item ->> 'on_air_time', '')::time,
      nullif(v_item ->> 'on_air_at', '')::timestamptz,
      nullif(v_item ->> 'package_deadline_date', '')::date,
      nullif(v_item ->> 'package_deadline_time', '')::time,
      nullif(v_item ->> 'package_deadline_at', '')::timestamptz,
      false,
      false,
      'not_started',
      0
    )
    returning task_id into v_task_id;

    v_assign := v_item -> 'assignment';
    if v_assign is not null and jsonb_typeof(v_assign) = 'object' then
      v_member := nullif(btrim(v_assign ->> 'member_id'), '');
      if v_member is not null then
        insert into public.task_assignments
          (task_id, role, member_id, backup_member_id, assignment_state, is_done)
        values (
          v_task_id,
          coalesce(nullif(btrim(v_assign ->> 'role'), ''), 'general'),
          v_member,
          nullif(btrim(v_assign ->> 'backup_member_id'), ''),
          'assigned',
          false
        );
        v_assigned := v_assigned + 1;
      end if;
    end if;

    v_inserted := v_inserted || jsonb_build_object(
      'task_id', v_task_id,
      'task_no', v_no,
      'event_id', v_event_id,
      'task_title', btrim(v_item ->> 'task_title')
    );
  end loop;

  perform public.begin_change_context('manual');

  return jsonb_build_object(
    'ok', true,
    'event_id', v_event_id,
    'event_label', coalesce(
      nullif(btrim(v_event ->> 'event_label'), ''),
      v_existing.event_label,
      'Su kien ' || v_event_id),
    'task_count', v_total,
    'assigned_count', v_assigned,
    'unassigned_count', v_total - v_assigned,
    'assignmentError', null,
    'tasks', v_inserted
  );
end;
$fn$;

revoke all on function public.aecpt_save_plan(jsonb) from public;
-- Supabase mặc định cấp execute cho anon khi tạo hàm; thu hồi để chỉ
-- authenticated gọi được (khớp trạng thái live sau khi áp 2026-12-13).
revoke execute on function public.aecpt_save_plan(jsonb) from anon;
grant execute on function public.aecpt_save_plan(jsonb) to authenticated;

notify pgrst, 'reload schema';

commit;
