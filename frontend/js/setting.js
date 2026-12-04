document.addEventListener("DOMContentLoaded", async () => {
    document.querySelectorAll(".password-toggle").forEach((button) => {
        button.addEventListener("click", () => {
            const input = document.getElementById(button.dataset.target);
            const isHidden = input.type === "password";
            input.type = isHidden ? "text" : "password";
            const label = isHidden ? "Ẩn" : "Hiện";
            button.textContent = label;
            button.setAttribute("aria-label", isHidden ? "Ẩn mật khẩu" : "Hiện mật khẩu");
        });
    });

    const client = window.supabaseClient;
    if (!client) {
        showMessage("profileMessage", "Không kết nối được Supabase. Hãy tải lại trang.", "error");
        return;
    }

    const profileForm = document.getElementById("profileForm");
    const passwordForm = document.getElementById("passwordForm");
    const displayNameInput = document.getElementById("displayName");
    const emailInput = document.getElementById("accountEmail");
    const saveProfileButton = document.getElementById("saveProfileButton");
    const changePasswordButton = document.getElementById("changePasswordButton");
    const signOutButton = document.getElementById("signOutButton");

    function showMessage(id, message, type = "") {
        const element = document.getElementById(id);
        if (!element) return;
        element.textContent = message;
        element.classList.toggle("is-error", type === "error");
        element.classList.toggle("is-success", type === "success");
    }

    function setBusy(button, busy, busyLabel, defaultLabel) {
        button.disabled = busy;
        button.textContent = busy ? busyLabel : defaultLabel;
    }

    const { data: { user }, error: userError } = await client.auth.getUser();
    if (userError || !user) {
        window.location.replace("login.html");
        return;
    }

    const appUser = window.loadAppUser
        ? await window.loadAppUser()
        : null;

    // ===== Cài đặt thông báo (bảng notification_settings) =====
    const NOTIF_DEFAULTS = {
        inapp_task_assigned: true,
        inapp_deadline_reminder: true,
        inapp_deadline_overdue: true,
        inapp_task_comment: true,
        inapp_task_mention: true,
        email_deadline_reminder: true,
        email_daily_summary: true,
        reminder_lead_hours: 24
    };
    const notifFields = {
        notifyNewTasks: "inapp_task_assigned",
        notifyDeadlines: "inapp_deadline_reminder",
        notifyOverdue: "inapp_deadline_overdue",
        notifyComments: "inapp_task_comment",
        notifyMentions: "inapp_task_mention",
        emailReminders: "email_deadline_reminder",
        emailDailySummary: "email_daily_summary"
    };
    const notifStatus = document.getElementById("notificationSaveStatus");
    const leadSelect = document.getElementById("reminderLeadHours");
    const reminderTimeInput = document.getElementById("reminderTime");
    let notifWorkspaceId = null;
    let notifIsLeader = false;

    function setNotifStatus(message, type = "") {
        if (!notifStatus) return;
        notifStatus.textContent = message;
        notifStatus.classList.toggle("is-error", type === "error");
        notifStatus.classList.toggle("is-success", type === "success");
    }

    function syncSwitchLabel(input) {
        const state = input.closest(".setting-switch")?.querySelector(".setting-switch-state");
        if (state) state.textContent = input.checked ? "Bật" : "Tắt";
    }

    function updateReminderPreview() {
        const preview = document.getElementById("reminderPreview");
        if (!preview) return;
        const lead = leadSelect?.value || "24";
        const time = reminderTimeInput?.value || "08:00";
        preview.textContent = `Nhắc trước ${lead} giờ; email tổng hợp gửi lúc ${time} hằng ngày (Trưởng nhóm).`;
    }

    function applyNotifSettings(settings) {
        Object.entries(notifFields).forEach(([id, column]) => {
            const input = document.getElementById(id);
            if (!input) return;
            input.checked = settings[column] !== false;
            syncSwitchLabel(input);
        });
        if (leadSelect) leadSelect.value = String(settings.reminder_lead_hours || 24);
        updateReminderPreview();
    }

    function readNotifSettings() {
        const settings = {};
        Object.entries(notifFields).forEach(([id, column]) => {
            const input = document.getElementById(id);
            settings[column] = input ? input.checked : true;
        });
        settings.reminder_lead_hours = Number(leadSelect?.value || 24);
        return settings;
    }

    async function loadNotifSettings() {
        if (!appUser?.memberId) {
            setNotifStatus("Không xác định được hồ sơ thành viên để tải cài đặt thông báo.", "error");
            return;
        }
        try {
            const [{ data: settings, error: settingsError }, { data: membership }] = await Promise.all([
                client.from("notification_settings").select("*").eq("member_id", appUser.memberId).maybeSingle(),
                client.from("team_members").select("workspace_id, account_role, daily_summary_time")
                    .eq("member_id", appUser.memberId).maybeSingle()
            ]);
            if (settingsError) throw settingsError;
            notifWorkspaceId = membership?.workspace_id || null;
            notifIsLeader = String(membership?.account_role || "").toLowerCase() === "leader";
            if (reminderTimeInput && membership?.daily_summary_time) {
                reminderTimeInput.value = String(membership.daily_summary_time).slice(0, 5);
            }
            const dailyToggle = document.getElementById("emailDailySummary");
            if (!notifIsLeader) {
                if (dailyToggle) dailyToggle.disabled = true;
                if (reminderTimeInput) reminderTimeInput.disabled = true;
                const note = document.getElementById("dailySummaryNote");
                if (note) note.textContent = "Chỉ áp dụng cho Trưởng nhóm.";
            }
            applyNotifSettings({ ...NOTIF_DEFAULTS, ...(settings || {}) });
        } catch (error) {
            setNotifStatus(`Không tải được cài đặt thông báo: ${error.message}`, "error");
        }
    }

    Object.keys(notifFields).forEach((id) => {
        document.getElementById(id)?.addEventListener("change", (event) => syncSwitchLabel(event.target));
    });
    leadSelect?.addEventListener("change", updateReminderPreview);
    reminderTimeInput?.addEventListener("change", updateReminderPreview);

    document.getElementById("saveNotificationSettings")?.addEventListener("click", async () => {
        if (!appUser?.memberId) {
            setNotifStatus("Không xác định được hồ sơ thành viên.", "error");
            return;
        }
        const button = document.getElementById("saveNotificationSettings");
        setBusy(button, true, "Đang lưu…", "Lưu thay đổi");
        try {
            const payload = {
                member_id: appUser.memberId,
                workspace_id: notifWorkspaceId,
                ...readNotifSettings(),
                updated_at: new Date().toISOString()
            };
            const { error } = await client.from("notification_settings").upsert(payload, { onConflict: "member_id" });
            if (error) throw error;
            if (notifIsLeader && reminderTimeInput?.value) {
                const { error: timeError } = await client.from("team_members")
                    .update({ daily_summary_time: `${reminderTimeInput.value}:00` })
                    .eq("member_id", appUser.memberId);
                if (timeError) throw timeError;
            }
            setNotifStatus("Đã lưu cài đặt thông báo.", "success");
        } catch (error) {
            setNotifStatus(`Không lưu được cài đặt: ${error.message}`, "error");
        } finally {
            setBusy(button, false, "Đang lưu…", "Lưu thay đổi");
        }
    });

    document.getElementById("cancelNotificationSettings")?.addEventListener("click", () => {
        setNotifStatus("");
        loadNotifSettings();
    });

    document.getElementById("resetNotificationSettings")?.addEventListener("click", () => {
        applyNotifSettings({ ...NOTIF_DEFAULTS });
        if (reminderTimeInput) reminderTimeInput.value = "08:00";
        updateReminderPreview();
        setNotifStatus("Đã đặt lại về mặc định. Bấm Lưu thay đổi để áp dụng.");
    });

    loadNotifSettings();

    const metadata = user.user_metadata || {};
    displayNameInput.value = appUser?.name || metadata.full_name || metadata.name || "";
    emailInput.value = user.email || "";

    profileForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        showMessage("profileMessage", "");
        const fullName = displayNameInput.value.trim();
        if (!fullName) {
            showMessage("profileMessage", "Vui lòng nhập tên hiển thị.", "error");
            displayNameInput.focus();
            return;
        }

        setBusy(saveProfileButton, true, "Đang lưu…", "Lưu thay đổi");
        let authNameUpdated = false;
        try {
            const { data, error } = await client.auth.updateUser({ data: { full_name: fullName } });
            if (error) throw error;

            authNameUpdated = true;
            const savedName = data.user?.user_metadata?.full_name || fullName;

            if (appUser?.memberId) {
                const { data: updatedMember, error: memberError } = await client
                    .from("members")
                    .update({ member_label: savedName })
                    .eq("member_id", appUser.memberId)
                    .select("member_id");
                if (memberError) throw memberError;
                if (!updatedMember?.length) {
                    throw new Error("Không có hồ sơ thành viên nào được cập nhật. Kiểm tra quyền RLS.");
                }
            }

            displayNameInput.value = savedName;
            showMessage("profileMessage", "Đã cập nhật tên hiển thị.", "success");
            if (window.appUser) {
                window.appUser = { ...window.appUser, name: savedName };
                window.renderAppUser?.(window.appUser);
            }
        } catch (error) {
            const message = authNameUpdated
                ? `Tên tài khoản đã đổi nhưng không đồng bộ được hồ sơ thành viên: ${error.message}`
                : `Không lưu được: ${error.message}`;
            showMessage("profileMessage", message, "error");
        } finally {
            setBusy(saveProfileButton, false, "Đang lưu…", "Lưu thay đổi");
        }
    });

    passwordForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        showMessage("passwordMessage", "");
        const currentPassword = document.getElementById("currentPassword").value;
        const password = document.getElementById("newPassword").value;
        const confirmation = document.getElementById("confirmPassword").value;
        if (!currentPassword) {
            showMessage("passwordMessage", "Vui lòng nhập mật khẩu hiện tại.", "error");
            document.getElementById("currentPassword").focus();
            return;
        }
        if (password.length < 8) {
            showMessage("passwordMessage", "Mật khẩu cần có ít nhất 8 ký tự.", "error");
            return;
        }
        if (password !== confirmation) {
            showMessage("passwordMessage", "Hai mật khẩu chưa khớp.", "error");
            document.getElementById("confirmPassword").focus();
            return;
        }

        setBusy(changePasswordButton, true, "Đang cập nhật…", "Cập nhật mật khẩu");
        try {
            const { error: verifyError } = await client.auth.signInWithPassword({
                email: user.email,
                password: currentPassword
            });
            if (verifyError) {
                showMessage("passwordMessage", "Mật khẩu hiện tại không đúng.", "error");
                document.getElementById("currentPassword").focus();
                return;
            }

            const { error } = await client.auth.updateUser({ password });
            if (error) {
                showMessage("passwordMessage", `Không đổi được mật khẩu: ${error.message}`, "error");
                return;
            }

            passwordForm.reset();
            showMessage("passwordMessage", "Đã cập nhật mật khẩu.", "success");
        } catch (error) {
            console.error("Không thể cập nhật mật khẩu:", error);
            showMessage("passwordMessage", `Không đổi được mật khẩu: ${error.message}`, "error");
        } finally {
            setBusy(changePasswordButton, false, "Đang cập nhật…", "Cập nhật mật khẩu");
        }
    });

    signOutButton.addEventListener("click", async () => {
        signOutButton.disabled = true;
        showMessage("sessionMessage", "Đang đăng xuất…");
        const { error } = await client.auth.signOut();
        if (error) {
            signOutButton.disabled = false;
            showMessage("sessionMessage", `Đăng xuất chưa thành công: ${error.message}`, "error");
            return;
        }
        try {
            localStorage.removeItem("mediatask_sidebar_role");
        } catch (storageError) {
            console.warn("Không thể xóa vai trò menu đã lưu:", storageError);
        }
        window.location.replace("login.html");
    });

    if (window.lucide) window.lucide.createIcons();
});
