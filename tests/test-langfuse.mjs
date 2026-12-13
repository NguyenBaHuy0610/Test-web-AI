// Kiểm thử tích hợp Langfuse cho _ace.js: giả lập Supabase + Gemini/Groq,
// máy chủ Langfuse giả nhận OTLP thật từ SDK. Chạy: node test-langfuse.mjs <scenario>
import http from "node:http";
import zlib from "node:zlib";

const scenario = process.argv[2] || "main";

// --- Máy chủ Langfuse giả ---
const otlpRequests = [];
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    otlpRequests.push({
      url: req.url,
      auth: req.headers.authorization || "",
      headers: req.headers,
      body: (req.headers["content-encoding"] === "gzip" ? zlib.gunzipSync(Buffer.concat(chunks)) : Buffer.concat(chunks)).toString("utf8"),
    });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

// --- Môi trường ---
process.env.SUPABASE_URL = "https://sb.test";
process.env.SUPABASE_KEY = "sb-test-key";
process.env.GEMINI_API_KEY = "test-gemini-key";
process.env.GROQ_API_KEY = "test-groq-key";
if (scenario !== "disabled" && scenario !== "localenv") {
  process.env.LANGFUSE_PUBLIC_KEY = "pk-lf-test";
  process.env.LANGFUSE_SECRET_KEY = "sk-lf-test-secret";
  process.env.LANGFUSE_BASE_URL = `http://127.0.0.1:${port}`;
}
if (scenario === "timeout") { process.env.AI_FETCH_TIMEOUT_MS = "150"; process.env.ACE_GEMINI_FIRST_TIMEOUT_MS = "150"; process.env.ACE_GEMINI_REST_TIMEOUT_MS = "150"; }

// --- Giả lập fetch cho Supabase/Gemini/Groq (OTLP dùng http thật, không qua fetch) ---
const realFetch = globalThis.fetch;
let geminiMode = "success";
let groqMode = "success";
globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  const json = (status, obj) =>
    new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
  if (u.includes("/auth/v1/user")) {
    const token = String(options.headers?.Authorization || "").replace("Bearer ", "");
    return json(200, { id: token || "user-1", app_metadata: {} });
  }
  if (u.includes("team_members")) return json(200, [{ member_id: "M1", account_role: "leader" }]);
  if (u.includes("events?")) return json(200, [
    { event_id: "EVT_OLD", event_label: "Sự kiện cũ", status: "draft", is_completed: true, n_tasks: 1, first_on_air_date: "2026-11-01", last_on_air_date: "2026-11-02" },
    { event_id: "EVT1", event_label: "Sự kiện test", status: "draft", is_completed: false, n_tasks: 1, first_on_air_date: "2026-11-28", last_on_air_date: "2026-12-01" },
    { event_id: "EVT2", event_label: "Sự kiện sắp tới", status: "draft", is_completed: false, n_tasks: 1, first_on_air_date: "2026-12-20", last_on_air_date: "2026-12-21" },
  ]);
  if (u.includes("tasks?")) {
    if (u.includes("event_id=eq.EVT2")) return json(200, [{ task_id: "T_2", task_no: 1, task_title: "Poster", status: "in_progress", progress: 0 }]);
    return json(200, [{ task_id: "T_1", task_no: 1, task_title: "Banner", status: "in_progress", progress: 10 }]);
  }
  if (u.includes("task_assignments")) return json(200, [{ task_id: "T_1", member_id: "M1", assignment_state: "assigned", role: "designer" }]);
  if (u.includes("members?")) return json(200, [{ member_id: "M1", member_label: "Anh" }]);
  if (u.includes("generativelanguage.googleapis.com")) {
    if (geminiMode === "hang") {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, 5000);
        options.signal?.addEventListener("abort", () => { clearTimeout(t); reject(options.signal.reason || new Error("aborted")); });
      });
      return json(200, {});
    }
    if (geminiMode === "down") {
      return json(503, { error: { message: "This model is currently experiencing high demand." } });
    }
    return json(200, {
      candidates: [{ content: { parts: [{ text: "Đã ghi nhận, tôi sẽ cập nhật tiến độ task Banner lên 50%.\n```ace_action\n{\"type\":\"update_progress\",\"task_id\":\"T_1\",\"progress\":50}\n```" }] } }],
      usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 40, totalTokenCount: 160 },
    });
  }
  if (u.includes("api.groq.com")) {
    if (groqMode === "down") {
      return json(503, { error: { message: "Groq unavailable" } });
    }
    const payload = JSON.parse(options.body || "{}");
    const sysText = (payload.messages || []).map((m) => m.content || "").join(" ");
    const content = sysText.includes("Bạn là trợ lý lập timeline.")
      ? "Đã lập timeline cho sự kiện.\n```timeline_data\n{\"mode\":\"create\",\"plan_start\":\"2026-12-04 07:00:00\",\"event_start\":\"2026-12-10 09:00:00\",\"event_end\":\"2026-12-10 17:00:00\",\"tasks\":[{\"id\":\"t1\",\"name\":\"Banner\",\"duration\":24,\"roles\":[\"design\"],\"depends_on\":[],\"complexity\":1,\"start\":\"creation\",\"on_air\":\"2026-12-09 09:00:00\"},{\"id\":\"t2\",\"name\":\"Bài recap\",\"duration\":12,\"roles\":[\"content\"],\"depends_on\":[\"t1\"],\"complexity\":2,\"start\":\"event\"}]}\n```"
      : "Đã ghi nhận, tôi sẽ cập nhật tiến độ task Banner lên 50%.\n```ace_action\n{\"type\":\"update_progress\",\"task_id\":\"T_1\",\"progress\":50}\n```";
    return json(200, {
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 200, completion_tokens: 80, total_tokens: 280 },
    });
  }
  return realFetch(url, options);
};

const { createRequire } = await import("node:module");
const require = createRequire(import.meta.url);
const { handleAceChat, handleTimelineChat, handleTraceEvent } = require("../api/_ace.js");

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log("PASS", name); }
  else { failed++; console.log("FAIL", name); }
}
const otlpBody = () => otlpRequests.map((r) => r.body).join("");
const expectedAuth = "Basic " + Buffer.from("pk-lf-test:sk-lf-test-secret").toString("base64");

if (scenario === "main") {
  // 1. ACE: Groq đi trước thành công + ace_action hợp lệ (2026-12-13)
  const r1 = await handleAceChat({
    authHeader: "Bearer user-1",
    body: { messages: [{ role: "user", content: "Cập nhật task Banner lên 50%" }], context: { name: "Anh", role: "leader", page: "dashboard" } },
    env: process.env,
  });
  check("ACE 200", r1.status === 200);
  check("ACE action valid update_progress 50", r1.body.action?.type === "update_progress" && r1.body.action?.progress === 50);
  check("OTLP có request", otlpRequests.length > 0);
  check("OTLP đúng auth", otlpRequests.every((r) => r.auth === expectedAuth));
  check("OTLP chứa trace ace-chat", otlpBody().includes("ace-chat"));
  check("OTLP chứa model Groq openai/gpt-oss-120b", otlpBody().includes("openai/gpt-oss-120b"));
  check("OTLP không chứa attempt Gemini khi Groq thành công", !otlpBody().includes("gemini-3.8-flash"));
  check("OTLP chứa actionType update_progress", otlpBody().includes("update_progress"));
  check("OTLP chứa usage input=200 output=80", otlpBody().includes("200") && otlpBody().includes("80"));
  check("OTLP chứa actionOutcome valid", otlpBody().includes("valid"));
  check("OTLP không chứa secret key Langfuse", !otlpBody().includes("sk-lf-test-secret"));
  check("OTLP không chứa Gemini key", !otlpBody().includes("test-gemini-key"));

  // 1b. Sự kiện draft (DB không có status active) vẫn được chọn; context.eventId
  // trỏ sang EVT2 thì task T_1 của EVT1 không còn hợp lệ nữa.
  const r1b = await handleAceChat({
    authHeader: "Bearer user-1",
    body: { messages: [{ role: "user", content: "Cập nhật task Banner lên 50%" }], context: { name: "Anh", role: "leader", page: "dashboard", eventId: "EVT2" } },
    env: process.env,
  });
  check("ACE theo sự kiện đang chọn EVT2: action T_1 bị từ chối", r1b.status === 200 && r1b.body.action === null && r1b.body.reply.includes("Không thực hiện được"));

  // 2. ACE: Groq sập -> Gemini dự phòng
  groqMode = "down";
  geminiMode = "success";
  const before = otlpRequests.length;
  const r2 = await handleAceChat({
    authHeader: "Bearer user-2",
    body: { messages: [{ role: "user", content: "Xin chào ACE" }], context: {} },
    env: process.env,
  });
  check("ACE fallback Gemini 200", r2.status === 200 && r2.body.action?.type === "update_progress");
  const newBody = otlpRequests.slice(before).map((r) => r.body).join("");
  check("OTLP fallback chứa lần thử Groq lỗi", newBody.includes("openai/gpt-oss-120b"));
  check("OTLP fallback chứa model Gemini dự phòng", newBody.includes("gemini-3.8-flash"));

  // 3. Timeline: Groq chính
  groqMode = "success";
  geminiMode = "success";
  const r3 = await handleTimelineChat({
    authHeader: "Bearer user-3",
    body: { system: "Bạn là trợ lý lập timeline.", messages: [{ role: "user", content: "Lập timeline cho sự kiện" }], context: { conversationId: "conv_test123" } },
    env: process.env,
  });
  check("Timeline 200 provider groq", r3.status === 200 && r3.body.provider === "groq");
  check("OTLP chứa trace timeline-chat", otlpBody().includes("timeline-chat"));
  check("OTLP timelineOutcome valid + taskCount 2", otlpBody().includes("timelineOutcome") && otlpBody().includes("valid") && otlpBody().includes("taskCount"));
  check("OTLP timeline gắn session conv_test123", otlpBody().includes("conv_test123"));

  // 4. Trace-event: frontend báo đã lưu kế hoạch
  const r4 = await handleTraceEvent({
    authHeader: "Bearer user-3",
    body: { event: "plan_saved", conversationId: "conv_test123", eventId: "EVT1", tasksSaved: 2, assigned: 2, unassigned: 0, assignmentError: false },
    env: process.env,
  });
  check("Trace-event plan_saved 200", r4.status === 200 && r4.body.ok === true);
  check("OTLP chứa trace plan-saved + tasksSaved", otlpBody().includes("plan-saved") && otlpBody().includes("tasksSaved"));
  const r4b = await handleTraceEvent({
    authHeader: "Bearer user-3",
    body: { event: "unknown_event" },
    env: process.env,
  });
  check("Trace-event lạ bị từ chối 400", r4b.status === 400);
}

if (scenario === "disabled") {
  const r = await handleAceChat({
    authHeader: "Bearer user-9",
    body: { messages: [{ role: "user", content: "Xin chào" }], context: {} },
    env: process.env,
  });
  check("Không key Langfuse: ACE vẫn 200", r.status === 200);
  check("Không key Langfuse: không gửi OTLP", otlpRequests.length === 0);
}


if (scenario === "localenv") {
  const envObj = {
    ...process.env,
    LANGFUSE_PUBLIC_KEY: "pk-lf-test",
    LANGFUSE_SECRET_KEY: "sk-lf-test-secret",
    LANGFUSE_BASE_URL: `http://127.0.0.1:${port}`,
  };
  const r = await handleAceChat({
    authHeader: "Bearer user-11",
    body: { messages: [{ role: "user", content: "Xin chào" }], context: {} },
    env: envObj,
  });
  check("Key chỉ trong env object (server local): ACE 200", r.status === 200);
  check("Key chỉ trong env object: OTLP được gửi", otlpRequests.length > 0);
}

if (scenario === "timeout") {
  // Groq sập, Gemini dự phòng treo: trần attempt phải cắt và ACE trả 503
  // trong thời gian hữu hạn thay vì treo theo Gemini.
  groqMode = "down";
  geminiMode = "hang";
  const started = Date.now();
  const r = await handleAceChat({
    authHeader: "Bearer user-10",
    body: { messages: [{ role: "user", content: "Xin chào" }], context: {} },
    env: process.env,
  });
  const elapsed = Date.now() - started;
  check("Groq sập + Gemini treo: ACE trả 503 sau trần attempt", r.status === 503);
  check(`Gemini treo: tổng thời gian < 4000ms (thực tế ${elapsed}ms)`, elapsed < 4000);
}

if (process.env.DEBUG_OTLP) { for (const r of otlpRequests.slice(0,2)) { console.log("URL",r.url); console.log("HEADERS",JSON.stringify(r.headers)); console.log("BODY_HEAD", JSON.stringify(r.body.slice(0,300))); } }
server.close();
console.log(`\nKết quả [${scenario}]: ${passed} pass, ${failed} fail`);
process.exit(failed ? 1 : 0);
