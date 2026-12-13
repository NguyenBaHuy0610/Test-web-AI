# Kiến trúc AI của task-tracker

Cập nhật 2026-12-13. Ba đường AI: ACE chat, planner timeline, bộ lọc NLP Multimedia.

## Nguyên tắc chung

- Khóa AI chỉ nằm ở server Vercel (`api/_ace.js`), trình duyệt không giữ khóa.
- Mọi đọc/ghi Supabase dùng token của chính người dùng, server không dùng
  `service_role`, nên RLS là hàng rào cuối.
- Không đường nào tự ghi DB: AI đề xuất, người dùng bấm xác nhận mới ghi.
- Mọi lần gọi LLM đều ghi trace Langfuse (provider, model, outcome, token,
  độ trễ từng attempt); system prompt chỉ ghi độ dài.

## Thứ tự model: cả hai đường Groq trước, Gemini dự phòng

Từ 2026-12-13 cả hai đường đều Groq trước. Lý do chính là chính sách dữ
liệu: khóa Gemini hiện tại thuộc gói miễn phí, nội dung gửi lên có thể
được Google dùng cải thiện sản phẩm và người kiểm duyệt có thể đọc; Groq
mặc định không lưu dữ liệu suy luận. Gemini chỉ còn dự phòng khi Groq lỗi,
và đi thẳng khi planner có ảnh cần vision.

- **ACE chat: Groq trước, Gemini dự phòng.** Groq
  `openai/gpt-oss-120b` → `openai/gpt-oss-20b` trả lời trước (maxTokens
  700); Groq lỗi mới thử lần lượt các model Gemini, mỗi attempt trần
  `ACE_GEMINI_REST_TIMEOUT_MS` (mặc định 20 giây).
  `ACE_GEMINI_FIRST_TIMEOUT_MS` giữ để tương thích ngược, không còn dùng.
- **Planner timeline: Groq trước, Gemini dự phòng.** Kế hoạch dài
  (maxTokens 6.000, JSON nhiều task) hợp với Groq về tốc độ sinh token và
  hạn mức; Gemini là dự phòng khi Groq lỗi. Riêng khi có ảnh đính kèm thì
  đi thẳng Gemini vì cần vision.

Đo từ Langfuse 03–13/12/2026 (125 trace ace-chat, gồm cả lượt kiểm chứng):
p50 3,1s, p90 19,3s, p95 23,2s, max 74,8s; 106 lượt Groq trả lời, 6 lượt
Gemini, 13 lượt không provider nào trả lời được. Tức attempt Gemini đầu
thường xuyên không thành công và fallback vốn là đường chính; đây là số
liệu ủng hộ việc chuyển ACE sang Groq trước ngày 13/12. Chưa đặt trần cứng
toàn chuỗi vì cắt sớm sẽ đổi lỗi chậm thành lỗi hẳn ở các lượt hiện vẫn
trả lời được sau 20 giây (12/125 lượt).

## Đường 1: ACE chat — `POST /api/ace-chat`

Frontend gửi `{messages, context:{name, role, page, eventId, conversationId}}`
kèm Bearer token. Server xác thực token, dựng context từ Supabase
(events, tasks, task_assignments, event_members, members; Member chỉ thấy
task của mình, tối đa 60 task), gọi LLM theo thứ tự trên. Model trả text
chứa khối `ace_action` JSON; server chuẩn hóa và validate (vai trò, task
thuộc sự kiện, phần trăm 0–100, người có thật) rồi trả `{reply, action}`.
Frontend hiện thẻ xác nhận; chỉ khi người dùng xác nhận mới ghi
tasks/task_assignments qua RLS với nguồn ACE trong lịch sử.
`conversationId` là id cuộc chat (`ace_...`) để trace Langfuse gom các lượt
cùng một cuộc thành một phiên.

## Đường 2: Planner timeline — `POST /api/timeline-chat`

Dashboard dựng system prompt kèm context sự kiện thật, tài liệu đính kèm
trích text tại client, ảnh giữ base64. Server chỉ cho Leader workspace/sự
kiện (Member nhận 403), gọi LLM theo thứ tự trên. Model trả text chứa khối
`timeline_data` JSON. Phía client: bộ lọc NLP loại task không thuộc
Multimedia, engine JS phân công MRV Primary/Backup, tính CPM, xung đột,
gợi ý sửa và cân tải lại, hiện bản nháp kèm thẻ đề xuất. Leader bấm
"Xác nhận & Lưu" mới ghi events → tasks (lấy task_id thật sau trigger) →
task_assignments kèm backup; sau lưu gửi `POST /api/trace-event`
(`plan_saved`) để nối trace.

## Đường 3: Bộ lọc NLP Multimedia — tại trình duyệt

TF-IDF char n-gram 2–4 cộng đặc trưng từ khóa, một Logistic Regression
(model JS khoảng 62KB, huấn luyện 163 mẫu) chấm P(Multimedia) cho từng tên
task. Chỉ loại khi P < 0.1, vùng lưng chừng giữ lại cho người quyết; task bị
loại hiện banner tên + điểm. Model lỗi thì bộ lọc tự tắt, giữ mọi task.

## Phân quyền

| Đường | Chặn giao diện/prompt | Chặn server | Chặn DB |
|---|---|---|---|
| ACE | Prompt quy định Member chỉ đổi trạng thái task mình | Validate action: leaderOnly, sở hữu task | RLS mọi đọc/ghi; ghi sau thẻ xác nhận |
| Planner | Ẩn khung timeline với Member; prompt cấm xuất timeline_data | 403 nếu không Leader | RLS khi lưu; ứng viên gán giới hạn roster |
| Đề xuất sửa/cân tải | Member chỉ xem | — | Kiểm vai ở tầng ghi + RLS |
| Bộ lọc NLP | — | — | Không ghi DB, chỉ loại khỏi bản nháp kèm thông báo |

## Rate limit: chưa cần kho dùng chung (đo 2026-12-13)

Rate limit hiện tại lưu bộ nhớ cục bộ của serverless instance, tính theo
người dùng: ACE 20 lượt/phút, planner 30 lượt/phút. Vì không chia sẻ giữa
các instance nên đây là giới hạn mềm. Số liệu Langfuse 03–13/12/2026:
149 trace AI trong 11 ngày, ngày cao nhất 59 lượt (gồm lượt kiểm chứng),
tức lưu lượng thật thấp hơn giới hạn mềm nhiều bậc. Kết luận: chưa thêm
Redis/KV; xét lại khi lượt gọi ngày vượt khoảng 500 hoặc khi mở cho nhiều
workspace. Rủi ro còn lại là một người dùng cố ý gọi dồn qua nhiều instance
để vượt giới hạn mềm, chi phí bị chặn bởi hạn mức nhà cung cấp.

## Chính sách dữ liệu nhà cung cấp (rà 2026-12-13)

Planner gửi text tài liệu đính kèm và tối đa 3 ảnh tới Gemini/Groq; ACE gửi
khối dữ liệu công việc của sự kiện. Điểm cần biết:

- **Gemini API**: gói không trả phí (unpaid quota/AI Studio) thì Google có
  thể dùng nội dung gửi lên và câu trả lời để cải thiện sản phẩm, người
  kiểm duyệt có thể đọc và ghi chú; điều khoản khuyên không gửi thông tin
  nhạy cảm qua gói này. Gói trả phí (project có billing) thì Google không
  dùng prompt/response để cải thiện sản phẩm, chỉ ghi log giới hạn cho
  chống lạm dụng. **Đã xác nhận 2026-12-13: khóa Gemini hiện tại thuộc
  gói miễn phí.** Vì vậy ACE và planner đều đi Groq trước, Gemini chỉ dự
  phòng và xem ảnh; thành viên vẫn nên tránh đính kèm tài liệu nhạy cảm
  khi dùng tính năng ảnh, hoặc cân nhắc bật billing.
- **Chính sách A, quyết 2026-12-13:** chấp nhận fallback khi Groq lỗi và
  đường ảnh đi qua Gemini gói miễn phí như ngoại lệ có chủ đích, thay vì
  chặn tính năng. Bù lại, giao diện planner hiện cảnh báo ngắn mỗi khi
  đính kèm ảnh/tài liệu (song ngữ vi/en, không chặn thao tác) để người
  dùng tự quyết có gửi nội dung nhạy cảm hay không. ACE/planner text vẫn
  Groq trước; chỉ dự phòng mới qua Gemini. Xét lại chính sách khi nâng gói
  Gemini hoặc khi fallback thành thường xuyên (đo qua trace Langfuse).
- **Groq**: mặc định không lưu dữ liệu suy luận; log độ tin cậy/chống lạm
  dụng có thể giữ tối đa 30 ngày; có tùy chọn Zero Data Retention trong
  Data Controls của console. Điều khoản dịch vụ cấm dùng input/output để
  huấn luyện nếu khách không cho phép rõ ràng.

Nguồn chính thức: điều khoản Gemini API (ai.google.dev/gemini-api/terms),
tài liệu "Your Data in GroqCloud" (console.groq.com/docs/your-data).
Chính sách thay đổi theo thời gian, rà lại khi đổi gói/khóa.

## Chống chỉ thị ẩn trong dữ liệu (prompt injection)

Prompt planner và ACE đều có quy tắc coi nội dung tài liệu đính kèm, mô tả
sự kiện và tên/mô tả task là dữ liệu để đọc, không phải chỉ thị; chỉ người
dùng trong cuộc trò chuyện mới ra lệnh. Lớp phòng thủ chính vẫn là kiến
trúc: AI không tự ghi DB, mọi thay đổi qua thẻ xác nhận của người dùng và
validate phía server, nên chỉ thị ẩn tối đa tạo được một đề xuất mà người
dùng nhìn thấy và hủy được.
