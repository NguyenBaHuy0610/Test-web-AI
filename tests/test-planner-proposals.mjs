// Test giai doan 4: de xuat sua xung dot / can tai lai, Leader xac nhan moi ghi.
// Chay: node tests/test-planner-proposals.mjs [thu-muc-frontend-js]
import { createRequire } from "module";
import { fileURLToPath } from "url";
import path from "path";
const require = createRequire(import.meta.url);
const jsDir = process.argv[2] ||
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "frontend", "js");
const P = require(path.resolve(jsDir, "planner-proposals.js"));
const E = require(path.resolve(jsDir, "timeline-engine.js"));

let pass = 0, fail = 0;
const check = (name, cond, extra = "") => {
    if (cond) { pass++; console.log(`PASS ${name}`); }
    else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
const member = (id, roles, load = 0) => ({ id, name: `Ten ${id}`, roles, load, schedule: null });
const task = (id, extra = {}) => ({
    id, name: `Task ${id}`, code: id, duration: 4, roles_required: ["content"],
    depends_on: [], complexity: 2, is_live: false, on_air: null, deadline: null,
    flags: [], is_existing: false, assignee: null, assignee_name: null,
    backup: null, backup_name: null, ...extra
});

// --- Mock Supabase client: ghi lai moi lenh ghi, cau hinh loi/RLS tuy ca
function mockClient({ assignments = [], eventRole = null, writeError = null, zeroRows = false } = {}) {
    const writes = [];
    const rpcs = [];
    const client = {
        writes, rpcs,
        rpc: async (name, args) => { rpcs.push([name, args]); return { data: null, error: null }; },
        from(table) {
            const state = { table, op: "select", patch: null, filters: {} };
            const chain = {
                select() { return chain; },
                update(patch) { state.op = "update"; state.patch = patch; return chain; },
                insert(row) {
                    state.op = "insert"; state.patch = row;
                    writes.push({ table, op: "insert", patch: row });
                    return Promise.resolve({ data: writeError ? null : [row], error: writeError });
                },
                eq(col, val) { state.filters[col] = val; return chain; },
                maybeSingle: async () => ({
                    data: table === "event_members" && eventRole ? { event_role: eventRole } : null,
                    error: null
                }),
                then(resolve) {
                    if (state.op === "update") {
                        writes.push({ table, op: "update", patch: state.patch, filters: state.filters });
                        resolve({
                            data: writeError || zeroRows ? [] : [{ task_id: state.filters.task_id }],
                            error: writeError
                        });
                    } else if (table === "task_assignments") {
                        resolve({
                            data: assignments.filter(a =>
                                String(a.task_id) === String(state.filters.task_id) &&
                                (!state.filters.role || a.role === state.filters.role)),
                            error: null
                        });
                    } else {
                        resolve({ data: [], error: null });
                    }
                }
            };
            return chain;
        }
    };
    return client;
}

const members = [member("M1", ["content"], 8), member("M2", ["content"], 1), member("M3", ["design"], 0)];

// --- 1. Dung de xuat tu xung dot: SWAP + ADD_HELPER + advisory
{
    const t1 = task("T1", { assignee: "M1", assignee_name: "Ten M1", backup: "M2", backup_name: "Ten M2" });
    const t2 = task("T2", { assignee: "M1", assignee_name: "Ten M1" });
    const plan = {
        mode: "view", tasks: [t1, t2], members,
        conflicts: [
            { type: "LATE", task_id: "T1" },
            { type: "LATE", task_id: "T2" }
        ]
    };
    plan.suggestions = E.suggestRepairs(plan.tasks, members, plan.conflicts);
    const props = P.buildProposals(plan, E, { rebalance: false });
    const swap = props.find(p => p.kind === "SWAP_PERSON");
    check("dung de xuat SWAP_PERSON ap dung duoc", Boolean(swap && swap.actionable && swap.change.to === "M2"));
    const helper = props.find(p => p.kind === "ADD_HELPER" && p.task_id === "T2");
    check("ADD_HELPER chon nguoi cung chuc nang tai thap", Boolean(helper && helper.actionable && helper.change.helper === "M2"),
        JSON.stringify(helper));
    const advisory = props.filter(p => !p.actionable);
    check("FREE_UP_PERSON la tu van xu ly tay", advisory.some(p => p.kind === "FREE_UP_PERSON"));
}

// --- 2. ADD_HELPER khong co ung vien dung chuc nang -> tu van, khong gan sai nguoi
{
    const t = task("T1", { roles_required: ["photo"], assignee: "M1", assignee_name: "Ten M1" });
    const plan = { mode: "view", tasks: [t], members,
        suggestions: [{ type: "ADD_HELPER", task_id: "T1", detail: "x" }] };
    const props = P.buildProposals(plan, E, {});
    check("thieu function thi ADD_HELPER khong ap dung duoc",
        props.length === 1 && !props[0].actionable);
}

// --- 3. Leader ap dung len DB: mot lenh ghi, nguon Planner
{
    const client = mockClient({
        assignments: [{ task_id: "T1", role: "content", member_id: "M1", backup_member_id: "M2" }]
    });
    const p = { kind: "SWAP_PERSON", task_id: "T1", actionable: true,
        change: { from: "M1", to: "M2", role: "content", assignment_exists: true } };
    const res = await P.applyToDb(client, p, { accountRole: "Trưởng nhóm", memberId: "M9", eventId: "EV1" });
    check("Leader tai khoan ap dung duoc", res.ok === true);
    check("chi mot lenh ghi task_assignments",
        client.writes.length === 1 && client.writes[0].table === "task_assignments" &&
        client.writes[0].patch.member_id === "M2" && client.writes[0].patch.backup_member_id === "M1",
        JSON.stringify(client.writes));
    check("lich su nguon Planner roi tra ve manual",
        client.rpcs.length === 2 && client.rpcs[0][1].p_source === "planner" &&
        client.rpcs[1][1].p_source === "manual", JSON.stringify(client.rpcs));
}

// --- 4. Leader cua su kien (tai khoan Member) ap dung duoc
{
    const client = mockClient({
        eventRole: "leader",
        assignments: [{ task_id: "T1", role: "content", member_id: "M1", backup_member_id: null }]
    });
    const p = { kind: "ADD_HELPER", task_id: "T1", actionable: true,
        change: { from: "M1", helper: "M2", role: "content", assignment_exists: true } };
    const res = await P.applyToDb(client, p, { accountRole: "Thành viên", memberId: "M2", eventId: "EV1" });
    check("Leader su kien ap dung duoc", res.ok === true &&
        client.writes[0].patch.backup_member_id === "M2");
}

// --- 5. Member bi chan o tang ghi: loi ro, khong ghi gi
{
    const client = mockClient({
        eventRole: "member",
        assignments: [{ task_id: "T1", role: "content", member_id: "M1", backup_member_id: "M2" }]
    });
    const p = { kind: "SWAP_PERSON", task_id: "T1", actionable: true,
        change: { from: "M1", to: "M2", role: "content", assignment_exists: true } };
    let err = null;
    try { await P.applyToDb(client, p, { accountRole: "Thành viên", memberId: "M2", eventId: "EV1" }); }
    catch (e) { err = e; }
    check("Member bi chan, loi FORBIDDEN", Boolean(err && err.code === "PROPOSAL_FORBIDDEN"));
    check("Member bi chan thi khong co lenh ghi nao", client.writes.length === 0 && client.rpcs.length === 0);
}

// --- 6. Bo qua khong ghi
{
    const client = mockClient({});
    const p = { kind: "REBALANCE", task_id: "T1", actionable: true, change: { from: "M1", to: "M2" } };
    P.dismissProposal(p);
    check("bo qua chi doi trang thai, khong ghi", p.dismissed === true && client.writes.length === 0);
}

// --- 7. Loi ghi hien ro, khong ghi mot phan (RLS 0 dong + loi that)
{
    const p = { kind: "REBALANCE", task_id: "T1", actionable: true,
        change: { from: "M1", to: "M2", role: "content", assignment_exists: true } };
    const rows = [{ task_id: "T1", role: "content", member_id: "M1", backup_member_id: null }];
    let err1 = null;
    try {
        await P.applyToDb(mockClient({ assignments: rows, zeroRows: true }), p,
            { accountRole: "leader", memberId: "M9", eventId: "EV1" });
    } catch (e) { err1 = e; }
    check("RLS chan (0 dong) bao loi ro", Boolean(err1 && /RLS|quyền/.test(err1.message)), err1 && err1.message);
    let err2 = null;
    const client2 = mockClient({ assignments: rows, writeError: new Error("permission denied") });
    try {
        await P.applyToDb(client2, p, { accountRole: "leader", memberId: "M9", eventId: "EV1" });
    } catch (e) { err2 = e; }
    check("loi ghi nem ra nguyen van", Boolean(err2 && err2.message === "permission denied"));
    check("loi ghi chi thu dung mot lenh, khong ghi tiep", client2.writes.length === 1);
}

// --- 8. De xuat cu (phan cong da doi) bi chan truoc khi ghi
{
    const client = mockClient({
        assignments: [{ task_id: "T1", role: "content", member_id: "M3", backup_member_id: "M2" }]
    });
    const p = { kind: "SWAP_PERSON", task_id: "T1", actionable: true,
        change: { from: "M1", to: "M2", role: "content", assignment_exists: true } };
    let err = null;
    try { await P.applyToDb(client, p, { accountRole: "leader", memberId: "M9", eventId: "EV1" }); }
    catch (e) { err = e; }
    check("de xuat cu bi chan, khong ghi", Boolean(err && err.code === "PROPOSAL_STALE") && client.writes.length === 0);
}

// --- 9. Ap dung vao ban nhap: chi sua nhap, khong cham DB; stale bi chan
{
    const t = task("T1", { assignee: "M1", assignee_name: "Ten M1", backup: "M2", backup_name: "Ten M2" });
    const plan = { mode: "full", tasks: [t], members };
    const p = { kind: "SWAP_PERSON", task_id: "T1", actionable: true,
        change: { from: "M1", from_name: "Ten M1", to: "M2", to_name: "Ten M2" } };
    P.applyToDraft(plan, p);
    check("ap dung nhap doi chinh/du phong", t.assignee === "M2" && t.backup === "M1");
    let err = null;
    try { P.applyToDraft(plan, p); } catch (e) { err = e; }
    check("ap dung lai de xuat cu vao nhap bi chan", Boolean(err && err.code === "PROPOSAL_STALE"));
}

// --- 10. Rebalance giu task doing/locked/da co, chi de xuat task nhap
{
    const PS = new Date("2026-12-14T07:00:00+07:00");
    const busy = member("M1", ["content"], 0);
    const free = member("M2", ["content"], 0);
    const doing = task("D1", { status: "in_progress", assignee: "M1", assignee_name: "Ten M1",
        deadline: new Date("2026-12-16T22:00:00+07:00") });
    const locked = task("L1", { locked: true, assignee: "M1", assignee_name: "Ten M1",
        deadline: new Date("2026-12-16T22:00:00+07:00") });
    const existing = task("E1", { is_existing: true, status: "not_started",
        assignee: "M1", assignee_name: "Ten M1", deadline: new Date("2026-12-16T22:00:00+07:00") });
    const drafts = [1, 2, 3, 4].map(i => task(`N${i}`, {
        assignee: "M1", assignee_name: "Ten M1",
        deadline: new Date("2026-12-18T22:00:00+07:00")
    }));
    const plan = {
        mode: "add", members: [busy, free],
        event: { event_id: "EV1", plan_start: PS },
        tasks: [doing, locked, existing, ...drafts], suggestions: [], conflicts: []
    };
    const props = P.buildProposals(plan, E, { rebalance: true });
    const reb = props.filter(p => p.kind === "REBALANCE");
    check("rebalance co de xuat chuyen bot sang nguoi ranh",
        reb.length >= 1 && reb.every(p => p.change.to === "M2"), JSON.stringify(reb));
    check("rebalance khong dong task doing/locked/da co",
        reb.every(p => !["D1", "L1", "E1"].includes(p.task_id)));
    check("rebalance chi de xuat, chua doi phan cong goc",
        drafts.every(t => t.assignee === "M1") && doing.assignee === "M1");
    // Ap dung mot de xuat rebalance vao nhap
    const first = reb[0];
    P.applyToDraft(plan, first);
    const moved = plan.tasks.find(t => t.id === first.task_id);
    check("ap dung rebalance vao nhap doi dung task", moved.assignee === "M2");
}

// --- 11. SHIFT_ON_AIR: doi 1 ngay, han snap 22:00; ghi DB dung cot
{
    const t = task("T1", { is_live: true, assignee: "M1",
        on_air: new Date("2026-12-20T09:00:00+07:00"),
        deadline: new Date("2026-12-20T09:00:00+07:00") });
    const plan = { mode: "view", tasks: [t], members,
        suggestions: [{ type: "SHIFT_ON_AIR", task_id: "T1", detail: "x" }] };
    const props = P.buildProposals(plan, E, {});
    check("SHIFT_ON_AIR de xuat +1 ngay",
        props[0].actionable && props[0].change.to_on_air === "2026-12-21T02:00:00.000Z",
        JSON.stringify(props[0].change));
    const client = mockClient({});
    await P.applyToDb(client, props[0], { accountRole: "leader", memberId: "M9", eventId: "EV1" });
    check("SHIFT ghi tasks mot lenh, du cot ngay/gio",
        client.writes.length === 1 && client.writes[0].table === "tasks" &&
        client.writes[0].patch.on_air_date === "2026-12-21" &&
        client.writes[0].patch.package_deadline_at === props[0].change.to_deadline,
        JSON.stringify(client.writes));
    check("snap 22:00 dung", P.snapDeadline2200(new Date("2026-12-20T10:00:00+07:00")).toISOString()
        === "2026-12-20T15:00:00.000Z");
}

// --- 12. REBALANCE task chua co phan cong: chen dong moi dung dang savePlan
{
    const client = mockClient({ assignments: [] });
    const p = { kind: "REBALANCE", task_id: "T9", actionable: true,
        change: { from: null, to: "M2", role: "content", assignment_exists: false } };
    await P.applyToDb(client, p, { accountRole: "leader", memberId: "M9", eventId: "EV1" });
    check("gan moi chen task_assignments dung dang",
        client.writes.length === 1 && client.writes[0].op === "insert" &&
        client.writes[0].patch.member_id === "M2" &&
        client.writes[0].patch.assignment_state === "assigned",
        JSON.stringify(client.writes));
}

// --- 13. Quyen: bang vai tro
{
    check("canApply: leader tai khoan", P.canApplyProposals({ accountRole: "leader" }) === true);
    check("canApply: Truong nhom", P.canApplyProposals({ accountRole: "Trưởng nhóm" }) === true);
    check("canApply: leader su kien", P.canApplyProposals({ accountRole: "member", eventRole: "leader" }) === true);
    check("canApply: member thuong bi chan", P.canApplyProposals({ accountRole: "Thành viên", eventRole: "member" }) === false);
    check("canApply: khong vai bi chan", P.canApplyProposals({}) === false);
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
