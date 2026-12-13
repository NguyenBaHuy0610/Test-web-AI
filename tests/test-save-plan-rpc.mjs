// Test payload RPC giao dich aecpt_save_plan (giai doan 2 phan tich AI).
// Chay: node tests/test-save-plan-rpc.mjs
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

const eventPayload = {
    event_id: "EVT_99", event_label: "TechSpark", event_category: "event",
    category_note: "note", n_tasks: 2, first_on_air_date: "2026-12-20",
    last_on_air_date: "2026-12-20", workspace_id: "WS_SHOULD_NOT_LEAK",
    status: "draft", package: "advanced", color: "#f0a"
};
const taskInserts = [
    { task_id: "T201", task_no: 201, event_id: "EVT_99", task_title: "Banner",
      task_type: "Media", submission_label: "1. Banner", description: "d1",
      on_air_date: "2026-12-20", on_air_time: "09:00:00", on_air_at: "2026-12-20T02:00:00Z",
      package_deadline_date: "2026-12-19", package_deadline_time: "22:00:00",
      package_deadline_at: "2026-12-19T15:00:00Z", status: "not_started", progress: 0 },
    { task_id: "T202", task_no: 202, event_id: "EVT_99", task_title: "Caption",
      task_type: "OnPage", submission_label: "2. Caption", description: "d2",
      on_air_date: null, on_air_time: null, on_air_at: null,
      package_deadline_date: "2026-12-18", package_deadline_time: "22:00:00",
      package_deadline_at: null, status: "not_started", progress: 0 }
];
const assignmentInserts = [
    { task_id: "T201", role: "design", member_id: "M_A", backup_member_id: "M_B",
      assignment_state: "assigned", is_done: false }
];

const payload = E.buildSavePlanPayload(eventPayload, taskInserts, assignmentInserts);
check("event fields kept", payload.event.event_id === "EVT_99" && payload.event.package === "advanced");
check("workspace_id not sent (DB derives)", !("workspace_id" in payload.event));
check("tasks count", payload.tasks.length === 2);
check("no client task_id/task_no (DB generates)",
    payload.tasks.every(t => !("task_id" in t) && !("task_no" in t)));
check("assignment attached with backup",
    payload.tasks[0].assignment.member_id === "M_A" &&
    payload.tasks[0].assignment.backup_member_id === "M_B" &&
    payload.tasks[0].assignment.role === "design");
check("unassigned task has null assignment", payload.tasks[1].assignment === null);
check("deadline fields kept", payload.tasks[0].package_deadline_time === "22:00:00");

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
