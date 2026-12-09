import { readFileSync } from "node:fs";
const r = JSON.parse(readFileSync(new URL("../evals/results.json", import.meta.url), "utf8"));
for (const x of r.results.results) {
  let o = {};
  try { o = JSON.parse(x.response.output); } catch (e) {}
  console.log((x.success ? "PASS" : "FAIL"), "|", x.testCase.description, "| status", o.status, "| action", JSON.stringify(o.action), "| reply:", String(o.reply || "").slice(0, 90).replace(/\n/g, " "));
}
