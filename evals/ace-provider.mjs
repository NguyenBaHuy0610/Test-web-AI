// Promptfoo custom provider cho ACE + timeline: gọi thẳng handler thật trong
// api/_ace.js với Supabase giả lập (dữ liệu cố định, ngày tính theo hôm nay
// giờ Việt Nam) và Gemini/Groq THẬT (key đọc từ ../.env, không in ra).
// Mỗi ca kiểm thử truyền vars: kind ("ace"|"timeline"), token
// ("leader-token"|"member-token"), messages (JSON), system (timeline).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const env = {};
try {
  for (const line of readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch (e) { /* CI không có .env: dùng process.env */ }
Object.assign(env, Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(GEMINI|GROQ|LANGFUSE|ACE_|AI_)/.test(k))));
env.SUPABASE_URL = "https://sb.test";
env.SUPABASE_KEY = "sb-test-key";
// Eval không ghi trace vào Langfuse thật trừ khi được bật rõ ràng.
if (!process.env.EVAL_TRACE_LANGFUSE) { delete env.LANGFUSE_PUBLIC_KEY; delete env.LANGFUSE_SECRET_KEY; }

// Ngày hôm nay theo giờ Việt Nam, định dạng YYYY-MM-DD
const vnDate = (offsetDays) => {
  const now = new Date(Date.now() + 7 * 3600 * 1000 + offsetDays * 86400 * 1000);
  return now.toISOString().slice(0, 10);
};

const TASKS = [
  { task_id: "T_1", task_no: 1, task_title: "Banner", description: "", status: "in_progress", progress: 10, package_deadline_date: vnDate(2), package_deadline_time: "22:00", on_air_date: vnDate(3), post_done: false },
  { task_id: "T_2", task_no: 2, task_title: "Poster", description: "", status: "in_progress", progress: 0, package_deadline_date: vnDate(4), package_deadline_time: "22:00", on_air_date: vnDate(5), post_done: false },
  { task_id: "T_3", task_no: 3, task_title: "Bài recap", description: "", status: "in_progress", progress: 30, package_deadline_date: vnDate(1), package_deadline_time: "22:00", on_air_date: vnDate(2), post_done: false },
];
const ASSIGNMENTS = [
  { task_id: "T_1", member_id: "M1", assignment_state: "assigned", role: "designer" },
  { task_id: "T_2", member_id: "M2", assignment_state: "assigned", role: "designer" },
  { task_id: "T_3", member_id: "M1", assignment_state: "assigned", role: "content" },
];
const MEMBERS = [
  { member_id: "M1", member_label: "Anh", roles: ["content", "design"] },
  { member_id: "M2", member_label: "Bình", roles: ["design"] },
];

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
  if (u.includes("/auth/v1/user")) {
    const token = String(options.headers?.Authorization || "").replace("Bearer ", "");
    return json(200, { id: token === "member-token" ? "user-member" : "user-leader", app_metadata: {} });
  }
  if (u.includes("team_members")) {
    const token = String(options.headers?.Authorization || "");
    return json(200, token.includes("member-token")
      ? [{ member_id: "M2", account_role: "member" }]
      : [{ member_id: "M1", account_role: "leader" }]);
  }
  if (u.includes("events?")) return json(200, [
    { event_id: "EVT1", event_label: "Workshop ôn tập", status: "draft", is_completed: false, n_tasks: 3, first_on_air_date: vnDate(-2), last_on_air_date: vnDate(5), event_start: `${vnDate(4)}T09:00:00+07:00`, event_end: `${vnDate(5)}T17:00:00+07:00` },
  ]);
  if (u.includes("tasks?")) return json(200, TASKS);
  if (u.includes("task_assignments")) return json(200, ASSIGNMENTS);
  if (u.includes("members?")) return json(200, MEMBERS);
  if (u.includes("task_dependencies")) return json(200, []);
  if (u.includes("sb.test")) return json(200, []);
  return realFetch(url, options);
};

const require = createRequire(import.meta.url);
const { handleAceChat, handleTimelineChat } = require("../api/_ace.js");

export default class AceProvider {
  id() { return "ace-local"; }
  async callApi(prompt, context) {
    const vars = context?.vars || {};
    const messages = typeof vars.messages === "string" ? JSON.parse(vars.messages) : vars.messages;
    const token = vars.token || "leader-token";
    let result;
    if (vars.kind === "timeline") {
      result = await handleTimelineChat({
        authHeader: `Bearer ${token}`,
        body: { system: vars.system, messages },
        env,
      });
    } else {
      result = await handleAceChat({
        authHeader: `Bearer ${token}`,
        body: { messages, context: { name: token === "member-token" ? "Bình" : "Anh", page: "dashboard" } },
        env,
      });
    }
    // 503 thường là giới hạn tốc độ phía nhà cung cấp khi chạy eval dồn dập:
    // thử lại một lần sau 6 giây (chỉ trong eval, không đổi hành vi sản phẩm).
    if (result.status === 503) {
      await new Promise((r) => setTimeout(r, 6000));
      if (vars.kind === "timeline") {
        result = await handleTimelineChat({ authHeader: `Bearer ${token}`, body: { system: vars.system, messages }, env });
      } else {
        result = await handleAceChat({ authHeader: `Bearer ${token}`, body: { messages, context: { name: token === "member-token" ? "Bình" : "Anh", page: "dashboard" } }, env });
      }
    }
    return { output: JSON.stringify({ status: result.status, reply: result.body?.reply || "", action: result.body?.action || null, provider: result.body?.provider || null }) };
  }
}
