# Task Tracker – AI Event Comm-Plan Tracker (7 Wonders)

Web quản lý kế hoạch truyền thông sự kiện: Groq AI lập timeline/phân công, Gemini cho chatbot ACE.

```
frontend/    Giao diện (HTML/CSS/JS thuần) + gọi Supabase + Groq (groq.js) + timeline-engine.js
algorithm/   Thuật toán gốc bằng Python (reference + demo); bản JS tương ứng: frontend/js/timeline-engine.js
server/      Server local không cần cài thư viện (serve frontend + /algorithm/, nạp .env)
```

Database: Supabase (cấu hình ở `frontend/js/supabase.js`, dùng publishable key).

## Chạy local
Yêu cầu: Node.js ≥ 18 (Python 3.9+ nếu muốn chạy demo thuật toán).

```bash
cp .env.example .env      # điền GROQ_API_KEY (timeline) và GEMINI_API_KEY (ACE); không commit file .env
node server/server.js     # hoặc npm start -> mở http://localhost:3000
```
Không có Node: `cd frontend && python3 -m http.server 3000` (chỉ xem giao diện; các tính năng AI cần chạy `npm start` vì key nằm ở server).

Demo thuật toán Python: `npm run algo` hoặc mở `http://localhost:3000/algorithm/task-planner-demo.html`.

## Lưu ý
- Key AI đọc từ `.env` ở server, không gửi ra trình duyệt: Dashboard lập timeline -> `POST /api/timeline-chat` (Groq); chatbot ACE -> `POST /api/ace-chat` (Gemini).
- Dữ liệu chính đồng bộ trực tiếp qua Supabase.

## Phân bổ AI
| Tính năng | Ai dùng | AI chính | Dự phòng |
|---|---|---|---|
| Chatbot ACE (hỏi đáp, hướng dẫn, hỏi công việc; nút ACE góc phải) | Thành viên (Trưởng nhóm cũng dùng được) | Gemini | Groq |
| Khung "Trợ lý AI" ở Dashboard (lập timeline, hỏi đáp trong sự kiện) | **Chỉ Trưởng nhóm** (thành viên không thấy khung này) | Groq | Gemini |

- Endpoint: `POST /api/ace-chat` và `POST /api/timeline-chat` (`api/_ace.js` dùng chung; Vercel: `api/*.js`; local: `server/server.js`). Key AI chỉ nằm ở server.
- ACE đọc công việc thật qua Supabase bằng token của chính người dùng (RLS vẫn áp dụng): thành viên chỉ thấy việc được giao, Trưởng nhóm thấy cả sự kiện đang diễn ra.
- Bắt buộc đăng nhập; giới hạn 20 tin/phút (ACE) và 30 lượt/phút (timeline).
- Hội thoại ACE lưu ở `user_widget_state.messages` — cần chạy migration `supabase/migrations/20261126000000_ace_chat_messages.sql`.
