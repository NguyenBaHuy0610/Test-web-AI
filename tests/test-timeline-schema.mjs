// Test validate schema timeline_data phia server (giai doan 3 phan tich AI).
// Chay: node tests/test-timeline-schema.mjs
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../api/_ace.js", import.meta.url), "utf8");
const start = src.indexOf("const TIMELINE_ROLES");
const end = src.indexOf("async function handleTimelineChat");
if (start < 0 || end < 0) throw new Error("slice markers not found");
const { validateTimelineData, analyzeTimelineReply } = new Function(
  src.slice(start, end) + "\nreturn { validateTimelineData, analyzeTimelineReply };"
)();

let pass = 0, fail = 0;
const check = (name, cond, extra = "") => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
const task = (id, extra = {}) => ({
  id, name: `Task ${id}`, duration: 2, roles: ["content"], depends_on: [], ...extra
});

check("valid plan", validateTimelineData({
  event_label: "X", package: "standard",
  tasks: [task("T1"), task("T2", { depends_on: ["T1"], roles: ["design"] })]
}).length === 0);
check("duplicate id blocked",
  validateTimelineData({ tasks: [task("T1"), task("T1")] }).some(e => e.includes("trùng")));
check("negative duration blocked",
  validateTimelineData({ tasks: [task("T1", { duration: -1 })] }).length > 0);
check("zero duration blocked",
  validateTimelineData({ tasks: [task("T1", { duration: 0 })] }).length > 0);
check("missing name blocked",
  validateTimelineData({ tasks: [task("T1", { name: "  " })] }).length > 0);
check("bad role blocked",
  validateTimelineData({ tasks: [task("T1", { roles: ["technician"] })] }).length > 0);
check("self dependency blocked",
  validateTimelineData({ tasks: [task("T1", { depends_on: ["T1"] })] }).length > 0);
check("cycle blocked", validateTimelineData({
  tasks: [task("T1", { depends_on: ["T2"] }), task("T2", { depends_on: ["T1"] })]
}).some(e => e.includes("vòng")));
check("external dep allowed (add mode)",
  validateTimelineData({ mode: "add", tasks: [task("N1", { depends_on: ["T_abc123"] })] }).length === 0);
check("empty tasks blocked", validateTimelineData({ tasks: [] }).length > 0);
check("bad date blocked",
  validateTimelineData({ tasks: [task("T1", { on_air: "khong-phai-ngay" })] }).length > 0);
check("delete mode valid",
  validateTimelineData({ mode: "delete", delete: ["T3"] }).length === 0);
check("delete mode empty blocked",
  validateTimelineData({ mode: "delete", delete: [] }).length > 0);
check("view mode valid without tasks",
  validateTimelineData({ mode: "view" }).length === 0);

const good = analyzeTimelineReply(
  "Ke hoach:\n```timeline_data\n" +
  JSON.stringify({ tasks: [task("T1")] }) + "\n```");
check("analyze valid outcome", good.timelineOutcome === "valid" && good.taskCount === 1);
const badPlan = analyzeTimelineReply(
  "Ke hoach:\n```timeline_data\n" +
  JSON.stringify({ tasks: [task("T1", { duration: -5 })] }) + "\n```");
check("analyze invalid_schema outcome",
  badPlan.timelineOutcome === "invalid_schema" && badPlan.timelineSchemaErrorCount > 0);
const noJson = analyzeTimelineReply("Chi la van ban thuong");
check("analyze none outcome", noJson.timelineOutcome === "none");

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
