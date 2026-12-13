-- Cai dat thuat toan theo thanh vien: gioi han gio/task, ngay nghi dot xuat,
-- khung ban, lich ranh JSON. Engine timeline doc cac truong nay; giao dien
-- chinh truc tiep lam o giai doan sau. Bang rieng thay vi them cot vao
-- member_availability (nhieu dong theo weekday) de moi thanh vien dung mot dong.
-- Chua ap live tai thoi diem viet (2026-12-13), cho duyet rieng.

begin;

create table if not exists public.member_planning_settings (
  member_id text primary key
    references public.members(member_id) on delete cascade,
  max_hours_per_day numeric
    check (max_hours_per_day is null or (max_hours_per_day > 0 and max_hours_per_day <= 24)),
  max_tasks_per_day integer
    check (max_tasks_per_day is null or max_tasks_per_day > 0),
  max_hours_per_week numeric
    check (max_hours_per_week is null or (max_hours_per_week > 0 and max_hours_per_week <= 168)),
  blackout_dates jsonb not null default '[]'::jsonb
    check (jsonb_typeof(blackout_dates) = 'array'),
  unavailable_windows jsonb not null default '[]'::jsonb
    check (jsonb_typeof(unavailable_windows) = 'array'),
  schedule jsonb
    check (schedule is null or jsonb_typeof(schedule) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.member_planning_settings_touch()
returns trigger
language plpgsql
as $fn$
begin
  new.updated_at := now();
  return new;
end;
$fn$;

drop trigger if exists member_planning_settings_touch
  on public.member_planning_settings;
create trigger member_planning_settings_touch
  before update on public.member_planning_settings
  for each row execute function public.member_planning_settings_touch();

alter table public.member_planning_settings enable row level security;

-- Doc: thanh vien cung workspace (engine can doc cai dat cua ca roster).
drop policy if exists member_planning_settings_select_workspace
  on public.member_planning_settings;
create policy member_planning_settings_select_workspace
  on public.member_planning_settings
  for select to authenticated
  using (public.member_workspace(member_id) = public.my_workspace_id());

-- Ghi: chinh chu hoac Leader workspace, theo mau member_roles.
drop policy if exists member_planning_settings_write_own_or_leader
  on public.member_planning_settings;
create policy member_planning_settings_write_own_or_leader
  on public.member_planning_settings
  for all to authenticated
  using (
    (member_id = public.current_member_id() or public.is_leader())
    and public.member_workspace(member_id) = public.my_workspace_id()
  )
  with check (
    (member_id = public.current_member_id() or public.is_leader())
    and public.member_workspace(member_id) = public.my_workspace_id()
  );

revoke all on table public.member_planning_settings from public;
revoke all on table public.member_planning_settings from anon;
grant select, insert, update, delete
  on table public.member_planning_settings to authenticated;
revoke truncate, references, trigger on table public.member_planning_settings from authenticated;

notify pgrst, 'reload schema';

commit;

-- Rollback: drop table public.member_planning_settings;
--           drop function public.member_planning_settings_touch();
