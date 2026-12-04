// Lịch sử thay đổi công việc (task_change_logs): hiển thị ai sửa, sửa gì, khi nào,
// và nguồn thay đổi (sửa tay / ACE / planner / hệ thống).
(function () {
    "use strict";

    const SOURCE_LABELS = {
        manual: "Sửa tay",
        ace: "ACE",
        planner: "Planner",
        system: "Hệ thống"
    };

    const STATUS_LABELS = {
        not_started: "Chưa bắt đầu",
        in_progress: "Đang thực hiện",
        pending_review: "Chờ duyệt",
        completed: "Hoàn thành",
        cancelled: "Đã hủy"
    };

    function escapeHTML(value) {
        return String(value ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function sourceLabel(source) {
        return SOURCE_LABELS[source] || "—";
    }

    function formatLogTime(iso) {
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return "Chưa rõ thời gian";
        return new Intl.DateTimeFormat("vi-VN", {
            timeZone: "Asia/Ho_Chi_Minh",
            day: "2-digit", month: "2-digit", year: "numeric",
            hour: "2-digit", minute: "2-digit"
        }).format(date);
    }

    function formatDeadline(value) {
        if (!value) return "chưa đặt";
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return String(value);
        return new Intl.DateTimeFormat("vi-VN", {
            timeZone: "Asia/Ho_Chi_Minh",
            day: "2-digit", month: "2-digit", year: "numeric",
            hour: "2-digit", minute: "2-digit"
        }).format(date);
    }

    // Các dòng "Trường: cũ → mới" cho những trường thay đổi giữa old_data và new_data.
    function diffLines(oldData, newData) {
        if (!oldData || !newData) return [];
        const lines = [];
        const push = (label, oldValue, newValue) => {
            if (oldValue !== newValue) lines.push(`${label}: ${oldValue} → ${newValue}`);
        };
        push("Tên công việc", oldData.task_title || "—", newData.task_title || "—");
        push("Trạng thái", STATUS_LABELS[oldData.status] || oldData.status || "—",
            STATUS_LABELS[newData.status] || newData.status || "—");
        if (oldData.progress !== newData.progress) {
            push("Tiến độ", `${oldData.progress ?? 0}%`, `${newData.progress ?? 0}%`);
        }
        push("Deadline", formatDeadline(oldData.package_deadline_at), formatDeadline(newData.package_deadline_at));
        if (oldData.is_cancelled !== newData.is_cancelled) {
            push("Đã hủy", oldData.is_cancelled ? "Có" : "Không", newData.is_cancelled ? "Có" : "Không");
        }
        if (oldData.post_done !== newData.post_done) {
            push("Đã đăng bài", oldData.post_done ? "Đã đăng" : "Chưa đăng", newData.post_done ? "Đã đăng" : "Chưa đăng");
        }
        push("Người phụ trách", oldData.member_label || oldData.member_id || "chưa gán",
            newData.member_label || newData.member_id || "chưa gán");
        push("Người dự phòng", oldData.backup_label || oldData.backup_member_id || "chưa có",
            newData.backup_label || newData.backup_member_id || "chưa có");
        if (oldData.is_done !== newData.is_done) {
            push("Phần việc", oldData.is_done ? "Đã xong" : "Chưa xong", newData.is_done ? "Đã xong" : "Chưa xong");
        }
        return lines;
    }

    function entryHTML(row) {
        const actor = row.changed_by_name
            || (row.source === "system" || !row.changed_by ? "Hệ thống" : "Thành viên");
        const diffs = diffLines(row.old_data, row.new_data);
        return `<li class="task-history-item">
            <div class="task-history-meta">
                <span class="task-history-time">${escapeHTML(formatLogTime(row.changed_at))}</span>
                <span class="task-history-actor">${escapeHTML(actor)}</span>
                <span class="task-history-source source-${escapeHTML(row.source || "unknown")}">${escapeHTML(sourceLabel(row.source))}</span>
            </div>
            <p class="task-history-summary">${escapeHTML(row.summary || "Thay đổi công việc")}</p>
            ${diffs.length ? `<ul class="task-history-diffs">${diffs.map(line => `<li>${escapeHTML(line)}</li>`).join("")}</ul>` : ""}
        </li>`;
    }

    async function mount(container, taskId) {
        if (!container || !taskId) return;
        container.innerHTML = `<h3>Lịch sử thay đổi</h3><p class="attachment-empty">Đang tải lịch sử…</p>`;
        const db = window.supabaseClient;
        if (!db) {
            container.innerHTML = `<h3>Lịch sử thay đổi</h3><p class="attachment-empty">Chưa kết nối được dữ liệu.</p>`;
            return;
        }
        try {
            const { data, error } = await db.from("task_change_logs")
                .select("log_id, change_type, summary, old_data, new_data, changed_by, changed_by_name, source, changed_at")
                .eq("task_id", taskId)
                .order("changed_at", { ascending: false })
                .limit(50);
            if (error) throw error;
            const rows = data || [];
            container.innerHTML = `<h3>Lịch sử thay đổi</h3>` + (rows.length
                ? `<ul class="task-history-list">${rows.map(entryHTML).join("")}</ul>`
                : `<p class="attachment-empty">Chưa có thay đổi nào được ghi lại cho công việc này.</p>`);
        } catch (error) {
            console.error("Không tải được lịch sử thay đổi:", error);
            container.innerHTML = `<h3>Lịch sử thay đổi</h3><p class="attachment-empty">Không tải được lịch sử. Vui lòng thử lại.</p>`;
        }
    }

    const api = { mount, refresh: mount, diffLines, sourceLabel, formatLogTime, entryHTML, escapeHTML };
    if (typeof window !== "undefined") window.TaskHistory = api;
    if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
