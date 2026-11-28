module.exports = (req, res) => {
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");

  // API key AI (Gemini/Groq) chỉ nằm ở server và được dùng qua /api/ace-chat, /api/timeline-chat.
  // Không đưa key ra trình duyệt.
  const body = "window.APP_CONFIG = {};";
  if (typeof res.status === "function") {
    if (typeof res.send === "function") {
      res.status(200).send(body);
    } else {
      res.status(200).end(body);
    }
  } else {
    res.writeHead(200);
    res.end(body);
  }
};
