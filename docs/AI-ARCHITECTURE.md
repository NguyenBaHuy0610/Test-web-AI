# Kiến trúc AI của task-tracker

Cập nhật 2026-12-13. Ba đường AI: ACE chat, planner timeline, bộ lọc NLP Multimedia.

## Nguyên tắc chung

- Khóa AI chỉ nằm ở server Vercel (`api/_ace.js`), trình duyệt không giữ khóa.
- Mọi đọc/ghi Supabase dùng token của chính người dùng, server không dùng
  `service_role`, nên RLS là hàng rào cuối.
- Không đường nào tự ghi DB: AI đề xuất, người dùng bấm xác nhận mới ghi.
- Mọi lần gọi LLM đều ghi trace Langfuse (provider, model, outcome, token,
  độ trễ từng attempt); system prompt chỉ ghi độ dài.

## Vì sao hai đường LLM ngược thứ tự model

Đây là chủ đích, không phải thiếu nhất quán:

- **ACE chat: Gemini trước, Groq dự phòng.** Hội thoại cần độ trễ thấp và
  câu trả lời ngắn (maxTokens 700). Gemini được đúng một attempt với trần
  `ACE_GEMINI_FIRST_TIMEOUT_MS` (live 6 giây) để không treo trải nghiệm chat;
  lỗi hoặc quá trần thì Groq `openai/gpt-oss-120b` → `openai/gpt-oss-20b`
  trả lời; Groq cũng lỗi mới quay lại các model Gemini còn lại.
- **Planner timeline: Groq trước, Gemini dự phòng.** Kế hoạch dài
  (maxTokens 6.000, JSON nhiều task) hợp với Groq về tốc độ sinh token và
  hạn mức; Gemini là dự phòng khi Groq lỗi. Riêng khi có ảnh đính kèm thì
  đi thẳng Gemini vì cần vision.

Đo từ Langfuse 03–13/12/2026 (125 trace ace-chat, gồm cả lượt kiểm chứng):
p50 3,1s, p90 19,3s, p95 23,2s, max 74,8s; 106 lượt Groq trả lời, 6 lượt
Gemini, 13 lượt không provider nào trả lời được. Tức attempt Gemini đầu
thường xuyên không thành công và fallback là đường chính, đuôi dài nằm ở
chuỗi fallback nhiều attempt. Khuyến nghị theo dõi tiếp; chưa đặt trần cứng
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
