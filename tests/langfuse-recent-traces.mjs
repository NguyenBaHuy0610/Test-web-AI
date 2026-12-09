// List recent ACE traces with actionOutcome + latency (metadata only, no keys printed).
import { readFileSync } from "node:fs";

const env = readFileSync(new URL("../.env", import.meta.url), "utf8");
const get = k => (env.match(new RegExp(`^${k}=(.*)$`, "m")) || [])[1]?.trim();
const pk = get("LANGFUSE_PUBLIC_KEY"), sk = get("LANGFUSE_SECRET_KEY");
if (!pk || !sk) { console.log("missing langfuse keys"); process.exit(1); }
const auth = "Basic " + Buffer.from(`${pk}:${sk}`).toString("base64");
const base = get("LANGFUSE_BASE_URL") || "https://cloud.langfuse.com";

const from = process.argv[2] || "2026-12-03T14:30:00.000Z";
const url = `${base}/api/public/v2/observations?fromStartTime=${encodeURIComponent(from)}&fields=core,basic,io,metadata,usage&limit=100`;
const res = await fetch(url, { headers: { Authorization: auth } });
console.log("HTTP", res.status);
const data = await res.json();
const obs = data.data || [];
const spans = obs.filter(o => o.type === "SPAN" && (o.name === "ace-chat" || o.name === "timeline-chat"));
spans.sort((a, b) => new Date(a.startTime) - new Date(b.startTime));
for (const s of spans) {
  const dur = s.endTime ? ((new Date(s.endTime) - new Date(s.startTime)) / 1000).toFixed(1) : "?";
  const m = s.metadata || {};
  console.log(`\n=== ${s.name} trace=${s.traceId?.slice(0, 8)} start=${s.startTime} dur=${dur}s provider=${m.provider} model=${m.model} actionOutcome=${m.actionOutcome} actionType=${m.actionType || "-"}`);
  const input = typeof s.input === "string" ? s.input : JSON.stringify(s.input || "");
  const output = typeof s.output === "string" ? s.output : JSON.stringify(s.output || "");
  console.log("INPUT:", input.slice(0, 300).replace(/\s+/g, " "));
  console.log("OUTPUT:", output.slice(0, 400).replace(/\s+/g, " "));
  const gens = obs.filter(o => o.traceId === s.traceId && o.type === "GENERATION");
  for (const g of gens) {
    const gd = g.endTime ? ((new Date(g.endTime) - new Date(g.startTime)) / 1000).toFixed(1) : "?";
    console.log(`  GEN ${g.name} model=${g.model} dur=${gd}s usage=${JSON.stringify(g.usage || {})} status=${g.statusMessage || "ok"}`);
  }
}
console.log(`\nTotal ace/timeline spans since ${from}: ${spans.length}`);
