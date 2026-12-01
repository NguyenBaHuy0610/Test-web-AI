-- Lưu người dự phòng (backup) của phân công (việc 1, 2026-12-01).
-- Planner đã tính t.backup (ứng viên thứ 2 đủ role, ít tải nhất) và thẻ
-- timeline đã hiện "(Dự phòng: ...)", nhưng savePlanToSupabase chỉ insert
-- member_id nên backup mất sau khi lưu. Thêm cột backup_member_id để lưu
-- cùng dòng phân công; task-list.js đọc và hiện backup.
--
-- Định nghĩa policy lấy từ live ngày 2026-12-01 (pg_policies): giữ nguyên
-- mọi điều kiện cũ, chỉ thêm điều kiện backup cũng phải thuộc cùng workspace
-- vào WITH CHECK của 2 policy ghi — nếu không sẽ lặp lại lỗi RLS của task
-- 210-220 (gán người ngoài workspace làm cả batch insert lỗi).

alter table public.task_assignments
  add column if not exists backup_member_id text
  references public.members(member_id) on delete set null;

drop policy if exists task_assignments_leader_write on public.task_assignments;
create policy task_assignments_leader_write on public.task_assignments
  to authenticated
  using (is_leader() AND event_is_writable(task_event_id(task_id)))
  with check (is_leader() AND event_is_writable(task_event_id(task_id))
    AND ((member_id IS NULL) OR (member_workspace(member_id) = my_workspace_id()))
    AND ((backup_member_id IS NULL) OR (member_workspace(backup_member_id) = my_workspace_id())));

drop policy if exists task_assignments_workspace_write on public.task_assignments;
create policy task_assignments_workspace_write on public.task_assignments
  to authenticated
  using (EXISTS ( SELECT 1 FROM (tasks t JOIN events e ON ((e.event_id = t.event_id))) WHERE ((t.task_id = task_assignments.task_id) AND (e.workspace_id = my_workspace_id()))))
  with check ((EXISTS ( SELECT 1 FROM (tasks t JOIN events e ON ((e.event_id = t.event_id))) WHERE ((t.task_id = task_assignments.task_id) AND (e.workspace_id = my_workspace_id()))))
    AND ((member_id IS NULL) OR (member_workspace(member_id) = my_workspace_id()))
    AND ((backup_member_id IS NULL) OR (member_workspace(backup_member_id) = my_workspace_id())));

-- Policy member_update không có WITH CHECK riêng (dùng USING làm WITH CHECK)
-- nên thành viên chỉ sửa được dòng của chính mình; ghi rõ WITH CHECK để giữ
-- bất biến "mọi member_id trên dòng đều thuộc workspace của mình" kể cả khi
-- thành viên sửa backup_member_id.
drop policy if exists task_assignments_member_update on public.task_assignments;
create policy task_assignments_member_update on public.task_assignments
  for update to authenticated
  using ((member_id = current_member_id()) AND event_is_writable(task_event_id(task_id)))
  with check ((member_id = current_member_id()) AND event_is_writable(task_event_id(task_id))
    AND ((backup_member_id IS NULL) OR (member_workspace(backup_member_id) = my_workspace_id())));
