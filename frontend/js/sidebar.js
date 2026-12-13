function getUserInitials(name = "") {
    return name.trim()
        .split(/\s+/)
        .filter(Boolean)
        .slice(-2)
        .map(part => part[0])
        .join("")
        .toUpperCase();
}

function isAssignmentComplete(assignment) {
    if (assignment.is_done === true) return true;
    return ["complete", "completed", "done"].includes(
        String(assignment.assignment_state || "").trim().toLowerCase().replace(/[\s-]+/g, "_")
    );
}

function getTaskDeadlineState(task, now = new Date()) {
    const timestamp = String(task.package_deadline_at || "");
    const timestampDate = /^\d{4}-\d{2}-\d{2}/.test(timestamp)
        ? timestamp.slice(0, 10)
        : "";
    const date = timestampDate || String(task.package_deadline_date || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;

    const [year, month, day] = date.split("-").map(Number);
    const dueDate = new Date(Date.UTC(year, month - 1, day));
    if (dueDate.getUTCFullYear() !== year ||
        dueDate.getUTCMonth() !== month - 1 ||
        dueDate.getUTCDate() !== day) return null;

    const timestampHasTime = Boolean(timestamp && !/^\d{4}-\d{2}-\d{2}$/.test(timestamp));
    const hasExactTime = Boolean(timestampHasTime || task.package_deadline_time);
    const dueAt = timestampHasTime
        ? new Date(timestamp)
        : hasExactTime
            ? new Date(`${date}T${task.package_deadline_time}`)
            : null;
    if (hasExactTime && (!dueAt || Number.isNaN(dueAt.getTime()))) return null;

    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const daysUntil = Math.floor((dueDate.getTime() - today) / 86400000);
    if ((hasExactTime && dueAt <= now) || (!hasExactTime && daysUntil < 0)) {
        return { type: "overdue", daysUntil };
    }
    if (daysUntil >= 0 && daysUntil <= 3) {
        return { type: "deadline", daysUntil };
    }
    return null;
}

function formatNotificationDeadline(task) {
    const timestamp = String(task.package_deadline_at || "");
    const timestampHasTime = Boolean(timestamp && !/^\d{4}-\d{2}-\d{2}$/.test(timestamp));
    const hasExactTime = Boolean(timestampHasTime || task.package_deadline_time);
    const dateOnly = !hasExactTime;
    const dateValue = /^\d{4}-\d{2}-\d{2}/.test(timestamp)
        ? timestamp.slice(0, 10)
        : String(task.package_deadline_date || "");
    const value = timestamp && !/^\d{4}-\d{2}-\d{2}$/.test(timestamp)
        ? timestamp
        : dateValue
            ? `${dateValue}T${task.package_deadline_time || "00:00:00"}`
            : "";
    let date;
    if (dateOnly && /^\d{4}-\d{2}-\d{2}$/.test(dateValue)) {
        const [year, month, day] = dateValue.split("-").map(Number);
        date = new Date(year, month - 1, day);
    } else {
        date = new Date(value);
    }
    if (!value || Number.isNaN(date.getTime())) return "Chưa có deadline";
    return new Intl.DateTimeFormat(window.AppI18n?.locale || "vi-VN", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        ...(!dateOnly && (task.package_deadline_time || timestamp.includes("T"))
            ? { hour: "2-digit", minute: "2-digit" }
            : {})
    }).format(date);
}

function renderAppNotificationCenter(notifications, container, loadError = "") {
    const bell = container.querySelector("#notificationBellButton");
    const badge = container.querySelector("#notificationUnreadCount");
    const panel = container.querySelector("#notificationPanel");
    const list = container.querySelector("#notificationList");
    const markAllButton = container.querySelector("#markAllNotificationsRead");
    if (!bell || !badge || !panel || !list) return [];

    const unreadCount = notifications.filter(notification => !notification.is_read).length;
    if (markAllButton) markAllButton.disabled = unreadCount === 0;
    badge.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
    badge.hidden = unreadCount === 0;
    bell.setAttribute("aria-label", unreadCount
        ? `Thông báo, ${unreadCount} chưa đọc`
        : "Thông báo");

    list.replaceChildren();
    if (!notifications.length) {
        const empty = document.createElement("p");
        empty.className = "notification-list-empty";
        empty.textContent = loadError || "Chưa có thông báo.";
        list.appendChild(empty);
        return notifications;
    }

    notifications.forEach(notification => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `notification-item${notification.is_read ? "" : " is-unread"}`;
        button.dataset.notificationId = notification.notification_id;
        if (notification.task_id) button.dataset.taskId = notification.task_id;

        const icon = document.createElement("span");
        icon.className = "notification-item-icon";
        const iconElement = document.createElement("i");
        iconElement.setAttribute("data-lucide", notification.type === "deadline_overdue"
            ? "triangle-alert"
            : notification.type === "task_comment_mention"
                ? "message-circle"
            : notification.type === "task_assigned"
                ? "clipboard-check"
                : "calendar-clock");
        icon.appendChild(iconElement);

        const content = document.createElement("span");
        content.className = "notification-item-content";
        const title = document.createElement("strong");
        title.textContent = notification.title;
        const message = document.createElement("span");
        message.textContent = notification.message;
        const date = document.createElement("small");
        date.textContent = new Intl.DateTimeFormat(window.AppI18n?.locale || "vi-VN", {
            day: "2-digit",
            month: "2-digit",
            hour: "2-digit",
            minute: "2-digit"
        }).format(new Date(notification.created_at));
        content.append(title, message, date);
        button.appendChild(icon);
        button.appendChild(content);

        if (!notification.is_read) {
            const dot = document.createElement("span");
            dot.className = "notification-item-unread-dot";
            dot.setAttribute("aria-label", "Chưa đọc");
            button.appendChild(dot);
        }
        list.appendChild(button);
    });

    if (loadError) {
        const error = document.createElement("p");
        error.className = "notification-list-empty";
        error.textContent = loadError;
        list.appendChild(error);
    }
    if (window.lucide) window.lucide.createIcons();
    return notifications;
}

function showAppNotificationToast(notification, unreadCount, openPanel) {
    const toast = document.createElement("div");
    toast.className = "notification-toast";
    toast.setAttribute("role", "status");

    const icon = document.createElement("span");
    icon.className = "notification-toast-icon";
    const iconElement = document.createElement("i");
    iconElement.setAttribute("data-lucide", "bell-ring");
    icon.appendChild(iconElement);

    const content = document.createElement("span");
    content.className = "notification-toast-content";
    const title = document.createElement("strong");
    title.textContent = unreadCount > 1
        ? `Bạn có ${unreadCount} thông báo chưa đọc`
        : notification.title;
    const message = document.createElement("span");
    message.textContent = notification.message;
    content.append(title, message);

    const close = document.createElement("button");
    close.type = "button";
    close.className = "notification-toast-close";
    close.setAttribute("aria-label", "Đóng thông báo");
    const closeIcon = document.createElement("i");
    closeIcon.setAttribute("data-lucide", "x");
    close.appendChild(closeIcon);
    close.addEventListener("click", event => {
        event.stopPropagation();
        toast.remove();
    });

    toast.append(icon, content, close);
    toast.addEventListener("click", openPanel);
    document.body.appendChild(toast);
    if (window.lucide) window.lucide.createIcons();
    window.setTimeout(() => toast.remove(), 7000);
}

async function initializeAppNotificationCenter(user, container) {
    const bell = container.querySelector("#notificationBellButton");
    const panel = container.querySelector("#notificationPanel");
    const list = container.querySelector("#notificationList");
    const markAllButton = container.querySelector("#markAllNotificationsRead");
    const detailModal = container.querySelector("#notificationDetailModal");
    const detailTitle = container.querySelector("#notificationDetailTitle");
    const detailMessage = container.querySelector("#notificationDetailMessage");
    const detailPriority = container.querySelector("#notificationDetailPriority");
    const detailDate = container.querySelector("#notificationDetailDate");
    const openTaskButton = container.querySelector("#openNotificationTask");
    if (!bell || !panel || !list || !markAllButton) return;

    const client = window.supabaseClient;
    const userId = user.id;
    let notifications = [];
    let loadError = "";
    const loadNotifications = async () => {
        const { data, error } = await client
            .from("notifications")
            .select("notification_id, task_id, title, message, type, priority, is_read, created_at, dedupe_key")
            .eq("user_id", userId)
            .order("created_at", { ascending: false })
            .limit(100);
        if (error) throw error;
        notifications = data || [];
        return notifications;
    };
    const openPanel = async () => {
        panel.hidden = false;
        bell.setAttribute("aria-expanded", "true");
        try {
            await loadNotifications();
            loadError = "";
        } catch (error) {
            console.error("Không thể làm mới thông báo:", error);
            loadError = "Không thể tải thông báo mới. Hãy thử lại.";
        }
        renderAppNotificationCenter(notifications, container, loadError);
    };
    const closePanel = () => {
        panel.hidden = true;
        bell.setAttribute("aria-expanded", "false");
    };
    const closeDetail = () => {
        if (detailModal) detailModal.hidden = true;
    };
    const openDetail = notification => {
        if (!detailModal || !detailTitle || !detailMessage || !detailPriority || !detailDate) return;
        detailTitle.textContent = notification.title || "Thông báo";
        detailMessage.textContent = notification.message || "";
        detailPriority.textContent = `Mức độ: ${
            { low: "Thấp", normal: "Bình thường", high: "Cao", urgent: "Khẩn cấp" }[
                notification.priority
            ] || "Bình thường"
        }`;
        detailDate.textContent = new Intl.DateTimeFormat(
            window.AppI18n?.locale || "vi-VN",
            { dateStyle: "medium", timeStyle: "short" }
        ).format(new Date(notification.created_at));
        if (openTaskButton) {
            openTaskButton.hidden = !notification.task_id;
            openTaskButton.dataset.taskId = notification.task_id || "";
        }
        detailModal.hidden = false;
        container.querySelector("#closeNotificationDetail")?.focus();
    };

    bell.addEventListener("click", () => {
        if (panel.hidden) openPanel();
        else closePanel();
    });
    markAllButton.addEventListener("click", async () => {
        markAllButton.disabled = true;
        try {
            const hadUnread = notifications.some(notification => !notification.is_read);
            const { error } = await client
                .from("notifications")
                .update({ is_read: true, read_at: new Date().toISOString() })
                .eq("user_id", userId)
                .eq("is_read", false);
            if (error) throw error;
            await loadNotifications();
            if (hadUnread && notifications.some(notification => !notification.is_read)) {
                throw new Error("Một số thông báo vẫn chưa được đánh dấu. Kiểm tra quyền RLS.");
            }
            loadError = "";
            renderAppNotificationCenter(notifications, container);
        } catch (error) {
            console.error("Không thể cập nhật trạng thái thông báo:", error);
            loadError = "Không thể lưu trạng thái đã đọc. Kiểm tra quyền UPDATE của RLS.";
            renderAppNotificationCenter(notifications, container, loadError);
        } finally {
            markAllButton.disabled = !notifications.some(notification => !notification.is_read);
        }
    });
    list.addEventListener("click", async event => {
        if (!(event.target instanceof Element)) return;
        const item = event.target.closest("[data-notification-id]");
        if (!item) return;
        let notification = notifications.find(value =>
            value.notification_id === item.dataset.notificationId
        );
        if (!notification) return;
        try {
            if (!notification.is_read) {
                const { error } = await client
                    .from("notifications")
                    .update({ is_read: true, read_at: new Date().toISOString() })
                    .eq("notification_id", notification.notification_id)
                    .eq("user_id", userId);
                if (error) throw error;
                await loadNotifications();
                const refreshedNotification = notifications.find(value =>
                    value.notification_id === item.dataset.notificationId
                );
                if (!refreshedNotification?.is_read) {
                    throw new Error("Thông báo chưa được đánh dấu đã đọc. Kiểm tra quyền RLS.");
                }
                notification = refreshedNotification;
            }
            loadError = "";
            renderAppNotificationCenter(notifications, container, loadError);
        } catch (error) {
            console.error("Không thể mở thông báo:", error);
            loadError = "Không thể lưu trạng thái đã đọc. Kiểm tra quyền UPDATE của RLS.";
            renderAppNotificationCenter(notifications, container, loadError);
        }
        openDetail(notification);
    });
    container.querySelector("#closeNotificationDetail")?.addEventListener("click", closeDetail);
    container.querySelector("#dismissNotificationDetail")?.addEventListener("click", closeDetail);
    detailModal?.addEventListener("click", event => {
        if (event.target === detailModal) closeDetail();
    });
    openTaskButton?.addEventListener("click", () => {
        const taskId = openTaskButton.dataset.taskId;
        if (!taskId) return;
        const target = new URL("task-list.html", window.location.href);
        target.searchParams.set("taskId", taskId);
        target.searchParams.set("scrollToTask", "1");
        window.location.href = target.href;
    });
    document.addEventListener("click", event => {
        if (!container.contains(event.target) && !panel.contains(event.target)) closePanel();
    });
    document.addEventListener("keydown", event => {
        if (event.key === "Escape") {
            if (detailModal && !detailModal.hidden) closeDetail();
            else closePanel();
        }
    });

    if (!client?.from) {
        loadError = "Không tìm thấy kết nối Supabase.";
        renderAppNotificationCenter(notifications, container, loadError);
        return;
    }

    try {
        await loadNotifications();
        const generated = [];
        let activeTaskIds = [];
        if (user.memberId) {
            const { data: assignments, error: assignmentError } = await client
                .from("task_assignments")
                .select("task_id, member_id, assignment_state, is_done")
                .eq("member_id", user.memberId);
            if (assignmentError) throw assignmentError;

            const taskIds = [...new Set((assignments || []).map(item => String(item.task_id)))];
            let tasks = [];
            if (taskIds.length) {
                const tasksResult = await client.from("tasks").select(`
                        task_id, event_id, task_title, package_deadline_date,
                        package_deadline_time, package_deadline_at, is_cancelled, submission_label
                    `).in("task_id", taskIds);
                if (tasksResult.error) throw tasksResult.error;
                const eventIds = [...new Set((tasksResult.data || [])
                    .map(task => task.event_id)
                    .filter(eventId => eventId != null)
                    .map(String))];
                const eventsResult = eventIds.length
                    ? await client.from("events")
                        .select("event_id, is_completed")
                        .in("event_id", eventIds)
                    : { data: [], error: null };
                if (eventsResult.error) throw eventsResult.error;
                const activeEventIds = new Set((eventsResult.data || [])
                    .filter(event => event.is_completed !== true)
                    .map(event => String(event.event_id)));
                tasks = (tasksResult.data || []).filter(task =>
                    task.event_id != null &&
                    activeEventIds.has(String(task.event_id)) &&
                    task.is_cancelled !== true
                );
            }

            const assignmentsByTask = new Map();
            (assignments || []).forEach(assignment => {
                const taskKey = String(assignment.task_id);
                const taskAssignments = assignmentsByTask.get(taskKey) || [];
                taskAssignments.push(assignment);
                assignmentsByTask.set(taskKey, taskAssignments);
            });

            const snapshotKey = `mediatask_assignment_snapshot_v1:${userId}`;
            const previousSnapshot = localStorage.getItem(snapshotKey);
            const previousTaskIds = previousSnapshot === null
                ? null
                : new Set(JSON.parse(previousSnapshot).map(String));
            activeTaskIds = tasks.map(task => String(task.task_id));

            tasks.forEach(task => {
                const taskId = String(task.task_id);
                const ownAssignments = assignmentsByTask.get(taskId) || [];
                const isIncomplete = ownAssignments.some(assignment => !isAssignmentComplete(assignment));
                const title = task.task_title || task.submission_label || task.task_id;
                const deadlineKey = task.package_deadline_at ||
                    `${task.package_deadline_date || ""}T${task.package_deadline_time || ""}`;

                if (previousTaskIds && !previousTaskIds.has(taskId) && isIncomplete) {
                    generated.push({
                        task_id: taskId,
                        type: "task_assigned",
                        title: "Bạn vừa được giao công việc",
                        message: title,
                        dedupe_key: `task_assigned:${taskId}`
                    });
                }

                if (!isIncomplete) return;
                const deadlineState = getTaskDeadlineState(task);
                if (!deadlineState) return;

                const type = deadlineState.type === "overdue"
                    ? "deadline_overdue"
                    : "deadline_reminder";
                const message = deadlineState.type === "overdue"
                    ? `${title} đã quá hạn (${formatNotificationDeadline(task)}).`
                    : `${title} sắp đến hạn (${formatNotificationDeadline(task)}).`;
                generated.push({
                    task_id: taskId,
                    type,
                    title: deadlineState.type === "overdue" ? "Công việc quá hạn" : "Deadline sắp đến",
                    message,
                    dedupe_key: `${type}:${taskId}:${deadlineKey}`
                });
            });
        } else {
            loadError = "Tài khoản chưa được liên kết với thành viên.";
        }

        const generatedKeys = [...new Set(generated.map(item => item.dedupe_key))];
        let existingKeys = new Set();
        if (generatedKeys.length) {
            const { data, error } = await client
                .from("notifications")
                .select("dedupe_key")
                .eq("user_id", userId)
                .in("dedupe_key", generatedKeys);
            if (error) throw error;
            existingKeys = new Set((data || []).map(item => item.dedupe_key));
            const newNotifications = generated
                .filter(item => !existingKeys.has(item.dedupe_key))
                .map(item => ({
                    ...item,
                    user_id: userId,
                    member_id: user.memberId,
                    priority: "normal"
                }));
            if (newNotifications.length) {
                const { error: insertError } = await client
                    .from("notifications")
                    .insert(newNotifications);
                if (insertError) throw insertError;
            }
        }

        if (user.memberId) {
            localStorage.setItem(
                `mediatask_assignment_snapshot_v1:${userId}`,
                JSON.stringify(activeTaskIds)
            );
        }
        await loadNotifications();
        renderAppNotificationCenter(notifications, container, loadError);
        const newlyCreated = generated.filter(notification =>
            !existingKeys.has(notification.dedupe_key)
        );
        const popupSessionKey = `mediatask_notification_popup_v1:${userId}`;
        let popupShown = false;
        try {
            popupShown = sessionStorage.getItem(popupSessionKey) === "shown";
        } catch (error) {
            console.error("Không thể đọc trạng thái popup thông báo:", error);
        }
        const unreadNotifications = notifications.filter(notification => !notification.is_read);
        if (unreadNotifications.length && (newlyCreated.length || !popupShown)) {
            try {
                sessionStorage.setItem(popupSessionKey, "shown");
            } catch (error) {
                console.error("Không thể lưu trạng thái popup thông báo:", error);
            }
            const firstUnread = newlyCreated.length
                ? notifications.find(item => item.dedupe_key === newlyCreated[0].dedupe_key)
                : unreadNotifications[0];
            showAppNotificationToast(firstUnread, unreadNotifications.length, openPanel);
        }
    } catch (error) {
        console.error("Không thể tải thông báo:", error);
        loadError = "Không thể tải thông báo. Hãy thử tải lại trang.";
        renderAppNotificationCenter(notifications, container, loadError);
    }
}

window.renderAppUser = function (user) {
    if (!user) return;

    const name = user.name || user.email?.split("@")[0] || "Thành viên";
    const role = user.role || "Thành viên";
    const nameElement = document.querySelector("#userName");
    const roleElement = document.querySelector("#userRole");
    const avatarElement = document.querySelector("#userAvatar");
    const settingsName = document.querySelector("#notificationAccountName");
    const settingsRole = document.querySelector("#notificationAccountRole");
    const settingsAvatar = document.querySelector("#notificationAccountAvatar");

    if (nameElement) nameElement.textContent = name;
    if (roleElement) roleElement.textContent = role;
    if (avatarElement) avatarElement.textContent = getUserInitials(name) || "?";
    if (settingsName) settingsName.textContent = name;
    if (settingsRole) settingsRole.textContent = role;
    if (settingsAvatar) settingsAvatar.textContent = getUserInitials(name) || "?";
};

window.renderChatHistory = function (conversations) {
    const section = document.getElementById("chatHistorySection");
    const list = document.getElementById("chatHistoryList");
    const clearButton = document.getElementById("chatHistoryClear");
    if (!section || !list) return;
    // Tài khoản thành viên không có phần lịch sử trò chuyện ở sidebar.
    if (window.appUser?.role === "Thành viên") {
        section.hidden = true;
        return;
    }

    const savedConversations = Array.isArray(conversations) ? conversations : [];
    list.innerHTML = "";
    section.hidden = !savedConversations.length;
    if (clearButton) clearButton.hidden = !savedConversations.length;
    if (!savedConversations.length) return;

    const currentPage = location.pathname.split("/").pop().replace(".html", "");
    const closeContextMenu = () => {
        list.querySelectorAll(".chat-history-context-menu").forEach(menu => menu.hidden = true);
    };
    if (!list.dataset.contextMenuEvents) {
        document.addEventListener("click", event => {
            if (!event.target.closest(".chat-history-context-menu")) closeContextMenu();
        });
        document.addEventListener("keydown", event => {
            if (event.key === "Escape") closeContextMenu();
        });
        document.addEventListener("contextmenu", event => {
            if (!event.target.closest(".chat-history-item")) closeContextMenu();
        });
        list.dataset.contextMenuEvents = "true";
    }
    savedConversations.forEach(conversation => {
        if (!conversation?.id || !conversation.title) return;

        const row = document.createElement("div");
        row.className = "chat-history-row";

        const item = document.createElement("a");
        item.className = "chat-history-item";
        item.href = `dashboard.html?conversation=${encodeURIComponent(conversation.id)}`;
        item.title = conversation.title;
        item.setAttribute("aria-label", conversation.title);

        const icon = document.createElement("i");
        icon.setAttribute("data-lucide", "message-square");

        const title = document.createElement("span");
        title.textContent = conversation.title;

        item.append(icon, title);
        item.addEventListener("click", event => {
            if (currentPage !== "dashboard") return;
            if (typeof window.openChatConversation !== "function") return;

            event.preventDefault();
            window.openChatConversation(conversation.id);
        });

        item.addEventListener("contextmenu", event => {
            event.preventDefault();
            closeContextMenu();
            contextMenu.hidden = false;
            const menuWidth = 190;
            const menuHeight = 80;
            contextMenu.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8))}px`;
            contextMenu.style.top = `${Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8))}px`;
        });

        const contextMenu = document.createElement("div");
        contextMenu.className = "chat-history-context-menu";
        contextMenu.hidden = true;
        contextMenu.setAttribute("role", "menu");
        const renameButton = document.createElement("button");
        renameButton.className = "chat-history-context-rename";
        renameButton.type = "button";
        renameButton.setAttribute("role", "menuitem");
        renameButton.title = "Đổi tên cuộc trò chuyện";
        renameButton.setAttribute("aria-label", `Đổi tên cuộc trò chuyện: ${conversation.title}`);
        const renameIcon = document.createElement("i");
        renameIcon.setAttribute("data-lucide", "pencil");
        const renameLabel = document.createElement("span");
        renameLabel.textContent = "Đổi tên";
        renameButton.append(renameIcon, renameLabel);
        renameButton.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            closeContextMenu();
            startDashboardRename(item, title, conversation);
        });
        const deleteButton = document.createElement("button");
        deleteButton.className = "chat-history-context-delete";
        deleteButton.type = "button";
        deleteButton.setAttribute("role", "menuitem");
        deleteButton.title = "Xóa cuộc trò chuyện";
        deleteButton.setAttribute("aria-label", `Xóa cuộc trò chuyện: ${conversation.title}`);
        const deleteIcon = document.createElement("i");
        deleteIcon.setAttribute("data-lucide", "trash-2");
        const deleteLabel = document.createElement("span");
        deleteLabel.textContent = "Xóa cuộc trò chuyện";
        deleteButton.append(deleteIcon, deleteLabel);
        deleteButton.addEventListener("click", async event => {
            event.preventDefault();
            event.stopPropagation();
            closeContextMenu();
            const confirmed = window.AppFeedback?.confirm
                ? await window.AppFeedback.confirm({
                    title: "Xóa cuộc trò chuyện",
                    message: `Bạn có chắc chắn muốn xóa cuộc trò chuyện "${conversation.title}" không?`,
                    confirmText: "Xóa",
                    cancelText: "Hủy",
                    tone: "danger"
                })
                : window.confirm(`Bạn có chắc chắn muốn xóa cuộc trò chuyện "${conversation.title}" không?`);
            if (!confirmed) return;

            try {
                const userId = window.appUser?.id;
                if (!userId) throw new Error("Không xác định được tài khoản đang đăng nhập.");
                await window.AIConversationStore.remove(userId, conversation.id);
                const remaining = savedConversations.filter(item => item.id !== conversation.id);
                window.GeminiService?.setSavedConversations(remaining);
                window.renderChatHistory(remaining);
                window.dispatchEvent(new CustomEvent("ai-conversations-deleted", {
                    detail: { ids: [conversation.id] }
                }));
            } catch (error) {
                console.error("Không thể xóa cuộc trò chuyện:", error);
                const msg = `Không thể xóa cuộc trò chuyện: ${error.message || "Lỗi Supabase."}`;
                if (window.AppFeedback?.toast) window.AppFeedback.toast(msg, "error");
                else window.alert(msg);
            }
        });

        contextMenu.append(renameButton, deleteButton);
        row.append(item, contextMenu);
        list.appendChild(row);
    });

    if (window.lucide) window.lucide.createIcons();
};

// Đổi tên 1 cuộc chat Dashboard ngay trong danh sách: bấm "Đổi tên" ở
// menu chuột phải -> tiêu đề thành ô nhập, Enter/lưu hoặc bấm ra ngoài
// thì lưu, Esc hủy.
function startDashboardRename(item, titleEl, conversation) {
    if (item.querySelector("input")) return;
    const input = document.createElement("input");
    input.type = "text";
    input.className = "chat-history-rename-input";
    input.value = conversation.title;
    input.maxLength = 100;
    input.setAttribute("aria-label", "Tên mới của cuộc trò chuyện");
    titleEl.replaceWith(input);
    input.focus();
    input.select();
    let settled = false;
    const cancel = () => {
        if (settled) return;
        settled = true;
        input.replaceWith(titleEl);
    };
    const commit = async () => {
        if (settled) return;
        const value = input.value.trim();
        if (!value) {
            if (window.AppFeedback?.toast) window.AppFeedback.toast("Tên cuộc trò chuyện không được để trống.", "error");
            else window.alert("Tên cuộc trò chuyện không được để trống.");
            input.focus();
            return;
        }
        if (value === conversation.title) { cancel(); return; }
        settled = true;
        input.disabled = true;
        try {
            const userId = window.appUser?.id;
            if (!userId) throw new Error("Không xác định được tài khoản đang đăng nhập.");
            await window.AIConversationStore.rename(userId, conversation.id, value);
            conversation.title = value;
            titleEl.textContent = value;
            item.title = value;
            item.setAttribute("aria-label", value);
            input.replaceWith(titleEl);
        } catch (error) {
            console.error("Không thể đổi tên cuộc trò chuyện:", error);
            const msg = `Không thể đổi tên: ${error.message || "Lỗi Supabase."}`;
            if (window.AppFeedback?.toast) window.AppFeedback.toast(msg, "error");
            else window.alert(msg);
            input.replaceWith(titleEl);
        }
    };
    input.addEventListener("click", event => event.stopPropagation());
    input.addEventListener("keydown", event => {
        event.stopPropagation();
        if (event.key === "Enter") commit();
        else if (event.key === "Escape") cancel();
    });
    input.addEventListener("blur", () => { if (!settled) commit(); });
}

const SIDEBAR_COLLAPSED_KEY = "mediatask_sidebar_collapsed";

function initializeSidebarCollapse(container) {
    const brandToggle = container.querySelector("#sidebarBrandToggle");
    let launcher = container.querySelector("#sidebarCollapseLauncher");
    const mobileBackdrop = container.querySelector("#sidebarMobileBackdrop");
    const isMobile = () => window.matchMedia("(max-width: 600px)").matches;

    container.querySelectorAll(".menu-item").forEach(item => {
        const label = item.querySelector("span")?.textContent?.trim();
        if (label) item.title = label;
    });

    if (launcher) {
        document.body.appendChild(launcher);
    } else {
        launcher = document.querySelector("#sidebarCollapseLauncher");
    }
    if (mobileBackdrop) document.body.appendChild(mobileBackdrop);
    let wasMobile = isMobile();

    const updateToggleLabels = () => {
        const mobileOpen = document.body.classList.contains("mobile-sidebar-open");
        const label = isMobile()
            ? mobileOpen ? "Đóng menu" : "Mở toàn bộ menu"
            : document.body.classList.contains("sidebar-collapsed")
                ? "Mở sidebar"
                : "Thu gọn sidebar";
        brandToggle?.setAttribute("aria-label", label);
        brandToggle?.setAttribute("title", label);
        launcher?.setAttribute("aria-label", isMobile() ? "Mở toàn bộ menu" : "Mở sidebar");
        launcher?.setAttribute("title", isMobile() ? "Mở toàn bộ menu" : "Mở sidebar");
        if (isMobile()) {
            brandToggle?.setAttribute("aria-expanded", String(mobileOpen));
            launcher?.setAttribute("aria-expanded", String(mobileOpen));
        }
    };

    const setCollapsed = collapsed => {
        document.body.classList.toggle("sidebar-collapsed", collapsed);
        document.documentElement.classList.toggle("sidebar-collapsed", collapsed);
        brandToggle?.setAttribute("aria-expanded", "true");
        launcher?.setAttribute("aria-expanded", String(!collapsed));
        updateToggleLabels();

        try {
            localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
        } catch (error) {
            console.warn("Không thể lưu trạng thái thu gọn sidebar:", error);
        }
    };

    const setMobileHidden = (hidden, shouldFocus = true) => {
        document.body.classList.toggle("mobile-sidebar-hidden", hidden);
        document.documentElement.classList.toggle("mobile-sidebar-hidden", hidden);
        document.body.classList.remove("mobile-sidebar-open");
        document.documentElement.classList.remove("mobile-sidebar-open");
        if (mobileBackdrop) mobileBackdrop.hidden = true;
        brandToggle?.setAttribute("aria-expanded", String(!hidden));
        launcher?.setAttribute("aria-expanded", String(!hidden));
        updateToggleLabels();
        if (shouldFocus) (hidden ? launcher : brandToggle)?.focus();
    };

    const setMobileOpen = (open, shouldFocus = true) => {
        document.body.classList.toggle("mobile-sidebar-open", open);
        document.documentElement.classList.toggle("mobile-sidebar-open", open);
        document.body.classList.toggle("mobile-sidebar-hidden", !open);
        document.documentElement.classList.toggle("mobile-sidebar-hidden", !open);
        if (mobileBackdrop) mobileBackdrop.hidden = !open;
        updateToggleLabels();
        if (shouldFocus) (open ? brandToggle : launcher)?.focus();
    };

    brandToggle?.addEventListener("click", () => {
        if (isMobile()) {
            setMobileOpen(!document.body.classList.contains("mobile-sidebar-open"));
            return;
        }
        setCollapsed(!document.body.classList.contains("sidebar-collapsed"));
    });

    launcher?.addEventListener("click", () => {
        if (isMobile()) {
            setMobileOpen(true);
            return;
        }
        setCollapsed(false);
    });
    mobileBackdrop?.addEventListener("click", () => setMobileOpen(false));
    document.addEventListener("keydown", event => {
        if (event.key === "Escape" && document.body.classList.contains("mobile-sidebar-open")) {
            setMobileOpen(false);
        }
    });
    window.addEventListener("resize", () => {
        const mobileNow = isMobile();
        if (!mobileNow) {
            document.body.classList.remove("mobile-sidebar-open");
            document.documentElement.classList.remove("mobile-sidebar-open");
            if (mobileBackdrop) mobileBackdrop.hidden = true;
            if (document.body.classList.contains("mobile-sidebar-hidden")) {
                setMobileHidden(false, false);
            }
        } else if (!wasMobile) {
            setMobileOpen(false, false);
        }
        wasMobile = mobileNow;
        updateToggleLabels();
    });

    let isCollapsed = false;
    try {
        isCollapsed = localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
    } catch (error) {
        console.warn("Không thể đọc trạng thái thu gọn sidebar:", error);
    }
    setCollapsed(isCollapsed);
    if (isMobile()) setMobileOpen(false, false);
}

function initializeChatHistoryToggle(container) {
    const toggle = container.querySelector("#chatHistoryToggle");
    const list = container.querySelector("#chatHistoryList");
    const clearButton = container.querySelector("#chatHistoryClear");
    if (!toggle || !list) return;

    const updateToggle = () => {
        const isCollapsed = list.hidden;
        toggle.setAttribute("aria-expanded", String(!isCollapsed));
        toggle.setAttribute("aria-label", isCollapsed
            ? "Hiện lịch sử trò chuyện"
            : "Ẩn lịch sử trò chuyện");
        toggle.title = isCollapsed ? "Hiện lịch sử trò chuyện" : "Ẩn lịch sử trò chuyện";
        window.lucide?.createIcons();
    };

    try {
        list.hidden = localStorage.getItem("mediatask_chat_history_collapsed") === "true";
    } catch (error) {
        console.warn("Không thể đọc trạng thái lịch sử trò chuyện:", error);
    }

    toggle.addEventListener("click", () => {
        list.hidden = !list.hidden;
        try {
            localStorage.setItem("mediatask_chat_history_collapsed", String(list.hidden));
        } catch (error) {
            console.warn("Không thể lưu trạng thái lịch sử trò chuyện:", error);
        }
        updateToggle();
    });

    clearButton?.addEventListener("click", async () => {
        const confirmed = window.AppFeedback?.confirm
            ? await window.AppFeedback.confirm({
                title: "Xóa toàn bộ lịch sử chat",
                message: "Bạn có chắc chắn muốn xóa toàn bộ lịch sử chat trên trang chủ không?",
                confirmText: "Xóa tất cả",
                cancelText: "Hủy",
                tone: "danger"
            })
            : window.confirm("Bạn có chắc chắn muốn xóa toàn bộ lịch sử chat trên trang chủ không?");
        if (!confirmed) return;

        try {
            const userId = window.appUser?.id;
            if (!userId) throw new Error("Không xác định được tài khoản đang đăng nhập.");
            const deletedIds = await window.AIConversationStore.removeAll(userId);
            const remaining = (window.GeminiService?.getSavedConversations() || [])
                .filter(conversation => conversation.id.startsWith("ace_"));
            window.GeminiService?.setSavedConversations(remaining);
            window.renderChatHistory([]);
            window.dispatchEvent(new CustomEvent("ai-conversations-deleted", {
                detail: { ids: deletedIds }
            }));
        } catch (error) {
            console.error("Không thể xóa lịch sử chat trang chủ:", error);
            const msg = `Không thể xóa lịch sử chat: ${error.message || "Lỗi Supabase."}`;
            if (window.AppFeedback?.toast) window.AppFeedback.toast(msg, "error");
            else window.alert(msg);
        }
    });
    updateToggle();
}

window.AIConversationStore = {
    // Danh sách nhẹ cho sidebar: chỉ id/tiêu đề/sự kiện liên kết, KHÔNG tải
    // cột messages (nặng: chứa cả bảng timeline + văn bản tệp đính kèm).
    // Nội dung tin nhắn tải riêng từng cuộc khi mở (get) để mở nhanh.
    async list(userId) {
        const client = window.supabaseClient;
        if (!client?.from || !userId) {
            throw new Error("Không thể xác định tài khoản để tải lịch sử trò chuyện.");
        }

        const { data, error } = await client
            .from("ai_conversations")
            .select("id, title, active_event_id, created_at, updated_at")
            .eq("user_id", userId)
            .order("updated_at", { ascending: false })
            .limit(100);
        if (error) throw error;

        return (data || []).map(conversation => ({
            id: conversation.id,
            title: conversation.title,
            messages: [],
            activeEventId: conversation.active_event_id || null,
            createdAt: conversation.created_at,
            updatedAt: conversation.updated_at
        }));
    },

    // Tải đầy đủ 1 cuộc trò chuyện (kèm tin nhắn) khi người dùng mở nó.
    async get(userId, conversationId) {
        const client = window.supabaseClient;
        if (!client?.from || !userId || !conversationId) {
            throw new Error("Không thể xác định cuộc trò chuyện cần mở.");
        }

        const { data, error } = await client
            .from("ai_conversations")
            .select("id, title, messages, active_event_id, created_at, updated_at")
            .eq("user_id", userId)
            .eq("id", conversationId)
            .maybeSingle();
        if (error) throw error;
        if (!data) return null;

        return {
            id: data.id,
            title: data.title,
            messages: Array.isArray(data.messages) ? data.messages : [],
            activeEventId: data.active_event_id || null,
            createdAt: data.created_at,
            updatedAt: data.updated_at
        };
    },

    async save(userId, conversation) {
        const client = window.supabaseClient;
        if (!client?.from || !userId) {
            throw new Error("Không thể xác định tài khoản để lưu lịch sử trò chuyện.");
        }

        const { error } = await client
            .from("ai_conversations")
            .upsert({
                id: conversation.id,
                user_id: userId,
                title: conversation.title || "Cuộc trò chuyện",
                messages: Array.isArray(conversation.messages) ? conversation.messages : [],
                active_event_id: conversation.activeEventId || null,
                updated_at: conversation.updatedAt || new Date().toISOString()
            }, { onConflict: "user_id,id" });
        if (error) throw error;
    },

    async remove(userId, conversationId) {
        const client = window.supabaseClient;
        if (!client?.from || !userId || !conversationId) {
            throw new Error("Không thể xác định cuộc trò chuyện cần xóa.");
        }

        const { error } = await client
            .from("ai_conversations")
            .delete()
            .eq("user_id", userId)
            .eq("id", conversationId);
        if (error) throw error;
    },

    // Đổi tên: chỉ đổi title, KHÔNG đụng updated_at để thứ tự
    // danh sách (xếp theo updated_at) không bị xáo.
    async rename(userId, conversationId, title) {
        const client = window.supabaseClient;
        if (!client?.from || !userId || !conversationId) {
            throw new Error("Không thể xác định cuộc trò chuyện cần đổi tên.");
        }
        const clean = String(title || "").trim().slice(0, 100);
        if (!clean) throw new Error("Tên cuộc trò chuyện không được để trống.");

        const { error } = await client
            .from("ai_conversations")
            .update({ title: clean })
            .eq("user_id", userId)
            .eq("id", conversationId);
        if (error) throw error;
        return clean;
    },

    // Dashboard-only: ai_conversations không còn chứa cuộc ACE (ace_*)
    // nữa, ACE đã chuyển sang user_widget_state.conversations.
    async removeAll(userId) {
        const client = window.supabaseClient;
        if (!client?.from || !userId) {
            throw new Error("Không thể xác định tài khoản để xóa lịch sử.");
        }

        const allIds = [];
        for (let offset = 0; ; offset += 500) {
            const { data, error } = await client
                .from("ai_conversations")
                .select("id")
                .eq("user_id", userId)
                .order("id", { ascending: true })
                .range(offset, offset + 499);
            if (error) throw error;
            allIds.push(...(data || []).map(row => row.id));
            if (!data || data.length < 500) break;
        }

        const ids = allIds;
        for (let offset = 0; offset < ids.length; offset += 100) {
            const { error } = await client
                .from("ai_conversations")
                .delete()
                .eq("user_id", userId)
                .in("id", ids.slice(offset, offset + 100));
            if (error) throw error;
        }
        return ids;
    }
};


// ACE chatbot: lưu riêng ở public.user_widget_state, 1 dòng / 1 user,
// cột conversations JSONB chứa tối đa 20 cuộc, mới nhất trước.
// Mỗi cuộc: { id ("ace_..."), title, messages, activeEventId, updatedAt }.
// Cột messages được đồng bộ = messages của cuộc mới nhất (tương thích ngược).
// Dashboard vẫn dùng AIConversationStore / ai_conversations.
window.AceWidgetStore = {
    _normalize(conversation) {
        if (!conversation?.id || typeof conversation.title !== "string" ||
            !Array.isArray(conversation.messages)) return null;
        return {
            id: String(conversation.id),
            title: conversation.title,
            messages: conversation.messages.filter(message =>
                (message?.role === "user" || message?.role === "assistant") &&
                typeof message.content === "string"
            ),
            activeEventId: conversation.activeEventId || conversation.active_event_id || null,
            updatedAt: conversation.updatedAt || conversation.updated_at || new Date().toISOString()
        };
    },

    async _loadRaw(userId) {
        const client = window.supabaseClient;
        if (!client?.from || !userId) {
            throw new Error("Không thể xác định tài khoản để tải lịch sử trò chuyện ACE.");
        }
        const { data, error } = await client
            .from("user_widget_state")
            .select("conversations")
            .eq("user_id", userId)
            .maybeSingle();
        if (error) throw error;
        return Array.isArray(data?.conversations) ? data.conversations : [];
    },

    async _saveAll(userId, conversations) {
        const client = window.supabaseClient;
        if (!client?.from || !userId) {
            throw new Error("Không thể xác định tài khoản để lưu lịch sử trò chuyện ACE.");
        }
        const now = new Date().toISOString();
        const { error } = await client
            .from("user_widget_state")
            .upsert({
                user_id: userId,
                is_first_chat: false,
                last_visit: now,
                messages: conversations[0]?.messages || [],
                conversations,
                updated_at: now
            }, { onConflict: "user_id" });
        if (error) throw error;
    },

    async list(userId) {
        const raw = await this._loadRaw(userId);
        return raw
            .map(conversation => this._normalize(conversation))
            .filter(Boolean)
            .filter(conversation => conversation.messages.length)
            .sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""))
            .slice(0, 20);
    },

    async save(userId, conversation) {
        const normalized = this._normalize(conversation);
        if (!normalized) throw new Error("Cuộc trò chuyện ACE không đúng định dạng.");
        const all = await this.list(userId);
        const merged = [
            normalized,
            ...all.filter(item => item.id !== normalized.id)
        ].slice(0, 20);
        await this._saveAll(userId, merged);
    },

    async remove(userId, conversationId) {
        if (!userId || !conversationId) {
            throw new Error("Không thể xác định cuộc trò chuyện ACE cần xóa.");
        }
        const all = await this.list(userId);
        await this._saveAll(userId, all.filter(item => item.id !== conversationId));
    },

    // Đổi tên: chỉ đổi title, KHÔNG đụng updatedAt để thứ tự
    // danh sách không bị xáo.
    async rename(userId, conversationId, title) {
        if (!userId || !conversationId) {
            throw new Error("Không thể xác định cuộc trò chuyện ACE cần đổi tên.");
        }
        const clean = String(title || "").trim().slice(0, 100);
        if (!clean) throw new Error("Tên cuộc trò chuyện không được để trống.");
        const all = await this.list(userId);
        const found = all.find(item => item.id === conversationId);
        if (!found) throw new Error("Không tìm thấy cuộc trò chuyện ACE.");
        found.title = clean;
        await this._saveAll(userId, all);
        return clean;
    },

    async removeAll(userId) {
        if (!userId) {
            throw new Error("Không thể xác định tài khoản để xóa lịch sử ACE.");
        }
        await this._saveAll(userId, []);
        return [];
    }
};

window.loadChatHistory = async function (user) {
    if (!user?.id) {
        window.renderChatHistory([]);
        return [];
    }
    // Tài khoản thành viên không có phần lịch sử trò chuyện ở sidebar.
    if (user.role === "Thành viên") {
        window.renderChatHistory([]);
        return [];
    }

    try {
        // ai_conversations giờ chỉ còn chat Dashboard, không còn cuộc ACE.
        const conversations = await window.AIConversationStore.list(user.id);
        window.GeminiService?.setSavedConversations(conversations);
        window.renderChatHistory(conversations);
        const syncStatus = document.getElementById("chatSyncStatus");
        if (syncStatus?.dataset.state === "error") {
            syncStatus.hidden = true;
            syncStatus.textContent = "";
        }
        return conversations;
    } catch (error) {
        console.error("Không thể tải lịch sử trò chuyện từ Supabase:", error);
        window.renderChatHistory([]);
        const syncStatus = document.getElementById("chatSyncStatus");
        if (syncStatus) {
            syncStatus.textContent = `Không thể tải lịch sử từ Supabase: ${error.message || "Lỗi Supabase."}`;
            syncStatus.dataset.state = "error";
            syncStatus.hidden = false;
        }
        return [];
    }
};

async function initializeAceChatbot(container, user) {
    const widget = container.querySelector("#aceChatbotWidget");
    const launcher = container.querySelector("#aceChatbotLauncher");
    const panel = container.querySelector("#aceChatbotPanel");
    const backButton = container.querySelector("#aceChatbotBack");
    const newChatButton = container.querySelector("#aceChatbotNewChat");
    const historyNewButton = container.querySelector("#aceChatbotHistoryNew");
    const historyView = container.querySelector("#aceChatbotHistory");
    const historyEmpty = container.querySelector("#aceChatbotHistoryEmpty");
    const historyList = container.querySelector("#aceChatbotHistoryList");
    const clearHistoryButton = container.querySelector("#aceChatbotClearHistory");
    const minimizeButton = container.querySelector("#aceChatbotMinimize");
    const resetButton = container.querySelector("#aceChatbotReset");
    const messages = container.querySelector("#aceChatbotMessages");
    const form = container.querySelector("#aceChatbotForm");
    const input = container.querySelector("#aceChatbotInput");
    const sendButton = container.querySelector("#aceChatbotSendButton");
    const status = container.querySelector("#aceChatbotStatus");
    if (!widget || !launcher || !panel || !backButton || !newChatButton || !historyView ||
        !historyEmpty || !historyList ||
        !minimizeButton || !resetButton ||
        !messages || !form || !input || !sendButton || !status || !user?.id) return;

    const initialMessages = messages.innerHTML;
    const storageKey = `aecpt_ace_conversations:${user.id}`;
    const conversationHistory = [];
    const currentMessages = [];
    let conversations = [];
    let currentConversationId = null;
    let isSending = false;
    let requestController = null;
    let historyStorageError = "";

    // Việc 9 — Dùng 1 lần là xoá hết: gợi ý ACE chỉ hiện cho tới khi
    // người dùng dùng 1 gợi ý (bấm chip rồi gửi), sau đó xoá hẳn khỏi
    // khung chat và không hiện lại nữa (kể cả chat mới hay tải lại trang).
    // Cờ lưu theo từng tài khoản trong localStorage.
    const ACE_SUGGESTIONS_USED_KEY = `mediatask_ace_suggestions_used:${user.id}`;
    let suggestionInUse = false;
    const aceSuggestionsUsed = () => {
        try { return localStorage.getItem(ACE_SUGGESTIONS_USED_KEY) === "1"; } catch (_) { return false; }
    };
    const removeAceSuggestions = persist => {
        messages.querySelector(".ace-chatbot-suggestions")?.remove();
        if (persist) {
            try { localStorage.setItem(ACE_SUGGESTIONS_USED_KEY, "1"); } catch (error) {
                console.warn("Không thể lưu trạng thái gợi ý ACE:", error);
            }
        }
    };
    // Khôi phục khung chat ban đầu, nhưng không khôi phục gợi ý đã xoá.
    const restoreInitialMessages = () => {
        messages.innerHTML = initialMessages;
        if (aceSuggestionsUsed()) removeAceSuggestions(false);
    };
    if (aceSuggestionsUsed()) removeAceSuggestions(false);

    const setStatus = message => {
        status.textContent = message;
        status.hidden = !message;
    };
    const formatHistoryTime = date => {
        if (Number.isNaN(date.getTime())) return "";
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
        const dayDiff = Math.round((startOfToday - startOfDate) / 86400000);
        const time = date.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
        if (dayDiff === 0) return time;
        if (dayDiff === 1) return `Hôm qua ${time}`;
        if (dayDiff < 7) return `${["CN", "T2", "T3", "T4", "T5", "T6", "T7"][date.getDay()]} ${time}`;
        return date.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" });
    };
    // Xem trước trong danh sách chat là văn bản thuần: gỡ ký tự Markdown
    // (**đậm**, `code`, # tiêu đề, gạch đầu dòng, dấu | của bảng) cho sạch.
    const stripAceMarkdown = text => String(text || "")
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/\*\*(.*?)\*\*/g, "$1")
        .replace(/\*(.*?)\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/^\s{0,3}#{1,6}\s+/gm, "")
        .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/gm, "")
        .replace(/\s+(-{3,}|\*{3,}|_{3,})\s*$/gm, "")
        .replace(/\s-{3,}\s/g, " ")
        .replace(/^\s*[-*]\s+/gm, "")
        .replace(/^\s*\d+[.)]\s+/gm, "")
        .replace(/\|/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const renderHistory = () => {
        historyList.replaceChildren();
        historyEmpty.hidden = conversations.length > 0;
        if (clearHistoryButton) clearHistoryButton.hidden = !conversations.length;
        conversations.forEach(conversation => {
            const row = document.createElement("div");
            row.className = "ace-chatbot-history-row";

            const openButton = document.createElement("button");
            openButton.type = "button";
            openButton.className = "ace-chatbot-history-item";

            const avatar = document.createElement("img");
            avatar.className = "ace-chatbot-history-avatar";
            avatar.src = "../assets/chatbot_logo-no-background.png";
            avatar.alt = "";
            avatar.setAttribute("aria-hidden", "true");

            const copy = document.createElement("span");
            copy.className = "ace-chatbot-history-copy";
            const top = document.createElement("span");
            top.className = "ace-chatbot-history-top";
            const title = document.createElement("strong");
            title.textContent = conversation.title;
            const date = document.createElement("small");
            date.className = "ace-chatbot-history-time";
            date.textContent = formatHistoryTime(new Date(conversation.updatedAt));
            top.append(title, date);
            const lastMessage = (conversation.messages || []).filter(m => typeof m.content === "string").at(-1);
            const preview = document.createElement("small");
            preview.className = "ace-chatbot-history-preview";
            preview.textContent = lastMessage
                ? `${lastMessage.role === "user" ? "Bạn: " : "ACE: "}${stripAceMarkdown(lastMessage.content)}`
                : "";
            copy.append(top, preview);
            openButton.append(avatar, copy);
            openButton.addEventListener("click", () => {
                if (isSending) return;
                currentConversationId = conversation.id;
                const validMessages = conversation.messages.filter(message =>
                    (message.role === "user" || message.role === "assistant") &&
                    typeof message.content === "string"
                );
                currentMessages.splice(0, currentMessages.length, ...validMessages);
                conversationHistory.splice(0, conversationHistory.length, ...validMessages.slice(-8));
                messages.replaceChildren();
                currentMessages.forEach(message => appendMessage(message.role, message.content));
                messages.querySelector(".ace-chatbot-suggestions")?.setAttribute("hidden", "");
                setView("thread");
                setStatus("");
            });

            const renameButton = document.createElement("button");
            renameButton.type = "button";
            renameButton.className = "ace-chatbot-history-rename";
            renameButton.title = "Đổi tên cuộc trò chuyện";
            renameButton.setAttribute("aria-label", `Đổi tên cuộc trò chuyện: ${conversation.title}`);
            const renameIcon = document.createElement("i");
            renameIcon.setAttribute("data-lucide", "pencil");
            renameButton.appendChild(renameIcon);
            renameButton.addEventListener("click", () => {
                if (isSending) return;
                if (title.parentElement.querySelector("input")) return;
                const input = document.createElement("input");
                input.type = "text";
                input.className = "ace-chatbot-history-rename-input";
                input.value = conversation.title;
                input.maxLength = 100;
                input.setAttribute("aria-label", "Tên mới của cuộc trò chuyện");
                title.replaceWith(input);
                input.focus();
                input.select();
                let settled = false;
                const cancel = () => {
                    if (settled) return;
                    settled = true;
                    input.replaceWith(title);
                };
                const commit = async () => {
                    if (settled) return;
                    const value = input.value.trim();
                    if (!value) {
                        setStatus("Tên cuộc trò chuyện không được để trống.");
                        input.focus();
                        return;
                    }
                    if (value === conversation.title) { cancel(); return; }
                    settled = true;
                    input.disabled = true;
                    try {
                        await window.AceWidgetStore.rename(user.id, conversation.id, value);
                        conversation.title = value;
                        title.textContent = value;
                        renameButton.setAttribute("aria-label", `Đổi tên cuộc trò chuyện: ${value}`);
                        try {
                            localStorage.setItem(storageKey, JSON.stringify(conversations));
                        } catch (error) {
                            console.error("Không thể lưu lịch sử trò chuyện ACE:", error);
                        }
                        input.replaceWith(title);
                    } catch (error) {
                        console.error("Không thể đổi tên cuộc trò chuyện ACE:", error);
                        setStatus(`Không thể đổi tên: ${error.message || "Lỗi Supabase."}`);
                        input.replaceWith(title);
                    }
                };
                input.addEventListener("click", event => event.stopPropagation());
                input.addEventListener("keydown", event => {
                    event.stopPropagation();
                    if (event.key === "Enter") commit();
                    else if (event.key === "Escape") cancel();
                });
                input.addEventListener("blur", () => { if (!settled) commit(); });
            });

            const deleteButton = document.createElement("button");
            deleteButton.type = "button";
            deleteButton.className = "ace-chatbot-history-delete";
            deleteButton.title = "Xóa cuộc trò chuyện";
            deleteButton.setAttribute("aria-label", `Xóa cuộc trò chuyện: ${conversation.title}`);
            const deleteIcon = document.createElement("i");
            deleteIcon.setAttribute("data-lucide", "trash-2");
            deleteButton.appendChild(deleteIcon);
            deleteButton.addEventListener("click", async () => {
                if (isSending) return;
                const confirmed = window.AppFeedback?.confirm
                    ? await window.AppFeedback.confirm({
                        title: "Xóa cuộc trò chuyện",
                        message: `Bạn có chắc chắn muốn xóa cuộc trò chuyện "${conversation.title}" không?`,
                        confirmText: "Xóa",
                        cancelText: "Hủy",
                        tone: "danger"
                    })
                    : window.confirm(`Bạn có chắc chắn muốn xóa cuộc trò chuyện "${conversation.title}" không?`);
                if (!confirmed) return;

                try {
                    await window.AceWidgetStore.remove(user.id, conversation.id);
                    conversations = conversations.filter(item => item.id !== conversation.id);
                    localStorage.setItem(storageKey, JSON.stringify(conversations));
                    if (currentConversationId === conversation.id) {
                        currentConversationId = null;
                        currentMessages.length = 0;
                        conversationHistory.length = 0;
                        restoreInitialMessages();
                    }
                    renderHistory();
                    setStatus("");
                } catch (error) {
                    console.error("Không thể xóa cuộc trò chuyện ACE:", error);
                    setStatus(`Không thể xóa cuộc trò chuyện: ${error.message || "Lỗi Supabase."}`);
                }
            });

            row.append(openButton, renameButton, deleteButton);
            historyList.appendChild(row);
        });
        window.lucide?.createIcons();
    };
    const persistCurrentConversation = async () => {
        if (!currentMessages.length) return false;
        const firstPrompt = currentMessages.find(message => message.role === "user")?.content || "Cuộc trò chuyện";
        const conversation = {
            id: currentConversationId || `ace_${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            title: firstPrompt.replace(/\s+/g, " ").slice(0, 60),
            updatedAt: new Date().toISOString(),
            messages: currentMessages.slice(-40)
        };
        currentConversationId = conversation.id;
        conversations = [
            conversation,
            ...conversations.filter(item => item.id !== conversation.id)
        ].slice(0, 20);
        try {
            localStorage.setItem(storageKey, JSON.stringify(conversations));
        } catch (error) {
            console.error("Không thể lưu lịch sử trò chuyện ACE:", error);
        }
        renderHistory();

        try {
            await window.AceWidgetStore.save(user.id, conversation);
            historyStorageError = "";
            return true;
        } catch (error) {
            console.error("Không thể đồng bộ lịch sử trò chuyện ACE:", error);
            historyStorageError = `Không thể đồng bộ lịch sử với tài khoản: ${error.message || "Lỗi Supabase."}`;
            setStatus(historyStorageError);
            return false;
        }
    };
    const syncComposer = () => {
        input.disabled = isSending;
        sendButton.disabled = isSending;
        resetButton.disabled = false;
        resetButton.setAttribute("aria-label", isSending ? "Dừng phản hồi" : "Bắt đầu lại");
        resetButton.title = isSending ? "Dừng phản hồi" : "Bắt đầu lại";
        const icon = document.createElement("i");
        icon.setAttribute("data-lucide", isSending ? "square" : "rotate-ccw");
        resetButton.replaceChildren(icon);
        window.lucide?.createIcons();
    };
    // Kiểu Messenger: 2 màn hình — "list" (danh sách đoạn chat) và "thread" (đoạn chat đang mở).
    const setView = view => {
        const isList = view === "list";
        historyView.hidden = !isList;
        messages.hidden = isList;
        form.hidden = isList;
        backButton.hidden = isList;
        newChatButton.hidden = !isList;
        resetButton.hidden = isList;
        if (!isList) messages.scrollTo({ top: messages.scrollHeight });
    };
    const startNewChat = () => {
        conversationHistory.length = 0;
        currentMessages.length = 0;
        currentConversationId = null;
        suggestionInUse = false;
        restoreInitialMessages();
        input.value = "";
        input.style.height = "";
        setView("thread");
        setStatus("");
        syncComposer();
        input.focus();
        refreshAceSuggestions();
    };
    const setOpen = isOpen => {
        panel.hidden = !isOpen;
        panel.setAttribute("aria-hidden", String(!isOpen));
        launcher.setAttribute("aria-expanded", String(isOpen));
        launcher.hidden = isOpen; // mở khung chat thì nút ACE biến mất, thu nhỏ thì hiện lại
        if (isOpen) {
            renderHistory();
            setView("list");
        }
    };
    // ACE trả lời bằng Markdown (đậm, gạch đầu dòng, bảng...). Render thành
    // HTML đã escape như khung chat Dashboard (formatMessage) thay vì hiện
    // nguyên văn ký tự ** hay |...| trong bong bóng chat.
    const escapeAceHTML = text => String(text).replace(/[&<>"']/g, char => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
    })[char]);
    const formatAceMessage = content => {
        if (!content) return "";
        let safe = escapeAceHTML(content);
        safe = safe.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
        safe = safe.replace(/\*(.*?)\*/g, "<em>$1</em>");
        safe = safe.replace(/`([^`]+)`/g, "<code>$1</code>");
        const lines = safe.split("\n");
        const out = [];
        const splitRow = line => line.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());
        const isSeparator = line => {
            const cells = splitRow(line);
            return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
        };
        let listTag = null;
        const closeList = () => { if (listTag) { out.push(`</${listTag}>`); listTag = null; } };
        for (let i = 0; i < lines.length; i++) {
            const trimmed = lines[i].trim();
            if (trimmed.startsWith("|") && i + 1 < lines.length && isSeparator(lines[i + 1])) {
                closeList();
                const header = splitRow(lines[i]);
                const rows = [];
                let j = i + 2;
                while (j < lines.length && lines[j].trim().startsWith("|")) {
                    rows.push(splitRow(lines[j]));
                    j++;
                }
                const headHTML = header.map(h => `<th>${h || ""}</th>`).join("");
                const bodyHTML = rows.map(r => `<tr>${r.map(c => `<td>${c || ""}</td>`).join("")}</tr>`).join("");
                out.push(`<div class="md-table-wrap"><table class="md-table"><thead><tr>${headHTML}</tr></thead><tbody>${bodyHTML}</tbody></table></div>`);
                i = j - 1;
                continue;
            }
            if (!trimmed) { closeList(); continue; }
            if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) { closeList(); out.push('<hr class="ace-md-hr">'); continue; }
            const bullet = trimmed.match(/^[-*]\s+(.*)$/);
            const numbered = trimmed.match(/^\d+[.)]\s+(.*)$/);
            if (bullet || numbered) {
                const tag = numbered ? "ol" : "ul";
                if (listTag !== tag) { closeList(); out.push(`<${tag} class="ace-md-list">`); listTag = tag; }
                out.push(`<li>${(bullet || numbered)[1]}</li>`);
                continue;
            }
            closeList();
            const heading = trimmed.match(/^#{1,3}\s+(.*)$/);
            out.push(heading ? `<p class="ace-md-heading">${heading[1]}</p>` : `<p>${lines[i]}</p>`);
        }
        closeList();
        return out.join("");
    };
    const appendMessage = (role, content) => {
        const message = document.createElement("div");
        message.className = `ace-chatbot-message ace-chatbot-message-${role}`;
        if (role === "assistant") {
            message.innerHTML = formatAceMessage(content);
        } else {
            message.textContent = content;
        }
        messages.appendChild(message);
        messages.scrollTo({ top: messages.scrollHeight, behavior: "smooth" });
    };

    // Gợi ý động: task sắp tới (3 ngày) của từng người trong sự kiện active.
    // Lỗi hoặc không có task thì giữ nguyên 4 chip tĩnh trong sidebar.html.
    const vnDateString = offsetDays => {
        const d = new Date(Date.now() + 7 * 3600 * 1000 + offsetDays * 86400000);
        return d.toISOString().slice(0, 10);
    };
    const formatShortDate = iso => {
        const parts = String(iso || "").split("-");
        return parts.length === 3 ? `${parts[2]}/${parts[1]}` : iso;
    };
    async function refreshAceSuggestions() {
        if (aceSuggestionsUsed()) { removeAceSuggestions(false); return; }
        const box = messages.querySelector(".ace-chatbot-suggestions");
        if (!box || box.hidden || !user?.memberId || !window.supabaseClient) return;
        try {
            const db = window.supabaseClient;
            const { data: events, error: eventError } = await db.from("events")
                .select("event_id,event_label").eq("status", "active").eq("is_completed", false).limit(1);
            if (eventError || !events?.length) return;
            const { data: tasks, error: taskError } = await db.from("tasks")
                .select("task_id,task_no,task_title,package_deadline_date,post_done,status")
                .eq("event_id", events[0].event_id)
                .or("is_cancelled.is.null,is_cancelled.eq.false")
                .lte("package_deadline_date", vnDateString(3))
                .order("package_deadline_date", { ascending: true });
            if (taskError || !tasks?.length) return;
            const upcoming = tasks.filter(t => !(t.post_done || t.status === "completed"));
            if (!upcoming.length) return;
            const ids = upcoming.map(t => t.task_id);
            const { data: assigns } = await db.from("task_assignments")
                .select("task_id,member_id,assignment_state").in("task_id", ids);
            const byTask = new Map();
            (assigns || []).filter(a => a.assignment_state === "assigned" && a.member_id)
                .forEach(a => {
                    if (!byTask.has(a.task_id)) byTask.set(a.task_id, []);
                    byTask.get(a.task_id).push(String(a.member_id));
                });
            const isLeader = user.role === "Trưởng nhóm";
            const mine = upcoming.filter(t => (byTask.get(t.task_id) || []).includes(String(user.memberId)));
            const chips = [];
            mine.slice(0, 4).forEach(t => {
                const deadline = t.package_deadline_date ? `hạn ${formatShortDate(t.package_deadline_date)}` : "chưa có hạn";
                chips.push({ label: `${t.task_title} — ${deadline}`, prompt: `Task "${t.task_title}" ${deadline}, tiến độ thế nào? Phụ thuộc task nào?` });
            });
            if (isLeader) {
                const others = upcoming.filter(t => !(byTask.get(t.task_id) || []).includes(String(user.memberId)));
                if (others.length) chips.push({ label: `Cả nhóm: ${others.length} task sắp tới hạn`, prompt: "Liệt kê các công việc của cả nhóm hạn trong 3 ngày tới kèm người phụ trách và phụ thuộc." });
            }
            if (!chips.length) {
                chips.push({ label: "Task 3 ngày tới của tôi", prompt: "Liệt kê các công việc của tôi hạn trong 3 ngày tới kèm phụ thuộc." });
            }
            box.replaceChildren(...chips.map(chip => {
                const button = document.createElement("button");
                button.type = "button";
                button.dataset.prompt = chip.prompt;
                button.textContent = chip.label;
                return button;
            }));
        } catch (error) {
            console.error("Không thể tải gợi ý ACE:", error);
        }
    }

    // ACE Actions: thẻ xác nhận + thực hiện thao tác (chỉ sau khi user bấm Đồng ý).
    const ACE_STATUS_LABELS = { not_started: "Chưa bắt đầu", in_progress: "Đang thực hiện", pending_review: "Chờ duyệt", completed: "Hoàn thành", cancelled: "Đã hủy" };
    async function aceTaskTitle(taskId) {
        if (!taskId) return "";
        try {
            const { data } = await window.supabaseClient.from("tasks").select("task_title").eq("task_id", taskId).limit(1);
            return data?.[0]?.task_title || taskId;
        } catch { return taskId; }
    }
    async function aceMemberLabel(memberId) {
        if (!memberId) return "";
        try {
            const { data } = await window.supabaseClient.from("members").select("member_label").eq("member_id", memberId).limit(1);
            return data?.[0]?.member_label || memberId;
        } catch { return memberId; }
    }
    function describeAceAction(action, title) {
        switch (action.type) {
            case "update_progress": {
                const parts = [`Đổi tiến độ "${title}"`];
                if (action.status) parts.push(`sang "${ACE_STATUS_LABELS[action.status] || action.status}"`);
                if (action.progress != null) parts.push(`đạt ${action.progress}%`);
                return `${parts.join(" ")}?`;
            }
            case "update_status":
                return `Đổi trạng thái "${title}" sang "${ACE_STATUS_LABELS[action.status] || action.status}"?`;
            case "complete_task":
                return `Đánh dấu hoàn thành "${title}"?`;
            case "create_task": {
                const bits = [`Tạo công việc mới "${action.title}"`];
                if (action.deadline_date) bits.push(`hạn ${formatShortDate(action.deadline_date)}${action.deadline_time ? ` ${action.deadline_time}` : ""}`);
                return `${bits.join(", ")}?`;
            }
            case "update_deadline":
                return `Đổi deadline "${title}" sang ${action.deadline_date}${action.deadline_time ? ` ${action.deadline_time}` : ""}?`;
            case "reassign_task":
                return `Đổi người phụ trách "${title}"?`;
            case "delete_task":
                return `Xóa (ẩn) công việc "${title}"?`;
            default:
                return "Thực hiện thao tác này?";
        }
    }
    async function executeAceAction(action) {
        const db = window.supabaseClient;
        if (!db) throw new Error("Chưa kết nối được Supabase.");
        const isLeader = user.role === "Trưởng nhóm";
        const taskId = action.task_id;
        const fail = (error, fallback) => { throw new Error(error?.message || fallback); };
        // Đánh dấu nguồn thay đổi cho nhật ký: các ghi dữ liệu của ACE mang nguồn "ace"
        try { await db.rpc("begin_change_context", { p_source: "ace" }); } catch { /* bỏ qua nếu lỗi */ }
        try {
        switch (action.type) {
            case "update_progress":
            case "update_status": {
                if (action.status) {
                    if (isLeader) {
                        const { error } = await db.from("tasks").update({ status: action.status }).eq("task_id", taskId);
                        if (error) fail(error, "Không cập nhật được trạng thái công việc.");
                        const { error: assignError } = await db.from("task_assignments")
                            .update({ assignment_state: action.status, is_done: action.status === "completed" }).eq("task_id", taskId);
                        if (assignError) console.error("[ACE] Không đồng bộ được phân công:", assignError);
                    } else {
                        const { data, error } = await db.from("task_assignments")
                            .update({ assignment_state: action.status, is_done: action.status === "completed" })
                            .eq("task_id", taskId).eq("member_id", user.memberId).select("task_id");
                        if (error) fail(error, "Không cập nhật được trạng thái công việc.");
                        if (!data?.length) throw new Error("Không có phân công nào được cập nhật. Kiểm tra quyền truy cập.");
                    }
                }
                if (action.progress != null) {
                    const { error } = await db.from("tasks").update({ progress: action.progress }).eq("task_id", taskId);
                    if (error) fail(error, "Không cập nhật được % tiến độ.");
                }
                return `tiến độ "${await aceTaskTitle(taskId)}" đã cập nhật.`;
            }
            case "complete_task": {
                const { error } = await db.from("tasks").update({ status: "completed", progress: 100 }).eq("task_id", taskId);
                if (error) fail(error, "Không đánh dấu hoàn thành được.");
                await db.from("task_assignments").update({ assignment_state: "completed", is_done: true }).eq("task_id", taskId);
                return `"${await aceTaskTitle(taskId)}" đã hoàn thành.`;
            }
            case "create_task": {
                const { data: latest } = await db.from("tasks").select("task_no").eq("event_id", action.event_id)
                    .order("task_no", { ascending: false }).limit(1);
                const nextNo = (latest?.[0]?.task_no || 0) + 1;
                const newId = `T${String(nextNo).padStart(3, "0")}`;
                const role = action.role || "general";
                const taskType = role.includes("content") ? "OnPage"
                    : (role.includes("photo") || role.includes("video") || role.includes("editor") ? "Media" : "Product");
                const { error } = await db.from("tasks").insert({
                    task_id: newId, task_no: nextNo, event_id: action.event_id,
                    task_title: action.title, task_type: taskType,
                    submission_label: `${nextNo}. ${action.title}`,
                    description: "Phụ thuộc: Không.",
                    package_deadline_date: action.deadline_date || null,
                    package_deadline_time: action.deadline_time || null,
                    is_cancelled: false, post_done: false, status: "not_started", progress: 0
                });
                if (error) fail(error, "Không tạo được công việc.");
                if (action.member_id) {
                    const { error: assignError } = await db.from("task_assignments").insert({
                        task_id: newId, role, member_id: action.member_id,
                        backup_member_id: null, assignment_state: "assigned", is_done: false
                    });
                    if (assignError) console.error("[ACE] Không phân công được task mới:", assignError);
                }
                return `đã tạo công việc "${action.title}" (${newId}).`;
            }
            case "update_deadline": {
                const patch = { package_deadline_date: action.deadline_date };
                if (action.deadline_time != null) patch.package_deadline_time = action.deadline_time;
                const { error } = await db.from("tasks").update(patch).eq("task_id", taskId);
                if (error) fail(error, "Không đổi được deadline.");
                return `deadline "${await aceTaskTitle(taskId)}" đã đổi sang ${action.deadline_date}${action.deadline_time ? ` ${action.deadline_time}` : ""}.`;
            }
            case "reassign_task": {
                const { data: rows } = await db.from("task_assignments").select("task_id,role").eq("task_id", taskId);
                const role = action.role || rows?.[0]?.role || "general";
                if (rows?.length) {
                    const { error } = await db.from("task_assignments").update({ member_id: action.member_id })
                        .eq("task_id", taskId).eq("role", role);
                    if (error) fail(error, "Không đổi được người phụ trách.");
                } else {
                    const { error } = await db.from("task_assignments").insert({
                        task_id: taskId, role, member_id: action.member_id,
                        backup_member_id: null, assignment_state: "assigned", is_done: false
                    });
                    if (error) fail(error, "Không phân công được.");
                }
                return `đã đổi người phụ trách "${await aceTaskTitle(taskId)}" sang ${await aceMemberLabel(action.member_id)}.`;
            }
            case "delete_task": {
                const { error } = await db.from("tasks").update({ is_cancelled: true }).eq("task_id", taskId);
                if (error) fail(error, "Không xóa được công việc.");
                return `đã ẩn công việc "${await aceTaskTitle(taskId)}".`;
            }
            default:
                throw new Error(`ACE chưa hỗ trợ thao tác "${action.type}".`);
        }
        } finally {
            try { await db.rpc("begin_change_context", { p_source: "manual" }); } catch { /* bỏ qua nếu lỗi */ }
        }
    }
    const appendAceActionResult = text => {
        appendMessage("assistant", text);
        currentMessages.push({ role: "assistant", content: text });
        conversationHistory.push({ role: "assistant", content: text });
        persistCurrentConversation();
    };
    async function showAceActionConfirm(action) {
        const card = document.createElement("div");
        card.className = "ace-action-confirm";
        const title = action.task_id ? await aceTaskTitle(action.task_id) : "";
        const summary = document.createElement("p");
        summary.textContent = describeAceAction(action, title);
        if (action.type === "reassign_task") {
            summary.textContent = `Đổi người phụ trách "${title}" sang ${await aceMemberLabel(action.member_id)}?`;
        }
        const buttons = document.createElement("div");
        buttons.className = "ace-action-confirm-buttons";
        const okButton = document.createElement("button");
        okButton.type = "button";
        okButton.className = "ace-action-confirm-ok";
        okButton.textContent = "Đồng ý, thực hiện";
        const cancelButton = document.createElement("button");
        cancelButton.type = "button";
        cancelButton.textContent = "Hủy";
        okButton.addEventListener("click", async () => {
            okButton.disabled = true;
            cancelButton.disabled = true;
            setStatus("ACE đang thực hiện...");
            try {
                const done = await executeAceAction(action);
                card.remove();
                appendAceActionResult(`Đã thực hiện: ${done}`);
            } catch (error) {
                console.error("ACE không thực hiện được thao tác:", error);
                card.remove();
                appendAceActionResult(`Không thực hiện được: ${error.message || "Lỗi không xác định."}`);
            } finally {
                setStatus("");
            }
        });
        cancelButton.addEventListener("click", () => {
            card.remove();
            appendAceActionResult("Đã hủy thao tác.");
        });
        buttons.append(okButton, cancelButton);
        card.append(summary, buttons);
        messages.appendChild(card);
        messages.scrollTo({ top: messages.scrollHeight, behavior: "smooth" });
    }

    launcher.addEventListener("click", () => setOpen(panel.hidden));
    minimizeButton.addEventListener("click", () => setOpen(false));
    backButton.addEventListener("click", () => {
        if (isSending) return;
        renderHistory();
        setView("list");
    });
    newChatButton.addEventListener("click", () => {
        if (isSending) return;
        startNewChat();
    });
    historyNewButton?.addEventListener("click", () => {
        if (isSending) return;
        startNewChat();
    });
    clearHistoryButton?.addEventListener("click", async () => {
        if (isSending) return;
        const confirmed = window.AppFeedback?.confirm
            ? await window.AppFeedback.confirm({
                title: "Xóa toàn bộ lịch sử ACE",
                message: "Bạn có chắc chắn muốn xóa toàn bộ lịch sử trò chuyện với ACE không?",
                confirmText: "Xóa tất cả",
                cancelText: "Hủy",
                tone: "danger"
            })
            : window.confirm("Bạn có chắc chắn muốn xóa toàn bộ lịch sử trò chuyện với ACE không?");
        if (!confirmed) return;

        try {
            await window.AceWidgetStore.removeAll(user.id);
            conversations = [];
            currentConversationId = null;
            currentMessages.length = 0;
            conversationHistory.length = 0;
            localStorage.setItem(storageKey, JSON.stringify(conversations));
            restoreInitialMessages();
            renderHistory();
            setView("list");
            setStatus("");
        } catch (error) {
            console.error("Không thể xóa lịch sử trò chuyện ACE:", error);
            setStatus(`Không thể xóa lịch sử: ${error.message || "Lỗi Supabase."}`);
        }
    });
    resetButton.addEventListener("click", () => {
        if (isSending) {
            requestController?.abort();
            setStatus("Đang dừng phản hồi...");
            return;
        }
        startNewChat();
    });
    widget.addEventListener("click", event => {
        if (!(event.target instanceof Element)) return;
        const promptButton = event.target.closest("[data-prompt]");
        if (isSending || !promptButton || !widget.contains(promptButton)) return;
        input.value = promptButton.dataset.prompt || "";
        suggestionInUse = true;
        setStatus("");
        input.focus();
    });
    input.addEventListener("input", () => {
        setStatus("");
        input.style.height = "37px";
        input.style.height = `${Math.min(input.scrollHeight, 96)}px`;
    });
    input.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        if (!sendButton.disabled) form.requestSubmit();
    });
    form.addEventListener("submit", async event => {
        event.preventDefault();
        const promptText = input.value.trim();
        if (!promptText || isSending) return;

        const history = conversationHistory.slice(-8);
        const controller = new AbortController();
        requestController = controller;
        input.value = "";
        input.style.height = "";
        setStatus("ACE đang suy nghĩ...");
        isSending = true;
        syncComposer();
        appendMessage("user", promptText);
        currentMessages.push({ role: "user", content: promptText });
        await persistCurrentConversation();
        if (suggestionInUse) {
            // Việc 9: dùng 1 gợi ý thì xoá hết gợi ý, không hiện lại nữa.
            removeAceSuggestions(true);
            suggestionInUse = false;
        } else {
            messages.querySelector(".ace-chatbot-suggestions")?.setAttribute("hidden", "");
        }
        try {
            const session = (await window.supabaseClient?.auth?.getSession())?.data?.session;
            const accessToken = session?.access_token;
            if (!accessToken) {
                throw new Error("Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.");
            }
            const response = await fetch("/api/ace-chat", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${accessToken}`
                },
                body: JSON.stringify({
                    messages: [...history, { role: "user", content: promptText }],
                    context: {
                        name: user.name || "",
                        role: user.role || "",
                        page: document.body?.dataset?.page || "",
                        // Sự kiện đang chọn trên giao diện để ACE trả lời đúng sự kiện đó.
                        eventId: window.GeminiService?.getActiveEventId?.() ||
                            localStorage.getItem("mediatask_active_event_id") || "",
                        // ID cuộc chat để server gắn sessionId cho trace Langfuse,
                        // gom các lượt cùng một cuộc thành một phiên. persistCurrentConversation
                        // ở trên đã sinh id ổn định cho cuộc mới trước khi gửi.
                        conversationId: currentConversationId || ""
                    }
                }),
                signal: controller.signal
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result?.reply) {
                throw new Error(result?.error || `Máy chủ trả lỗi (${response.status}).`);
            }

            conversationHistory.push(
                { role: "user", content: promptText },
                { role: "assistant", content: result.reply }
            );
            appendMessage("assistant", result.reply);
            currentMessages.push({ role: "assistant", content: result.reply });
            if (result?.action) showAceActionConfirm(result.action);
            if (await persistCurrentConversation()) setStatus("");
        } catch (error) {
            if (controller.signal.aborted) {
                setStatus("Đã dừng phản hồi.");
            } else {
                console.error("Không thể gửi tin nhắn đến ACE:", error);
                setStatus(`Không thể kết nối ACE: ${error.message || "Lỗi không xác định."}`);
            }
        } finally {
            requestController = null;
            isSending = false;
            syncComposer();
            input.focus();
        }
    });
    document.addEventListener("keydown", event => {
        if (event.key === "Escape" && !panel.hidden) setOpen(false);
    });
    historyEmpty.hidden = false;
    let localConversations = [];
    try {
        const savedConversations = JSON.parse(localStorage.getItem(storageKey) || "[]");
        if (!Array.isArray(savedConversations)) {
            throw new Error("Dữ liệu lịch sử ACE không đúng định dạng.");
        }
        localConversations = savedConversations.filter(conversation =>
            conversation?.id &&
            typeof conversation.title === "string" &&
            Array.isArray(conversation.messages)
        ).map(conversation => ({
            ...conversation,
            id: String(conversation.id).startsWith("ace_")
                ? String(conversation.id)
                : `ace_${conversation.id}`,
            messages: conversation.messages.filter(message =>
                (message?.role === "user" || message?.role === "assistant") &&
                typeof message.content === "string"
            )
        })).filter(conversation => conversation.messages.length);
    } catch (error) {
        console.error("Không thể tải lịch sử trò chuyện ACE:", error);
        historyStorageError = "Không thể tải lịch sử trò chuyện trên thiết bị này.";
    }
    try {
        const cloudConversations = await window.AceWidgetStore.list(user.id);
        const merged = new Map(cloudConversations.map(conversation => [conversation.id, conversation]));
        for (const localConversation of localConversations) {
            const cloudConversation = merged.get(localConversation.id);
            const localUpdatedAt = Date.parse(localConversation.updatedAt || "");
            const cloudUpdatedAt = Date.parse(cloudConversation?.updatedAt || "");
            if (!cloudConversation || localUpdatedAt > cloudUpdatedAt) {
                merged.set(localConversation.id, localConversation);
                await window.AceWidgetStore.save(user.id, localConversation);
            }
        }
        conversations = [...merged.values()]
            .sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""))
            .slice(0, 20);
        localStorage.setItem(storageKey, JSON.stringify(conversations));
    } catch (error) {
        console.error("Không thể tải/đồng bộ lịch sử trò chuyện ACE:", error);
        historyStorageError = `Không thể đồng bộ lịch sử với tài khoản: ${error.message || "Lỗi Supabase."}`;
        conversations = localConversations.slice(0, 20);
    }
    renderHistory();
    setView("list");
    syncComposer();
    setStatus(historyStorageError || "");
    window.addEventListener("pageshow", () => {
        if (isSending) return;
        syncComposer();
        setStatus(historyStorageError || "");
    });
}

window.loadAppUser = async function () {
    const client = window.supabaseClient;
    if (!client) {
        throw new Error("Không tìm thấy kết nối Supabase.");
    }

    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw sessionError;
    if (!sessionData.session) {
        window.location.replace("login.html");
        return null;
    }

    const { data: { user }, error: authError } = await client.auth.getUser();
    if (authError) throw authError;
    if (!user) {
        window.location.replace("login.html");
        return null;
    }

    let membership = null;
    const { data, error: membershipError } = await client
        .from("team_members")
        .select("member_id, account_role, members(member_label)")
        .eq("user_id", user.id)
        .maybeSingle();

    if (membershipError) {
        console.error("Không thể tải thông tin thành viên:", membershipError);
    } else {
        membership = data;
    }

    const name = membership?.members?.member_label ||
        user.user_metadata?.full_name ||
        user.user_metadata?.name ||
        user.email?.split("@")[0] ||
        "Thành viên";
    const accountRole = membership?.account_role || user.app_metadata?.role || "";
    const normalizedRole = String(accountRole).trim().toLowerCase();
    const roleLabels = {
        leader: "Trưởng nhóm",
        member: "Thành viên"
    };
    const userInfo = {
        id: user.id,
        memberId: membership?.member_id || null,
        email: user.email || "",
        name,
        role: roleLabels[normalizedRole] ||
            (accountRole ? String(accountRole) : membershipError ? "Không tải được vai trò" : "Chưa gán vai trò")
    };

    window.appUser = userInfo;
    try {
        if (normalizedRole === "leader" || normalizedRole === "member") {
            localStorage.setItem("mediatask_sidebar_role", normalizedRole);
        } else {
            localStorage.removeItem("mediatask_sidebar_role");
        }
    } catch (error) {
        console.warn("Không thể lưu vai trò menu:", error);
    }
    window.renderAppUser(userInfo);
    return userInfo;
};

const personalWorkspaceRequests = new Map();
window.ensurePersonalWorkspace = function (user) {
    if (!user?.id || !window.supabaseClient?.from) {
        return Promise.reject(new Error("Không thể xác định tài khoản để tải workspace."));
    }

    const cachedRequest = personalWorkspaceRequests.get(user.id);
    if (cachedRequest) return cachedRequest;

    const request = (async () => {
        const client = window.supabaseClient;
        let memberId = user.memberId || null;
        let workspaceId = user.workspaceId || null;
        if (!memberId || !workspaceId) {
            const { data: membership, error: membershipError } = await client
                .from("team_members")
                .select("member_id, workspace_id")
                .eq("user_id", user.id)
                .maybeSingle();
            if (membershipError) throw membershipError;
            memberId = membership?.member_id || null;
            workspaceId = membership?.workspace_id || null;
        }
        if (workspaceId) {
            const { data: workspace, error: workspaceError } = await client
                .from("workspaces")
                .select("workspace_id, workspace_name, created_by, created_at")
                .eq("workspace_id", workspaceId)
                .maybeSingle();
            if (workspaceError) throw workspaceError;
            if (!workspace) {
                throw new Error("Không tìm thấy workspace được liên kết với tài khoản.");
            }
            window.personalWorkspace = workspace;
            return workspace;
        }
        const findAcceptedInvitations = async query => {
            const { data, error } = await query
                .eq("status", "accepted")
                .order("responded_at", { ascending: false })
                .limit(1);
            if (error) throw error;
            return data || [];
        };

        let acceptedInvitations = [];
        if (memberId) {
            acceptedInvitations = await findAcceptedInvitations(client
                .from("workspace_invitations")
                .select("workspace_id")
                .eq("member_id", memberId));
        }
        if (!acceptedInvitations.length && user.email) {
            acceptedInvitations = await findAcceptedInvitations(client
                .from("workspace_invitations")
                .select("workspace_id")
                .eq("email", String(user.email).trim().toLowerCase()));
        }

        if (acceptedInvitations.length) {
            const { data: invitedWorkspace, error: invitedWorkspaceError } = await client
                .from("workspaces")
                .select("workspace_id, workspace_name, created_by, created_at")
                .eq("workspace_id", acceptedInvitations[0].workspace_id)
                .maybeSingle();
            if (invitedWorkspaceError) throw invitedWorkspaceError;
            if (!invitedWorkspace) {
                throw new Error("Không tìm thấy workspace của lời mời đã chấp nhận.");
            }
            window.personalWorkspace = invitedWorkspace;
            return invitedWorkspace;
        }

        const { data: existingWorkspaces, error: workspaceError } = await client
            .from("workspaces")
            .select("workspace_id, workspace_name, created_by, created_at")
            .eq("created_by", user.id)
            .order("created_at", { ascending: true })
            .limit(1);
        if (workspaceError) throw workspaceError;

        if (existingWorkspaces?.length) {
            window.personalWorkspace = existingWorkspaces[0];
            return existingWorkspaces[0];
        }

        const ownerName = user.name || user.email?.split("@")[0] || "của tôi";
        const { data: createdWorkspace, error: createError } = await client
            .from("workspaces")
            .insert({
                workspace_name: `Workspace của ${ownerName}`.slice(0, 100),
                created_by: user.id
            })
            .select("workspace_id, workspace_name, created_by, created_at")
            .single();
        if (createError) throw createError;
        if (!createdWorkspace?.workspace_id) {
            throw new Error("Database chưa trả về workspace cá nhân vừa tạo.");
        }

        window.personalWorkspace = createdWorkspace;
        return createdWorkspace;
    })();

    personalWorkspaceRequests.set(user.id, request);
    return request.catch(error => {
        personalWorkspaceRequests.delete(user.id);
        throw error;
    });
};

function initializeTutorialHelp(container, role) {
    const helpButton = document.getElementById("tutorialHelpButton");
    const modal = container.querySelector("#tutorialModal");
    const closeButton = container.querySelector("#tutorialCloseButton");
    const preview = container.querySelector("#tutorialPreview");
    const status = container.querySelector("#tutorialStatus");
    if (!helpButton || !modal || !closeButton || !preview || !status) return;

    const setStatus = message => {
        status.textContent = message;
        status.hidden = !message;
    };

    const normalizedRole = String(role || "").trim().toLowerCase();
    const tutorialFile = ["member", "team_member", "thành viên"].includes(normalizedRole)
        ? "tutorial_member"
        : ["leader", "team_leader", "trưởng nhóm"].includes(normalizedRole)
            ? "tutorial_leader"
            : null;

    const loadTutorial = async () => {
        preview.replaceChildren();
        const loadingMessage = document.createElement("p");
        loadingMessage.className = "tutorial-empty";
        loadingMessage.textContent = "Đang tải hướng dẫn…";
        preview.appendChild(loadingMessage);
        setStatus("");

        try {
            if (!tutorialFile) {
                throw new Error("Không xác định được vai trò để mở hướng dẫn.");
            }

            const response = await fetch(`../assets/${tutorialFile}`, { cache: "no-store" });
            if (!response.ok) {
                throw new Error(`Không thể tải file ${tutorialFile}: HTTP ${response.status}`);
            }

            const source = (await response.text()).replace(/^\uFEFF/, "").trim();
            const sourceUrl = new URL(source);
            if (sourceUrl.protocol !== "https:" || sourceUrl.hostname !== "docs.google.com") {
                throw new Error(`File assets/${tutorialFile} cần chứa link Google Docs hợp lệ.`);
            }

            const documentId = sourceUrl.pathname.match(/^\/document\/d\/([^/]+)/)?.[1];
            if (!documentId) {
                throw new Error(`Link trong assets/${tutorialFile} không đúng định dạng Google Docs.`);
            }

            preview.replaceChildren();
            const frame = document.createElement("iframe");
            frame.className = "tutorial-document-frame";
            frame.title = "Hướng dẫn sử dụng";
            frame.src = `https://docs.google.com/document/d/${encodeURIComponent(documentId)}/preview`;
            frame.referrerPolicy = "no-referrer";
            preview.appendChild(frame);
        } catch (error) {
            console.error("Không thể tải tutorial:", error);
            preview.replaceChildren();
            const message = document.createElement("p");
            message.className = "tutorial-error";
            message.textContent = error.message || "Không thể mở tài liệu hướng dẫn.";
            preview.appendChild(message);
            setStatus(`Kiểm tra link Google Docs trong file assets/${tutorialFile || "tutorial_member hoặc tutorial_leader"}.`);
        }
    };

    const closeModal = () => {
        modal.hidden = true;
        helpButton.setAttribute("aria-expanded", "false");
        helpButton.focus();
    };

    helpButton.addEventListener("click", async () => {
        modal.hidden = false;
        helpButton.setAttribute("aria-expanded", "true");
        closeButton.focus();
        await loadTutorial();
    });
    closeButton.addEventListener("click", closeModal);
    modal.addEventListener("click", event => {
        if (event.target === modal) closeModal();
    });
    document.addEventListener("keydown", event => {
        if (event.key === "Escape" && !modal.hidden) closeModal();
    });
}

document.addEventListener("DOMContentLoaded", async () => {
    const container = document.getElementById("sidebar-container");
    if (!container) return;

    try {
        const response = await fetch("../components/sidebar.html");
        if (!response.ok) {
            throw new Error(`Không thể tải sidebar: HTTP ${response.status}`);
        }

        container.innerHTML = await response.text();
        initializeChatHistoryToggle(container);
        initializeSidebarCollapse(container);
        const dashboardItem = container.querySelector('[data-page="dashboard"]');
        let cachedRole = null;
        try {
            cachedRole = localStorage.getItem("mediatask_sidebar_role");
        } catch (error) {
            console.warn("Không thể đọc vai trò menu đã lưu:", error);
        }
        if (cachedRole === "member") {
            dashboardItem?.remove();
            container.querySelector("#chatHistorySection")?.remove();
        } else if (cachedRole === "leader") {
            dashboardItem?.removeAttribute("hidden");
        }

        window.AppTheme?.refreshToggleButton();

        const currentPage = location.pathname
            .split("/")
            .pop()
            .replace(".html", "");
        container.querySelectorAll(".menu-item").forEach(item => {
            item.classList.toggle("active", item.dataset.page === currentPage);
        });

        if (window.lucide) window.lucide.createIcons();
        const user = await window.loadAppUser();
        if (user) {
            initializeTutorialHelp(container, user.role);
            if (user.role === "Thành viên") {
                dashboardItem?.remove();
                container.querySelector("#chatHistorySection")?.remove();
            } else {
                dashboardItem?.removeAttribute("hidden");
            }
            await window.loadChatHistory(user);
            await initializeAceChatbot(container, user);
            window.renderAppUser(user);
            try {
                await window.ensurePersonalWorkspace(user);
            } catch (workspaceError) {
                console.error("Không thể tải workspace cá nhân:", workspaceError);
            }
            await initializeAppNotificationCenter(user, container);
        }

        container.querySelector(".setting-button")?.addEventListener("click", () => {
            location.href = "setting.html";
        });
    } catch (error) {
        console.error("Không thể khởi tạo sidebar:", error);
        container.innerHTML = "<p>Không thể tải thanh điều hướng.</p>";
    }
});
