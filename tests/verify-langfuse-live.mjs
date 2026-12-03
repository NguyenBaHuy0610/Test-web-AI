// Kiểm chứng Langfuse thật: nạp key từ .env trên máy, giả lập Supabase/Gemini,
// gọi handleAceChat một lần rồi hỏi API Langfuse xem trace đã tới chưa.
// Không in giá trị key nào. Chạy: node tests/verify-langfuse-live.mjs
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const env = {};
for (const line of readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
if (!env.LANGFUSE_PUBLIC_KEY?.startsWith("pk-lf-") || !env.LANGFUSE_SECRET_KEY?.startsWith("sk-lf-")) {
  console.log("FAIL: .env thiếu LANGFUSE_PUBLIC_KEY/LANGFUSE_SECRET_KEY hợp lệ");
  process.exit(1);
}
console.log("PASS: .env có đủ 2 key Langfuse đúng định dạng");

const sessionId = "verify-" + new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  const json = (status, obj) =>
    new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
  if (u.includes("/auth/v1/user")) return json(200, { id: "verify-user", app_metadata: {} });
  if (u.includes("team_members")) return json(200, [{ member_id: "M1", account_role: "leader" }]);
  if (u.includes("events?")) return json(200, [{ event_id: "EVT1", event_label: "Kiểm chứng Langfuse", status: "active", is_completed: false, n_tasks: 1 }]);
  if (u.includes("tasks?")) return json(200, [{ task_id: "T_1", task_no: 1, task_title: "Banner", status: "in_progress", progress: 10 }]);
  if (u.includes("task_assignments")) return json(200, [{ task_id: "T_1", member_id: "M1", assignment_state: "assigned", role: "designer" }]);
  if (u.includes("members?")) return json(200, [{ member_id: "M1", member_label: "Anh" }]);
  if (u.includes("generativelanguage.googleapis.com")) {
    return json(200, {
      candidates: [{ content: { parts: [{ text: "Trace kiểm chứng Langfuse: ACE đang hoạt động." }] } }],
      usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 12, totalTokenCount: 62 },
    });
  }
  return realFetch(url, options);
};

const require = createRequire(import.meta.url);
const { handleAceChat } = require("../api/_ace.js");
const result = await handleAceChat({
  authHeader: "Bearer verify-token",
  body: {
    messages: [{ role: "user", content: "Kiểm chứng Langfuse: tuần này việc nào sắp đến hạn?" }],
    context: { name: "Anh", role: "leader", page: "dashboard", conversationId: sessionId },
  },
  env: { ...env, SUPABASE_URL: "https://sb.test" },
});
console.log(result.status === 200 ? "PASS: handleAceChat trả 200" : `FAIL: handleAceChat trả ${result.status}`);
if (result.status !== 200) process.exit(1);

// Hỏi Langfuse xem trace đã tới chưa (tối đa 40 giây).
// Lưu ý: GET /api/public/traces là API v3 đã bị gỡ (410); dùng v2 observations.
const base = (env.LANGFUSE_BASE_URL || "https://cloud.langfuse.com").replace(/\/+$/, "");
const auth = "Basic " + Buffer.from(`${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`).toString("base64");
let found = null;
for (let attempt = 0; attempt < 8 && !found; attempt++) {
  await new Promise((r) => setTimeout(r, 5000));
  try {
    const res = await realFetch(`${base}/api/public/v2/observations?limit=20`, {
      headers: { Authorization: auth },
    });
    if (res.ok) {
      const data = await res.json();
      found = (data.data || []).find((o) => o.sessionId === sessionId && o.name === "ace-chat") || null;
    } else {
      console.log(`Langfuse API trả ${res.status} khi tra trace (lần ${attempt + 1})`);
    }
  } catch (error) {
    console.log("Lỗi tra trace:", error.message);
  }
}
if (found) {
  console.log(`PASS: trace đã tới Langfuse (traceId=${found.traceId}, thời gian=${found.startTime})`);
  process.exit(0);
}
console.log("FAIL: chưa thấy trace trên Langfuse sau 40 giây");
process.exit(1);
