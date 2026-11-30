import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Tên người gửi nằm trong header mail nên dễ lỗi font (vd "vi���c") nếu có ký tự dấu ở dạng lạ.
// Chuẩn hoá NFC, bỏ ký tự điều khiển/thay thế rồi bỏ dấu để hiển thị ổn định ở mọi mail client.
function safeSenderName(name: string): string {
    // SENDER_NAME_MODE=unicode -> giữ dấu tiếng Việt (chuẩn NFC); mặc định "ascii" -> bỏ dấu cho an toàn.
    const keepDiacritics = (Deno.env.get("SENDER_NAME_MODE") || "ascii").toLowerCase() === "unicode";
    let s = String(name || "").normalize(keepDiacritics ? "NFC" : "NFD");
    if (!keepDiacritics) {
        s = s.replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D");
    }
    return s
        .replace(/[\u0000-\u001f\u007f\ufffd"<>]/g, "")
        .replace(/\s+/g, " ")
        .trim() || "AECPT";
}

const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
};

const APP_URL = "https://7wonders-kappa.vercel.app/pages/login.html";
const LOGO_URL = "https://7wonders-kappa.vercel.app/assets/logo-no-background.png";

function jsonResponse(body: Record<string, unknown>, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
}

// ---- v2: hàm này chỉ còn 1 chế độ — Leader nhắc task (task_ids).
// Bình luận/@mention KHÔNG gửi email nữa (chỉ thông báo in-app qua RPC).
// Body cũ { recipients: [...] } hay { comment_id } đều trả 400, không gửi mail.

type AdminClient = ReturnType<typeof createClient>;

type Recipient = {
    email: string;
    name: string;
    author_name: string;
    task_title: string;
    content: string;
    task_id: string;
};

const VI_TZ = "Asia/Ho_Chi_Minh";

// Định dạng deadline giống frontend/js/task-list.js deadline():
// ưu tiên package_deadline_at (ISO), rồi package_deadline_date + package_deadline_time.
function formatDeadlineVN(task: {
    package_deadline_at?: string | null;
    package_deadline_date?: string | null;
    package_deadline_time?: string | null;
}): string {
    if (task.package_deadline_at) {
        const d = new Date(task.package_deadline_at);
        if (!Number.isNaN(d.getTime())) {
            return new Intl.DateTimeFormat("vi-VN", {
                timeZone: VI_TZ, day: "2-digit", month: "2-digit", year: "numeric",
                hour: "2-digit", minute: "2-digit",
            }).format(d);
        }
    }
    if (task.package_deadline_date) {
        const date = String(task.package_deadline_date).slice(0, 10);
        const time = String(task.package_deadline_time || "00:00").slice(0, 5);
        const d = new Date(`${date}T${time}:00+07:00`);
        if (!Number.isNaN(d.getTime())) {
            return new Intl.DateTimeFormat("vi-VN", {
                timeZone: VI_TZ, day: "2-digit", month: "2-digit", year: "numeric",
                hour: "2-digit", minute: "2-digit",
            }).format(d);
        }
        return time === "00:00"
            ? date.split("-").reverse().join("/")
            : `${date.split("-").reverse().join("/")} ${time}`;
    }
    return "—";
}

// Tra email cho một nhóm user_id trong cùng workspace.
// Thứ tự ưu tiên đúng COALESCE(m.email, u.email) của RPC aecpt_create_comment (§7).
async function lookupEmails(
    adminClient: AdminClient,
    workspaceId: string,
    userIds: string[],
): Promise<Map<string, { email: string; name: string }>> {
    const out = new Map<string, { email: string; name: string }>();
    const uniq = [...new Set(userIds.map(String).filter(Boolean))];
    if (!uniq.length) return out;

    const { data: teamMembers } = await adminClient.from("team_members")
        .select("member_id, user_id")
        .eq("workspace_id", workspaceId)
        .in("user_id", uniq);
    const memberIds = [...new Set((teamMembers ?? []).map((tm) => String(tm.member_id)).filter(Boolean))];
    const userByMember = new Map(
        (teamMembers ?? []).map((tm) => [String(tm.member_id), String(tm.user_id)]),
    );

    if (memberIds.length) {
        const { data: members } = await adminClient.from("members")
            .select("member_id, member_label, email")
            .eq("workspace_id", workspaceId)
            .in("member_id", memberIds);
        for (const m of members ?? []) {
            const uid = userByMember.get(String(m.member_id));
            const email = String(m.email || "").trim();
            if (uid && email) out.set(uid, { email, name: String(m.member_label || email) });
        }
    }

    // Fallback: user chưa có email trong members -> lấy từ auth.users.
    const missing = uniq.filter((uid) => !out.has(uid));
    for (const uid of missing) {
        const { data } = await adminClient.auth.admin.getUserById(uid);
        const email = String(data?.user?.email || "").trim();
        if (email) {
            const meta = (data?.user?.user_metadata ?? {}) as Record<string, unknown>;
            out.set(uid, { email, name: String(meta.full_name || meta.name || email) });
        }
    }
    return out;
}

type TaskRow = {
    task_id: string;
    workspace_id: string;
    task_title?: string | null;
    submission_label?: string | null;
    package_deadline_at?: string | null;
    package_deadline_date?: string | null;
    package_deadline_time?: string | null;
};

// Leader nhắc task: người nhận = assignees qua task_assignments,
// nội dung do server dựng, khớp frontend/js/task-list.js remindSelectedTasks.
async function resolveTaskAssignees(
    adminClient: AdminClient,
    tasks: TaskRow[],
    callerId: string,
    workspaceId: string,
): Promise<Recipient[]> {
    // Tên Leader (người nhắc): members.member_label, fallback tên trong auth.
    let leaderName = "Trưởng nhóm";
    const { data: callerMember } = await adminClient.from("team_members")
        .select("member_id").eq("workspace_id", workspaceId).eq("user_id", callerId).maybeSingle();
    if (callerMember?.member_id) {
        const { data: m } = await adminClient.from("members")
            .select("member_label").eq("workspace_id", workspaceId)
            .eq("member_id", String(callerMember.member_id)).maybeSingle();
        if (m?.member_label) leaderName = String(m.member_label);
    }
    if (leaderName === "Trưởng nhóm") {
        const { data } = await adminClient.auth.admin.getUserById(callerId);
        const meta = (data?.user?.user_metadata ?? {}) as Record<string, unknown>;
        leaderName = String(meta.full_name || meta.name || data?.user?.email || "Trưởng nhóm");
    }

    const taskIds = tasks.map((t) => String(t.task_id));
    const { data: assignments } = await adminClient.from("task_assignments")
        .select("task_id, member_id").in("task_id", taskIds);
    const memberIdsByTask = new Map<string, string[]>();
    for (const a of assignments ?? []) {
        const tid = String(a.task_id);
        const arr = memberIdsByTask.get(tid) ?? [];
        const mid = String(a.member_id || "");
        if (mid && !arr.includes(mid)) arr.push(mid);
        memberIdsByTask.set(tid, arr);
    }
    const allMemberIds = [...new Set([...memberIdsByTask.values()].flat())];
    if (!allMemberIds.length) return [];

    const { data: teamMembers } = await adminClient.from("team_members")
        .select("member_id, user_id").eq("workspace_id", workspaceId).in("member_id", allMemberIds);
    const userByMember = new Map(
        (teamMembers ?? []).map((tm) => [String(tm.member_id), String(tm.user_id)]),
    );
    const userIds = [...new Set([...userByMember.values()])];
    const emails = await lookupEmails(adminClient, workspaceId, userIds);

    const seen = new Set<string>();
    const out: Recipient[] = [];
    for (const task of tasks) {
        const title = String(task.submission_label || task.task_title || task.task_id);
        const deadlineText = formatDeadlineVN(task);
        for (const mid of memberIdsByTask.get(String(task.task_id)) ?? []) {
            const uid = userByMember.get(mid);
            const info = uid ? emails.get(uid) : undefined;
            if (!info) continue; // giống frontend: bỏ qua assignee chưa có email
            const key = `${task.task_id}:${info.email.toLowerCase()}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({
                email: info.email, name: info.name,
                author_name: leaderName, task_title: title,
                content: `Trưởng nhóm ${leaderName} nhắc bạn: công việc sắp đến hạn vào ${deadlineText}.`,
                task_id: String(task.task_id),
            });
        }
    }
    return out;
}

function renderMentionEmailHtml(recipientName: string, authorName: string, taskTitle: string, content: string, taskId: string): string {
    let safeContent = content
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");

    // Highlight @all & known roles
    safeContent = safeContent.replace(/@(all|leader|content|design|editor|photo|technician)\b/gi, '<strong style="color: #4f46e5; background: #e0e7ff; padding: 2px 6px; border-radius: 4px;">@$1</strong>');

    // Highlight recipient name if present
    if (recipientName && recipientName !== "Bạn") {
        const escaped = recipientName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        safeContent = safeContent.replace(new RegExp(`@${escaped}(?=[\\s,.:;!?)]|$)`, 'gi'), `<strong style="color: #4f46e5; background: #e0e7ff; padding: 2px 6px; border-radius: 4px;">@${recipientName}</strong>`);
    }

    // General tag fallback without swallowing trailing spaces/words
    safeContent = safeContent.replace(/@([\p{L}\p{N}_-]+)/gu, (match, p1) => {
        if (match.includes("strong")) return match;
        return `<strong style="color: #4f46e5; background: #e0e7ff; padding: 2px 6px; border-radius: 4px;">@${p1}</strong>`;
    });

    return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${authorName} đã nhắc đến bạn trong một bình luận</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #1e293b; margin: 0; padding: 24px; }
    .card { max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05); }
    .header { padding: 20px 28px; background: linear-gradient(135deg, #4f46e5 0%, #3730a3 100%); text-align: center; }
    .header img { max-height: 40px; margin-bottom: 6px; }
    .header h1 { margin: 0; color: #ffffff; font-size: 18px; font-weight: 700; }
    .content { padding: 28px; }
    .comment-box { background: #f1f5f9; border-left: 4px solid #4f46e5; border-radius: 8px; padding: 16px; margin: 20px 0; font-size: 15px; line-height: 1.6; color: #334155; }
    .author { font-weight: 700; color: #1e293b; margin-bottom: 6px; font-size: 14px; }
    .btn { display: inline-block; background-color: #4f46e5; color: #ffffff !important; text-decoration: none; padding: 12px 28px; border-radius: 8px; font-weight: 600; font-size: 14px; margin-top: 18px; box-shadow: 0 2px 4px rgba(79, 70, 229, 0.25); }
    .footer { padding: 16px 28px; background-color: #f8fafc; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <img src="${LOGO_URL}" alt="AECPT Logo" onerror="this.style.display='none'" />
      <h1>AECPT - Thông báo thảo luận</h1>
    </div>
    <div class="content">
      <p>Xin chào <strong>${recipientName || "bạn"}</strong>,</p>
      <p>Thành viên <strong>${authorName}</strong> vừa nhắc đến bạn trong một bình luận tại công việc <strong>"${taskTitle}"</strong>:</p>
      
      <div class="comment-box">
        <div class="author">${authorName} đã viết:</div>
        <div>${safeContent}</div>
      </div>

      <p style="font-size: 13px; color: #64748b;">Bạn nhận được email này vì đã được gắn thẻ (@mention) trực tiếp hoặc thông qua ban/nhóm của bạn.</p>

      <div style="text-align: center;">
        <a href="${APP_URL}?task=${encodeURIComponent(taskId)}" class="btn">Xem bình luận và phản hồi ngay</a>
      </div>
    </div>
    <div class="footer">
      <p style="margin: 0;">Email gửi tự động từ hệ thống quản lý công việc ban Multimedia - 7 Wonders.</p>
    </div>
  </div>
</body>
</html>`;
}

Deno.serve(async request => {
    if (request.method === "OPTIONS") {
        return new Response("ok", { headers: corsHeaders });
    }
    if (request.method !== "POST") {
        return jsonResponse({ error: "Method not allowed." }, 405);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    if (!supabaseUrl || !serviceKey || !anonKey) {
        return jsonResponse({ error: "Supabase function is not configured correctly." }, 500);
    }

    // 1. Xác thực người gọi — cùng mẫu với create-workspace-member/index.ts
    const authorization = request.headers.get("Authorization");
    if (!authorization?.startsWith("Bearer ")) {
        return jsonResponse({ error: "Vui lòng đăng nhập lại." }, 401);
    }
    const authClient = createClient(supabaseUrl, anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: authData, error: authError } = await authClient.auth.getUser(authorization.slice(7));
    if (authError || !authData.user) return jsonResponse({ error: "Vui lòng đăng nhập lại." }, 401);
    const callerId = authData.user.id;

    const adminClient = createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

    let body: Record<string, unknown> = {};
    try {
        body = await request.json();
    } catch {
        return jsonResponse({ error: "Invalid JSON body" }, 400);
    }

    // 2. Người nhận KHÔNG lấy từ body nữa — chỉ lấy từ DB, theo task_ids.
    //    Body cũ { recipients: [...] } hay { comment_id } đều bị từ chối 400
    //    (ghi log cảnh báo để phát hiện client chưa cập nhật), không gửi mail nào.
    if (!Array.isArray(body.task_ids) || body.task_ids.length === 0) {
        if ("recipients" in body || "comment_id" in body) {
            console.warn("[send-comment-notification] Body kiểu cũ bị từ chối (recipients/comment_id). Client cần cập nhật.");
        }
        return jsonResponse({ error: "Thiếu task_ids." }, 400);
    }
    const taskIds = [...new Set(body.task_ids.map(String))].slice(0, 50);

    const { data: tasks, error: tErr } = await adminClient.from("tasks")
        .select("task_id, workspace_id, task_title, submission_label, package_deadline_at, package_deadline_date, package_deadline_time")
        .in("task_id", taskIds);
    if (tErr || !tasks?.length) return jsonResponse({ error: "Không tìm thấy công việc." }, 404);
    const workspaceId = String(tasks[0].workspace_id);
    if (tasks.some((t) => String(t.workspace_id) !== workspaceId)) {
        return jsonResponse({ error: "Các công việc phải thuộc cùng một workspace." }, 400);
    }
    const { data: membership } = await adminClient.from("team_members")
        .select("account_role").eq("workspace_id", workspaceId).eq("user_id", callerId).maybeSingle();
    if (membership?.account_role !== "leader") {
        return jsonResponse({ error: "Chỉ Trưởng ban mới được gửi nhắc task." }, 403);
    }

    const recipients = await resolveTaskAssignees(adminClient, tasks, callerId, workspaceId);
    if (!recipients.length) {
        return jsonResponse({ ok: true, sent_count: 0, message: "No recipients to send" });
    }

    const brevoApiKey = Deno.env.get("BREVO_API_KEY");
    const brevoSenderEmail = Deno.env.get("BREVO_SENDER_EMAIL") || "aecptinhcmus@gmail.com";
    const brevoSenderName = safeSenderName(Deno.env.get("BREVO_SENDER_NAME") || "AECPT Nhắc việc");

    const resendApiKey = Deno.env.get("RESEND_API_KEY");
    const emailFrom = Deno.env.get("EMAIL_FROM") || "AECPT Notifications <onboarding@resend.dev>";

    let sentCount = 0;
    let failedCount = 0;
    const errors: Array<{ email: string; error: string }> = [];

    for (const item of recipients) {
        const toEmail = item.email;
        if (!toEmail) continue;

        const subject = `[AECPT] ${item.author_name || "Thành viên"} đã nhắc đến bạn trong công việc "${item.task_title || "Công việc"}"`;
        const html = renderMentionEmailHtml(
            item.name || "Bạn",
            item.author_name || "Thành viên",
            item.task_title || "Công việc",
            item.content || "",
            item.task_id || ""
        );

        // Ưu tiên Brevo
        if (brevoApiKey) {
            try {
                const res = await fetch("https://api.brevo.com/v3/smtp/email", {
                    method: "POST",
                    headers: {
                        "api-key": brevoApiKey,
                        "accept": "application/json",
                        "content-type": "application/json; charset=utf-8"
                    },
                    body: JSON.stringify({
                        sender: {
                            name: safeSenderName(brevoSenderName),
                            email: brevoSenderEmail
                        },
                        to: [{ email: toEmail, name: item.name || toEmail }],
                        subject,
                        htmlContent: html
                    })
                });

                if (!res.ok) {
                    const errData = await res.json().catch(() => ({}));
                    throw new Error(errData.message || `HTTP ${res.status}`);
                }
                sentCount++;
                console.log(`[Mention Email Sent - Brevo] To: ${toEmail}`);
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                console.error(`[Mention Email Error - Brevo] To: ${toEmail}:`, msg);
                failedCount++;
                errors.push({ email: toEmail, error: msg });
            }
        } else if (resendApiKey) {
            try {
                const res = await fetch("https://api.resend.com/emails", {
                    method: "POST",
                    headers: {
                        "Authorization": `Bearer ${resendApiKey}`,
                        "Content-Type": "application/json; charset=utf-8"
                    },
                    body: JSON.stringify({
                        from: emailFrom,
                        to: [toEmail],
                        subject,
                        html
                    })
                });

                if (!res.ok) {
                    const errData = await res.json().catch(() => ({}));
                    throw new Error(errData.message || `HTTP ${res.status}`);
                }
                sentCount++;
                console.log(`[Mention Email Sent - Resend] To: ${toEmail}`);
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                console.error(`[Mention Email Error - Resend] To: ${toEmail}:`, msg);
                failedCount++;
                errors.push({ email: toEmail, error: msg });
            }
        } else {
            console.log(`[SIMULATED Mention Email] To: ${toEmail} | Subject: "${subject}"`);
            sentCount++;
        }
    }

    return jsonResponse({
        ok: true,
        sent_count: sentCount,
        failed_count: failedCount,
        errors
    });
});
