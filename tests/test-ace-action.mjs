// Test ace_action normalization + validation against the real functions in _ace.js.
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../api/_ace.js", import.meta.url), "utf8");
const start = src.indexOf("const TASK_STATUSES");
const end = src.indexOf("// Chọn sự kiện hiện tại");
if (start < 0 || end < 0) throw new Error("slice markers not found");
const slice = src.slice(start, end);
const { extractAceAction, validateAceAction } = new Function(
  slice + "\nreturn { extractAceAction, validateAceAction };"
)();

const leaderCtx = {
  isLeader: true,
  memberId: "MEM_LEADER",
  tasks: [{ task_id: "T_49ae076fc0", assignees: ["MEM_LEADER"] }],
  memberIds: new Set(["MEM_LEADER", "MEM_2"]),
  eventId: "EVT_1"
};
const memberCtx = {
  isLeader: false,
  memberId: "MEM_2",
  tasks: [{ task_id: "T_49ae076fc0", assignees: ["MEM_2"] }],
  memberIds: new Set(["MEM_LEADER", "MEM_2"]),
  eventId: "EVT_1"
};

let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("PASS:", name); }
  else { fail++; console.log("FAIL:", name, extra); }
}
function run(reply, ctx) {
  const ex = extractAceAction(reply);
  if (ex.error) return { outcome: "parse_error", ex };
  if (!ex.action) return { outcome: "none", ex };
  const v = validateAceAction(ex.action, ctx);
  return { outcome: v.ok ? "valid" : "invalid", v, ex };
}

// 1. The exact live failure payload (2026-12-03 21:07 trace 1ff1de1e)
const liveReply = 'Đang cập nhật tiến độ của task **"Liên hệ, xác nhận diễn giả"** lên 50%.\n\n```ace_action\n{\n  "update_progress": {\n    "task_id": "T_49ae076fc0",\n    "progress": 50\n  }\n}\n```';
let r = run(liveReply, leaderCtx);
check("live nested payload validates", r.outcome === "valid", JSON.stringify(r.v || r.ex));
check("live payload action shape", r.v?.action?.type === "update_progress" && r.v?.action?.progress === 50 && r.v?.action?.task_id === "T_49ae076fc0");
check("reply text cleaned of block", !r.ex.reply.includes("ace_action") && r.ex.reply.includes("50%"));

// 2. Canonical flat shape still works
r = run('```ace_action\n{"type":"update_progress","task_id":"T_49ae076fc0","progress":50}\n```', leaderCtx);
check("canonical flat shape validates", r.outcome === "valid", JSON.stringify(r.v));

// 3. "action" alias field
r = run('```ace_action\n{"action":"update_status","task_id":"T_49ae076fc0","status":"in_progress"}\n```', leaderCtx);
check("action-alias shape validates", r.outcome === "valid" && r.v.action.type === "update_status", JSON.stringify(r.v));

// 4. Unknown nested type stays invalid
r = run('```ace_action\n{"fly_to_moon":{"task_id":"T_49ae076fc0"}}\n```', leaderCtx);
check("unknown nested type invalid", r.outcome === "invalid", JSON.stringify(r.v));

// 5. Normalization does not bypass task lookup
r = run('```ace_action\n{"update_progress":{"task_id":"T_khong_co","progress":50}}\n```', leaderCtx);
check("nested unknown task invalid", r.outcome === "invalid", JSON.stringify(r.v));

// 6. Permissions preserved: member cannot set % progress
r = run(liveReply, memberCtx);
check("member progress still blocked", r.outcome === "invalid", JSON.stringify(r.v));

// 7. Member can update own status via nested shape
r = run('```ace_action\n{"update_status":{"task_id":"T_49ae076fc0","status":"pending_review"}}\n```', memberCtx);
check("member own status via nested validates", r.outcome === "valid", JSON.stringify(r.v));

// 8. Nested create_task as leader
r = run('```ace_action\n{"create_task":{"title":"Bài recap","deadline_date":"2026-12-10"}}\n```', leaderCtx);
check("nested create_task validates", r.outcome === "valid" && r.v.action.event_id === "EVT_1", JSON.stringify(r.v));

// 9. No block -> none
r = run("Tuần này không có task nào đến hạn.", leaderCtx);
check("no block -> none", r.outcome === "none");

// 10. Broken JSON -> parse_error
r = run('```ace_action\n{"update_progress": oops}\n```', leaderCtx);
check("broken JSON -> parse_error", r.outcome === "parse_error");

// 11. Ambiguous multi-key nested stays invalid (conservative)
r = run('```ace_action\n{"update_progress":{"task_id":"T_49ae076fc0","progress":50},"note":"x"}\n```', leaderCtx);
check("multi-key nested stays invalid", r.outcome === "invalid", JSON.stringify(r.v));

// 12. Nested complete_task as member stays leader-only
r = run('```ace_action\n{"complete_task":{"task_id":"T_49ae076fc0"}}\n```', memberCtx);
check("member complete_task blocked", r.outcome === "invalid", JSON.stringify(r.v));

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
