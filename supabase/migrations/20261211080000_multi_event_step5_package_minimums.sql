-- Multi-event step 5, point A: package minimum numbers.
-- Derived from the live timeline prompt package definitions:
--   standard = 8 tasks; advanced = 8 + 2-4 signature tasks;
--   vip = 8 + 5 or more signature tasks.
-- => min_tasks: standard 8 (already seeded), advanced 10, vip 13.
-- min_members_per_function: every package needs at least 1 member in
-- each function group (content/design/photo/edit) so no function is
-- left unassigned by design. min_tasks_per_function stays null (the
-- per-function task split varies by event type; the post-save warning
-- in dashboard.js already handles null by skipping that check).
-- Apply ONLY after the user approves these numbers (point A).
-- Rollback: update public.package_minimums set min_tasks = null,
--   min_members_per_function = null where package in ('advanced','vip');
--   and set min_members_per_function = null for 'standard'.
begin;

update public.package_minimums
set min_tasks = 10,
    min_members_per_function = '{"content":1,"design":1,"photo":1,"edit":1}'::jsonb,
    updated_at = now()
where package = 'advanced';

update public.package_minimums
set min_tasks = 13,
    min_members_per_function = '{"content":1,"design":1,"photo":1,"edit":1}'::jsonb,
    updated_at = now()
where package = 'vip';

update public.package_minimums
set min_members_per_function = '{"content":1,"design":1,"photo":1,"edit":1}'::jsonb,
    updated_at = now()
where package = 'standard';

commit;
