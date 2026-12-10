-- Multi-event upgrade, step 1 (additive only): event_members,
-- package_minimums, events.package/color. No existing row is changed.
-- Spec: DAC-TA-DA-SU-KIEN-20261211.md (approved 2026-12-11).
-- Baseline before apply (2026-12-11): events=37 members=10 tasks=119
-- assignments=49; events PK event_id (text), members PK member_id (text).
begin;

create table if not exists public.event_members (
  event_member_id text primary key
    default 'EM_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
  event_id text not null references public.events(event_id) on delete cascade,
  member_id text not null references public.members(member_id) on delete cascade,
  function_group text not null
    check (function_group in ('content', 'design', 'photo', 'edit')),
  event_role text not null default 'member'
    check (event_role in ('leader', 'member')),
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, member_id)
);

create index if not exists event_members_event_idx
  on public.event_members (event_id);
create index if not exists event_members_member_idx
  on public.event_members (member_id);

alter table public.events
  add column if not exists package text
    check (package in ('standard', 'advanced', 'vip')),
  add column if not exists color text;

create table if not exists public.package_minimums (
  package text primary key
    check (package in ('standard', 'advanced', 'vip')),
  min_tasks integer check (min_tasks is null or min_tasks >= 0),
  min_members_per_function jsonb,
  min_tasks_per_function jsonb,
  updated_at timestamptz not null default now()
);

insert into public.package_minimums (package, min_tasks)
values ('standard', 8), ('advanced', null), ('vip', null)
on conflict (package) do nothing;

-- Step 1 ships no API policies for the new tables yet (step 2 adds
-- them); RLS on with no policy = deny-by-default for API roles.
alter table public.event_members enable row level security;
alter table public.package_minimums enable row level security;

commit;
