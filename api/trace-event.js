// Vercel Serverless Function: POST /api/trace-event (ghi nhận kết quả lưu
// kế hoạch timeline vào Langfuse; xem handleTraceEvent trong _ace.js)
const { handleTraceEvent } = require("./_ace");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (e) { body = null; }
  }

  const result = await handleTraceEvent({
    authHeader: req.headers.authorization,
    body,
    env: process.env
  });
  res.status(result.status).json(result.body);
};
