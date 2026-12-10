const { PALETTE, isValidColor, colorFor, suggest } = require("../frontend/js/event-colors.js");

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log("FAIL:", name); }
}

check("valid hex", isValidColor("#e11d48") && isValidColor("#E11D48"));
check("invalid hex", !isValidColor("red") && !isValidColor("#12345") && !isValidColor(null));
check("stored color wins", colorFor({ event_id: "EVT_01", color: "#10B981" }) === "#10b981");
check("fallback deterministic", colorFor({ event_id: "EVT_42" }) === colorFor({ event_id: "EVT_42" }));
check("fallback in palette", PALETTE.includes(colorFor({ event_id: "EVT_99", color: "bad" })));
check("bare id", PALETTE.includes(colorFor("EVT_07")));
check("suggest skips used", suggest(["#e11d48", "#f59e0b"]) === "#10b981");
check("suggest case-insensitive", suggest(["#E11D48"]) === "#f59e0b");
check("suggest wraps when all used", PALETTE.includes(suggest(PALETTE)));
check("suggest empty", suggest([]) === PALETTE[0]);
check("suggest ignores junk", suggest(["nope", null]) === PALETTE[0]);

console.log(`event-colors: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
