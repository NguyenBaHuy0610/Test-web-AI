// Test ACE markdown renderer extracted from sidebar.js.
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../frontend/js/sidebar.js", import.meta.url), "utf8");
const start = src.indexOf("const escapeAceHTML");
const end = src.indexOf("const appendMessage");
if (start < 0 || end < 0) throw new Error("slice markers not found");
const { formatAceMessage } = new Function(src.slice(start, end) + "\nreturn { formatAceMessage };")();
const sStart = src.indexOf("const stripAceMarkdown");
const sEnd = src.indexOf("const renderHistory");
if (sStart < 0 || sEnd < 0) throw new Error("strip slice markers not found");
const { stripAceMarkdown } = new Function(src.slice(sStart, sEnd) + "\nreturn { stripAceMarkdown };")();

let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("PASS:", name); }
  else { fail++; console.log("FAIL:", name, extra); }
}

// 1. Real ACE deadline reply from 2026-12-03 21:06 trace
const deadline = "**Các công việc có hạn chót trong tuần này (từ 2026‑12‑03 đến 2026‑12‑09):**  \n- Không có công việc nào có hạn chót nằm trong khoảng thời gian này.  \n\nTất cả các deadline hiện tại đã qua (từ 27/11/2026 đến 01/12/2026). Bạn có thể:\n\n- Kiểm tra lại trạng thái trong **Danh sách công việc**.\n- Xem chi tiết trong **Lịch**.";
let html = formatAceMessage(deadline);
check("bold rendered, no raw **", html.includes("<strong>Các công việc") && !html.includes("**"), html);
check("bullets grouped in ul", html.includes('<ul class="ace-md-list">') && html.includes("<li>Không có công việc"), html);
check("inline bold inside bullet", html.includes("<strong>Danh sách công việc</strong>"), html);

// 2. Markdown table
const table = "Các task hiện có:\n\n| Task | Deadline |\n|---|---|\n| Banner | 05/12 |\n| Recap | 07/12 |\n\nBạn muốn giữ nguyên không?";
html = formatAceMessage(table);
check("table rendered", html.includes('<table class="md-table">') && html.includes("<th>Task</th>") && html.includes("<td>Banner</td>"), html);
check("no raw pipe rows left", !html.includes("| Banner |"), html);
check("text after table kept", html.includes("Bạn muốn giữ nguyên không?"), html);

// 3. Numbered list
html = formatAceMessage("Làm theo 2 bước:\n1. Mở Danh sách công việc\n2. Bấm nút tạo");
check("numbered list -> ol", html.includes('<ol class="ace-md-list">') && html.includes("<li>Mở Danh sách công việc</li>"), html);

// 4. XSS attempts stay escaped
html = formatAceMessage('<script>alert(1)</script> và <img src=x onerror=alert(2)>');
check("script escaped", !html.includes("<script>") && html.includes("&lt;script&gt;"), html);
check("img onerror escaped", !html.includes("<img") && html.includes("&lt;img"), html);

// 5. Plain text
html = formatAceMessage("Đã hủy thao tác.");
check("plain text -> p", html === "<p>Đã hủy thao tác.</p>", html);

// 6. Code span + heading
html = formatAceMessage("## Cách dùng\nBấm nút `ACE` ở góc phải.");
check("heading rendered", html.includes('class="ace-md-heading">Cách dùng<'), html);
check("code span rendered", html.includes("<code>ACE</code>"), html);

// 7. Empty
check("empty -> empty", formatAceMessage("") === "");

// 8. Preview strip: no raw markdown markers survive
let plain = stripAceMarkdown('Đang cập nhật tiến độ của task **"Liên hệ, xác nhận diễn giả"** lên 50%.');
check("strip bold", plain === 'Đang cập nhật tiến độ của task "Liên hệ, xác nhận diễn giả" lên 50%.', plain);
plain = stripAceMarkdown("## Tiêu đề\n- mục một\n- mục **hai**\n| A | B |\n|---|---|\n| 1 | 2 |");
check("strip heading/bullets/table", !plain.includes("**") && !plain.includes("|") && !plain.includes("#") && plain.includes("mục hai"), plain);
plain = stripAceMarkdown("Bấm nút `ACE` rồi chọn 1. Mở lịch");
check("strip code", plain.includes("Bấm nút ACE"), plain);
plain = stripAceMarkdown("Hướng dẫn nhanh (Anh Hà) ---\nKiểm tra sự kiện");
check("strip horizontal rule", !plain.includes("---") && plain.includes("Kiểm tra sự kiện"), plain);
html = formatAceMessage("Phần một\n\n---\n\nPhần hai");
check("hr rendered, no raw ---", html.includes('<hr class="ace-md-hr">') && !html.includes("---"), html);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
