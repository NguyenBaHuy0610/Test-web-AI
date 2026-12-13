// Test timeline-engine giai doan 2+3 (phuong an C): 4 bug + logic port.
// Chay: node test-timeline-engine.mjs [duong-dan-engine.js]
import { createRequire } from "module";
import { fileURLToPath } from "url";
import path from "path";
const require = createRequire(import.meta.url);
const enginePath = process.argv[2] ||
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "frontend", "js", "timeline-engine.js");
const E = require(path.resolve(enginePath));

let pass = 0, fail = 0;
const check = (name, cond, extra = "") => {
    if (cond) { pass++; console.log(`PASS ${name}`); }
    else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
const PS = new Date("2026-12-14T07:00:00+07:00");
const member = (id, roles, extra = {}) => ({ id, name: id, roles, load: 0, schedule: null, ...extra });
const task = (id, extra = {}) => ({
    id, name: id, duration: 4, effort: null, roles_required: [], depends_on: [],
    complexity: 2, start: "", is_live: false, on_air: null, deadline: null,
    flags: [], is_existing: false, event_id: "EV1", ...extra
});

// --- Bug 1: live thieu on_air khong nhan cua so 400 nam, task con xep duoc
{
    const members = [member("M1", ["photo"]), member("M2", ["edit"])];
    const live = task("L1", { is_live: true, start: "event", on_air: null, roles_required: ["photo"], duration: 3 });
    const child = task("C1", { depends_on: ["L1"], roles_required: ["edit"], duration: 2,
        deadline: new Date("2026-12-20T22:00:00+07:00") });
    const res = E.assignMembers([live, child], members, { planStart: PS, eventStarts: { EV1: PS } });
    check("bug1 live thieu on_air duoc gan", live.assignee === "M1", JSON.stringify(live));
    check("bug1 task con duoc gan sau live", child.assignee === "M2", JSON.stringify(child));
    const cpm = E.computeCPM([live, child], PS, PS, { EV1: PS }, {});
    const resource = E.computeResourceTimeline([live, child], members, PS, cpm, { eventStarts: { EV1: PS } });
    check("bug1 live neo dau su kien, khong 400 ngay",
        resource.schedule.L1 && resource.schedule.L1.finish <= 24,
        JSON.stringify(resource.schedule.L1));
    check("bug1 child finish huu han gan",
        resource.schedule.C1 && resource.schedule.C1.finish <= 24 * 7,
        JSON.stringify(resource.schedule.C1));
}
// --- Bug 1b: hai task onsite cung nguoi chong gio -> xung dot, khong gan ca hai
{
    const members = [member("M1", ["photo"])];
    const a = task("L1", { is_live: true, on_air: new Date("2026-12-20T09:00:00+07:00"), roles_required: ["photo"], duration: 4 });
    const b = task("L2", { is_live: true, on_air: new Date("2026-12-20T10:00:00+07:00"), roles_required: ["photo"], duration: 4 });
    E.assignMembers([a, b], members, { planStart: PS, eventStarts: { EV1: PS } });
    check("bug1b chi mot live duoc gan cho M1",
        [a, b].filter(t => t.assignee === "M1").length === 1,
        `${a.assignee}/${b.assignee}`);
    // Hai live thieu on_air cung nguoi: neo cung mot moc -> xung dot
    const c = task("L3", { is_live: true, start: "event", on_air: null, roles_required: ["photo"], duration: 4 });
    const d = task("L4", { is_live: true, start: "event", on_air: null, roles_required: ["photo"], duration: 4 });
    E.assignMembers([c, d], members, { planStart: PS, eventStarts: { EV1: PS } });
    check("bug1c hai live thieu on_air cung nguoi khong gan ca hai",
        [c, d].filter(t => t.assignee === "M1").length === 1,
        `${c.assignee}/${d.assignee}`);
}
// --- Bug 2: fixed_hour + phu thuoc khi xep lai (rebalance)
{
    const members = [member("M1", ["content"]), member("M2", ["content"])];
    const a = task("A", { roles_required: ["content"], duration: 4,
        fixed_hour: new Date("2026-12-15T09:00:00+07:00"),
        deadline: new Date("2026-12-15T22:00:00+07:00") });
    const b = task("B", { roles_required: ["content"], depends_on: ["A"], duration: 2,
        fixed_hour: new Date("2026-12-15T08:00:00+07:00"),   // truoc khi A xong
        deadline: new Date("2026-12-16T22:00:00+07:00") });
    E.assignMembers([a, b], members, { planStart: PS, eventStarts: { EV1: PS } });
    check("bug2 A gan dung fixed_hour", a.assignee != null, JSON.stringify(a));
    check("bug2 B fixed_hour truoc tien le -> khong gan mu", b.assignee == null,
        `B assignee=${b.assignee}`);
    const cpm = E.computeCPM([a, b], PS, PS, { EV1: PS }, {});
    check("bug2 CPM ES cua A dung fixed_hour (26h tu PS)",
        Math.abs(cpm.schedule.A.ES - 26) < 0.01, JSON.stringify(cpm.schedule.A));
}
// --- Bug 2b: tien le khong co ung vien -> task con khong gan mu
{
    const members = [member("M1", ["content"])];
    const a = task("A", { roles_required: ["photo"] });       // khong ai photo
    const b = task("B", { roles_required: ["content"], depends_on: ["A"] });
    E.assignMembers([a, b], members, { planStart: PS, eventStarts: { EV1: PS } });
    check("bug2b A NO_ROLE_MATCH", a.assignee == null && a.flags.includes("NO_ROLE_MATCH"));
    check("bug2b B PREDECESSOR_UNASSIGNED", b.assignee == null && b.flags.includes("PREDECESSOR_UNASSIGNED"),
        JSON.stringify(b.flags));
}
// --- Bug 3: CPM backward pass da su kien, live LF=EF, sink theo event end
{
    const ev2Start = new Date("2026-12-21T07:00:00+07:00");
    const live = task("L1", { is_live: true, on_air: new Date("2026-12-15T09:00:00+07:00"), duration: 3, event_id: "EV1" });
    const other = task("X1", { duration: 4, event_id: "EV2" });
    const cpm = E.computeCPM([live, other], PS, PS,
        { EV1: PS, EV2: ev2Start },
        { EV1: new Date("2026-12-15T22:00:00+07:00"), EV2: new Date("2026-12-21T22:00:00+07:00") });
    check("bug3 live LF=EF (khong phinh theo totalHours)",
        Math.abs(cpm.schedule.L1.LF - cpm.schedule.L1.EF) < 0.01, JSON.stringify(cpm.schedule.L1));
    check("bug3 live slack=0", Math.abs(cpm.schedule.L1.slack) < 0.01);
    check("bug3 sink EV2 LF theo event end cua EV2",
        cpm.schedule.X1.LF <= (new Date("2026-12-21T22:00:00+07:00") - PS) / 3600000 + 0.01,
        JSON.stringify(cpm.schedule.X1));
}
// --- Bug 4: calibrate lich su dong deu khong NaN
{
    const history = Array.from({ length: 8 }, () => ({ complexity: 2, planned_hours: 4, actual_hours: 4, member_id: "M1" }));
    const cal = E.calibrateFromHistory(history);
    check("bug4 spread khong NaN", cal.spread[2].every(Number.isFinite), JSON.stringify(cal.spread));
    check("bug4 pace = 1", cal.memberPace.M1 === 1, JSON.stringify(cal.memberPace));
}
// --- Logic port: Primary+Backup, mot chuc nang/nguoi/su kien, min_gap, blackout, cap
{
    const members = [member("M1", ["design", "photo"]), member("M2", ["design"]), member("M3", ["photo"])];
    const d = task("D1", { roles_required: ["design"] });
    const p = task("P1", { roles_required: ["photo"] });
    E.assignMembers([d, p], members, { planStart: PS, eventStarts: { EV1: PS } });
    check("primary+backup co mat", d.assignee && d.backup && d.assignee !== d.backup,
        `${d.assignee}/${d.backup}`);
    check("mot chuc nang/nguoi/su kien", !(d.assignee === "M1" && p.assignee === "M1"),
        `${d.assignee}/${p.assignee}`);
}
{
    // blackout ngay 14/12 + cap 2h/ngay: task 4h phai trai >=2 ngay sau blackout
    const m = member("M1", ["content"], { max_hours_per_day: 2, blackout_dates: ["2026-12-14"] });
    const t = task("T1", { roles_required: ["content"], duration: 4, effort: 4,
        deadline: new Date("2026-12-20T22:00:00+07:00") });
    E.assignMembers([t], [m], { planStart: PS, eventStarts: { EV1: PS } });
    const cpm = E.computeCPM([t], PS, PS, { EV1: PS }, {});
    const resource = E.computeResourceTimeline([t], [m], PS, cpm,
        { eventStarts: { EV1: PS }, minGapHours: 2, spreadTasks: true });
    const segs = resource.schedule.T1.segments.M1 || [];
    const blackoutEnd = new Date("2026-12-15T00:00:00+07:00").getTime();
    check("blackout duoc ne", segs.length > 0 && segs.every(([a]) => a >= blackoutEnd),
        JSON.stringify(segs));
    const perDay = {};
    segs.forEach(([a, b]) => { const d = new Date(a + 7 * 3600000).toISOString().slice(0, 10); perDay[d] = (perDay[d] || 0) + (b - a) / 3600000; });
    check("cap 2h/ngay duoc ton trong", Object.values(perDay).every(h => h <= 2.01), JSON.stringify(perDay));
}
{
    // rebalance giu task doing/locked, chi de xuat
    const members = [member("M1", ["content"], { load: 9 }), member("M2", ["content"], { load: 0 })];
    const doing = task("D", { roles_required: ["content"], status: "doing", assignee: "M1" });
    const todo = task("T", { roles_required: ["content"], status: "todo", assignee: "M1" });
    const res = E.rebalanceAssignments([doing, todo], members, { planStart: PS, eventStarts: { EV1: PS } });
    check("rebalance khong doi task doing", !res.changes.some(c => c.task_id === "D"));
    check("rebalance de xuat chuyen todo sang M2 nhe tai",
        res.changes.some(c => c.task_id === "T" && c.to === "M2"), JSON.stringify(res.changes));
    check("rebalance khong tu ap dung", todo.assignee === "M1");
}
{
    // conflict + repair suggestions
    const members = [member("M1", ["content"]), member("M2", ["content"])];
    const t = task("T1", { roles_required: ["content"], duration: 40, effort: 40,
        deadline: new Date("2026-12-15T22:00:00+07:00") });
    E.assignMembers([t], members, { planStart: PS, eventStarts: { EV1: PS } });
    const cpm = E.computeCPM([t], PS, PS, { EV1: PS }, {});
    const resource = E.computeResourceTimeline([t], members, PS, cpm, { eventStarts: { EV1: PS } });
    const conflicts = E.detectConflicts([t], members, resource, cpm);
    const suggestions = E.suggestRepairs([t], members, conflicts);
    check("conflict LATE duoc phat hien", conflicts.some(c => c.task_id === "T1"), JSON.stringify(conflicts));
    check("repair suggestion co SWAP/ADD_HELPER", suggestions.length > 0, JSON.stringify(suggestions));
}
{
    // planMultiEventTimeline: 2 su kien, tai lien su kien
    const members = [member("M1", ["design"]), member("M2", ["design"])];
    const plan = await E.planMultiEventTimeline([
        { event_id: "EV1", plan_start: "2026-12-14 07:00:00", event_start: "2026-12-20 09:00:00", event_end: "2026-12-20 22:00:00",
          tasks: [{ id: "A", roles: ["design"], duration: 4 }] },
        { event_id: "EV2", plan_start: "2026-12-14 07:00:00", event_start: "2026-12-22 09:00:00", event_end: "2026-12-22 22:00:00",
          tasks: [{ id: "B", roles: ["design"], duration: 4 }] }
    ], { members });
    check("multi-event ok, ca hai task co nguoi",
        plan.ok && plan.tasks.every(t => t.assignee), JSON.stringify(plan.tasks.map(t => t.assignee)));
    check("multi-event chia tai 2 nguoi",
        new Set(plan.tasks.map(t => t.assignee)).size === 2,
        JSON.stringify(plan.tasks.map(t => t.assignee)));
}
// --- Hieu nang: quy mo that (~30 task) va tran 200 task
function perf(nTasks, nMembers) {
    const roles = ["content", "design", "photo", "edit"];
    const members = Array.from({ length: nMembers }, (_, i) => member(`M${i}`, [roles[i % 4]], { load: i % 5 }));
    const tasks = Array.from({ length: nTasks }, (_, i) => task(`T${i}`, {
        roles_required: [roles[i % 4]], duration: 4,
        depends_on: i >= 4 ? [`T${i - 4}`] : [],
        deadline: new Date("2027-01-20T22:00:00+07:00")
    }));
    const t0 = Date.now();
    E.assignMembers(tasks, members, { planStart: PS, eventStarts: { EV1: PS } });
    const cpm = E.computeCPM(tasks, PS, PS, { EV1: PS }, {});
    E.computeResourceTimeline(tasks, members, PS, cpm, { eventStarts: { EV1: PS }, minGapHours: 2, spreadTasks: true });
    return { ms: Date.now() - t0, assigned: tasks.filter(t => t.assignee).length };
}
const p30 = perf(30, 12);
const p200 = perf(200, 40);
console.log(`PERF 30 task: ${p30.ms}ms assigned=${p30.assigned}/30`);
console.log(`PERF 200 task: ${p200.ms}ms assigned=${p200.assigned}/200`);
check("perf 200 task < 10000ms", p200.ms < 10000, `${p200.ms}ms`);

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
