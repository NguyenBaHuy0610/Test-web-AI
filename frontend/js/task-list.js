/* =========================================================
   MULTIMEDIATASK - TASK LIST
   Supabase tables: tasks, task_assignments
   Note: priority, task creator, progress %, notes and files are
   not present in the supplied schema; they are not fabricated.
========================================================= */
(() => {
  "use strict";

  const CONFIG = window.TASK_LIST_CONFIG || {};
  const PAGE_SIZE = Number(CONFIG.pageSize) || 8;
  const $ = (s, root = document) => root.querySelector(s);

  const dom = {
    search: $("#taskSearch"), toggleFilters: $("#toggleTaskFilters"),
    advancedFilters: $("#advancedTaskFilters"), groupFilter: $("#groupFilter"),
    resetFilters: $("#resetTaskFilters"),
    sort: $("#taskSort"), groupTabs: [...document.querySelectorAll(".group-filter")],
    statusTabs: [...document.querySelectorAll(".status-tab")],
    total: $("#totalTasksCount"), notStarted: $("#notStartedCount"),
    inProgress: $("#inProgressCount"), completed: $("#completedCount"),
    overdue: $("#overdueTasksCount"), overdueTabCount: $("#overdueTasksTabCount"),
    overdueCard: $("#overdueTasksCard"), overdueTab: $("#overdueTasksTab"),
    teamDeadlineAlert: $("#teamDeadlineAlert"), teamDeadlineCount: $("#teamDeadlineCount"),
    teamDeadlineList: $("#teamDeadlineList"), teamDeadlineDays: $("#teamDeadlineDays"),
    teamDeadlineDaysLabel: $("#teamDeadlineDaysLabel"),
    selectAllTeamDeadlineTasks: $("#selectAllTeamDeadlineTasks"),
    remindSelectedTeamTasks: $("#remindSelectedTeamTasks"),
    teamDeadlineFeedback: $("#teamDeadlineFeedback"),
    resultInfo: $("#taskResultInfo"), tbody: $("#taskTableBody"),
    detailEventBar: $("#taskDetailEventBar"), detailBackBtn: $("#taskDetailBackBtn"),
    detailEventLabel: $("#taskDetailEventLabel"),
    tableInfo: $("#taskTableInfo"), previous: $("#previousPage"),
    next: $("#nextPage"), pageLabel: $("#currentPageLabel"),
    pageNote: $(".page-note"),
    detailModal: $("#taskDetailModal"), detailTitle: $("#detailDrawerTitle"),
    detail: $("#taskDetailContent"),
    updateButton: $("#openUpdateProgress"), progressModal: $("#updateProgressModal"),
    progressTitle: $("#progressTaskTitle"), progressGroup: $("#progressTaskGroup"),
    form: $("#updateProgressForm"), status: $("#taskStatusInput")
  };

  const state = {
    db: null, memberId: null, tasks: [], filtered: [], memberNames: new Map(), memberEmails: new Map(),
    events: [], eventsById: new Map(), detailEventId: null,
    group: "", status: "all", overdueOnly: false, isTeamLeader: false,
    currentUser: null, currentUserId: null, membershipWorkspaceId: null,
    accountRole: "",
    workspaceMemberIds: new Set(), workspaceMentionUsers: new Map(), workspaceDepartments: new Map(),
    page: 1, selected: null, detailHistory: [], selectedDeadlineTaskIds: new Set(),
    deadlineWindowDays: 3, commentRequestId: 0, commentRows: [],
    replyParentId: null, selectedCommentMentions: []
  };

  const STATUS = {
    not_started: "Chưa bắt đầu",
    in_progress: "Đang thực hiện",
    pending_review: "Chờ duyệt",
    completed: "Đã hoàn thành",
    cancelled: "Đã hủy"
  };

  function client() {
    if (window.supabaseClient?.from) return window.supabaseClient;
    try { if (typeof supabase !== "undefined" && supabase?.from) return supabase; } catch (_) {}
    return null;
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[c]);
  }

  function text(node, value) { if (node) node.textContent = value ?? "—"; }

  function dateTime(date, time) {
    if (!date) return "—";
    const d = new Date(`${date}T${time || "00:00:00"}`);
    return Number.isNaN(d.getTime()) ? esc(date) :
      new Intl.DateTimeFormat(window.AppI18n?.locale || "vi-VN", {
        day: "2-digit", month: "2-digit", year: "numeric",
        ...(time ? { hour: "2-digit", minute: "2-digit" } : {})
      }).format(d);
  }

  function deadline(task) {
    if (task.package_deadline_at) {
      const d = new Date(task.package_deadline_at);
      return Number.isNaN(d.getTime()) ? "—" :
        new Intl.DateTimeFormat(window.AppI18n?.locale || "vi-VN", {
          day: "2-digit", month: "2-digit", year: "numeric",
          hour: "2-digit", minute: "2-digit"
        }).format(d);
    }
    return dateTime(task.package_deadline_date, task.package_deadline_time);
  }

  function overdueDays(task, now = new Date()) {
    if (task.is_cancelled === true || taskStatus(task) === "completed") return 0;

    if (task.package_deadline_at) {
      const deadlineAt = new Date(task.package_deadline_at);
      if (Number.isNaN(deadlineAt.getTime()) || deadlineAt >= now) return 0;
      return Math.max(1, Math.ceil((now - deadlineAt) / 86400000));
    }

    const date = task.package_deadline_date;
    if (!date) return 0;
    const match = String(date).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return 0;
    const [, yearText, monthText, dayText] = match;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    const dueDate = new Date(Date.UTC(year, month - 1, day));
    if (dueDate.getUTCFullYear() !== year ||
        dueDate.getUTCMonth() !== month - 1 ||
        dueDate.getUTCDate() !== day) return 0;

    if (task.package_deadline_time) {
      const deadlineAt = new Date(`${date}T${task.package_deadline_time}`);
      if (Number.isNaN(deadlineAt.getTime()) || deadlineAt >= now) return 0;
      return Math.max(1, Math.ceil((now - deadlineAt) / 86400000));
    }

    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.max(0, Math.floor((today - dueDate.getTime()) / 86400000));
  }

  function onAir(task) {
    if (task.on_air_at) {
      const d = new Date(task.on_air_at);
      return Number.isNaN(d.getTime()) ? "—" :
        new Intl.DateTimeFormat(window.AppI18n?.locale || "vi-VN", {
          day: "2-digit", month: "2-digit", year: "numeric",
          hour: "2-digit", minute: "2-digit"
        }).format(d);
    }
    return dateTime(task.on_air_date, task.on_air_time);
  }

  function memberLabel(id) {
    return state.memberNames.get(String(id)) || id || "Chưa phân công";
  }

  // --- Đa sự kiện (bước 4): màu + cửa sổ gần hạn 7 ngày ---
  function eventOf(task) {
    return state.eventsById.get(String(task.event_id)) || null;
  }

  function eventLabelOf(task) {
    const event = eventOf(task);
    return event?.event_label || task.event_id || "Chưa gắn sự kiện";
  }

  function eventColorOf(task) {
    return window.EventColors
      ? window.EventColors.colorFor(eventOf(task) || task.event_id)
      : "#3b82f6";
  }

  // Gần hạn: chưa xong, quá hạn hoặc đến hạn trong 7 ngày tới (kể cả hôm nay).
  function isNearTerm(task) {
    if (task.is_cancelled === true || taskStatus(task) === "completed") return false;
    return overdueDays(task) > 0 || daysUntilDeadline(task, new Date(), 7) !== null;
  }

  // --- Sửa trực tiếp trên bảng (bấm đúp vào ô) ---
  // Leader sửa được Tên / Deadline / Người thực hiện / Trạng thái.
  // Thành viên chỉ sửa Trạng thái của task giao cho mình (không được
  // Hoàn thành/Hủy — theo đúng luật ở "Việc của tôi").
  const EDITABLE_COLUMNS = { name: 0, assignee: 3, deadline: 5, status: 7 };

  // Giờ VN (UTC+7) -> ISO UTC; dùng khi lưu deadline (DB lưu cả 3 cột
  // package_deadline_date/time/_at, hiển thị ưu tiên _at).
  function vnDateTimeToISO(dateStr, timeStr) {
    const m = String(dateStr || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const t = String(timeStr || "22:00").match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    if (!m || !t) return null;
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +t[1] - 7, +t[2])).toISOString();
  }
  function isoToDatetimeLocalValue(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const vn = new Date(d.getTime() + 7 * 3600 * 1000);
    const p = n => String(n).padStart(2, "0");
    return `${vn.getUTCFullYear()}-${p(vn.getUTCMonth() + 1)}-${p(vn.getUTCDate())}T${p(vn.getUTCHours())}:${p(vn.getUTCMinutes())}`;
  }
  function taskDeadlineInputValue(task) {
    if (task.package_deadline_at) return isoToDatetimeLocalValue(task.package_deadline_at);
    if (task.package_deadline_date) return `${task.package_deadline_date}T${task.package_deadline_time || "22:00"}`;
    return "";
  }
  // Task live (vd: chụp hình tại ngày on-air) có deadline = ngày on-air,
  // sửa riêng deadline sẽ phá quan hệ đó nên chặn.
  function isLiveTask(task) {
    if (!task.on_air_at || !task.package_deadline_at) return false;
    return new Date(task.on_air_at).getTime() === new Date(task.package_deadline_at).getTime();
  }
  function editableColumnsFor(task, who = { isLeader: state.isTeamLeader, memberId: state.memberId }) {
    if (who.isLeader) return ["name", "assignee", "deadline", "status"];
    const mine = (task.assignments || []).some(a => String(a.member_id) === String(who.memberId));
    return mine ? ["status"] : [];
  }

  // --- Sửa trong panel chi tiết (bấm nút bút chì) ---
  // Cùng 4 cột như sửa trên bảng, nhưng Trạng thái đã có nút
  // "Cập nhật trạng thái" riêng nên panel chỉ sửa Tên / Deadline /
  // Người phụ trách. Task live không sửa riêng deadline; task chưa có
  // phân công thì không sửa người phụ trách.
  function detailEditableFields(task, who = { isLeader: state.isTeamLeader, memberId: state.memberId }) {
    const cols = editableColumnsFor(task, who);
    const fields = [];
    if (cols.includes("name")) fields.push("name");
    if (cols.includes("deadline") && !isLiveTask(task)) fields.push("deadline");
    if (cols.includes("assignee") && (task.assignments || []).length) fields.push("assignee");
    return fields;
  }

  function dependencyReferences(description = "") {
    const match = String(description).match(/Phụ thuộc:\s*([^.\n]*)/i);
    if (!match || !match[1].trim() || /^không$/i.test(match[1].trim())) return [];
    return match[1].split(/[;,|]/).map(value => value.trim()).filter(Boolean);
  }

  function normalizedTaskReference(value) {
    const reference = String(value).trim().toLocaleLowerCase("vi");
    const numbered = reference.match(/^([a-z_-]*)0*(\d+)$/i);
    return numbered ? `${numbered[1]}${Number(numbered[2])}` : reference;
  }

  function taskDependencies(task) {
    const byReference = new Map();
    state.tasks.filter(candidate => String(candidate.event_id) === String(task.event_id))
      .forEach(candidate => {
        const ordinal = String(candidate.submission_label || "").match(/^(\d+)\./)?.[1];
        [candidate.task_id, candidate.task_no,
          candidate.task_no != null ? `T${candidate.task_no}` : "",
          ordinal ? `T${ordinal}` : ""]
        .filter(Boolean)
        .forEach(reference => byReference.set(normalizedTaskReference(reference), candidate));
      });
    return dependencyReferences(task.description).map(reference => ({
      reference,
      task: byReference.get(normalizedTaskReference(reference)) || null
    }));
  }

  function normalizeFunctionGroup(value) {
    const normalized = String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    const groups = {
      edit: "edit",
      editor: "edit",
      video_editor: "edit",
      design: "design",
      designer: "design",
      content: "content",
      content_writer: "content",
      content_creator: "content",
      photo: "photo",
      photographer: "photo",
      photography: "photo"
    };
    return groups[normalized] || normalized;
  }

  function formatFunctionGroup(value) {
    const normalized = normalizeFunctionGroup(value);
    const labels = {
      edit: "Edit",
      design: "Design",
      content: "Content",
      photo: "Photo"
    };
    return labels[normalized] || String(value || "").trim();
  }

  function publicationStatus(task) {
    const posted = task.post_done === true ? "Đã đăng" :
      task.post_done === false ? "Chưa đăng" : "Chưa rõ trạng thái";
    const page = task.posted_on_main_page === true ? "Trang chính" :
      task.posted_on_main_page === false ? "Không lên trang chính" : "Chưa rõ trang đăng";
    return [posted, page, task.post_method].filter(Boolean).join(" · ");
  }

  function assignmentStatus(a) {
    if (a.is_done === true) return "completed";
    const value = String(a.assignment_state || "").toLowerCase().trim();
    if (["in_progress", "in progress", "doing", "processing"].includes(value)) return "in_progress";
    if (["pending_review", "pending review", "review", "waiting_review"].includes(value)) return "pending_review";
    if (["completed", "complete", "done"].includes(value)) return "completed";
    return "not_started";
  }

  function taskStatus(task) {
    const list = (task.assignments || []).filter(a => a.member_id);
    if (!list.length) return task.status || "not_started";
    if (list.every(a => assignmentStatus(a) === "completed")) return "completed";
    if (list.some(a => assignmentStatus(a) === "in_progress")) return "in_progress";
    if (list.some(a => assignmentStatus(a) === "pending_review")) return "pending_review";
    return "not_started";
  }

  function daysUntilDeadline(task, now = new Date(), windowDays = state.deadlineWindowDays) {
    if (task.is_cancelled === true || taskStatus(task) === "completed") return null;

    const timestamp = String(task.package_deadline_at || "");
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(timestamp)
      ? timestamp
      : String(task.package_deadline_date || "");
    if ((!timestamp || /^\d{4}-\d{2}-\d{2}$/.test(timestamp)) &&
        /^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) {
      const [year, month, day] = dateOnly.split("-").map(Number);
      const dueDate = new Date(Date.UTC(year, month - 1, day));
      if (dueDate.getUTCFullYear() !== year ||
          dueDate.getUTCMonth() !== month - 1 ||
          dueDate.getUTCDate() !== day) return null;

      if (task.package_deadline_time) {
        const dueAt = new Date(`${dateOnly}T${task.package_deadline_time}`);
        if (Number.isNaN(dueAt.getTime()) || dueAt <= now) return null;
      }

      const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
      const daysUntil = Math.floor((dueDate.getTime() - today) / 86400000);
      return daysUntil >= 0 && daysUntil <= windowDays ? daysUntil : null;
    }

    const value = timestamp ||
      (task.package_deadline_date
        ? `${task.package_deadline_date}T${task.package_deadline_time || "00:00:00"}`
        : "");
    const dueAt = new Date(value);
    if (!value || Number.isNaN(dueAt.getTime()) || dueAt <= now) return null;

    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dueDay = new Date(dueAt.getFullYear(), dueAt.getMonth(), dueAt.getDate());
    const daysUntil = Math.floor((dueDay.getTime() - today.getTime()) / 86400000);
    return daysUntil >= 0 && daysUntil <= windowDays ? daysUntil : null;
  }

  function renderTeamDeadlines() {
    if (!dom.teamDeadlineAlert) return;
    dom.teamDeadlineAlert.hidden = !state.isTeamLeader;
    if (!state.isTeamLeader) return;

    const upcoming = state.tasks
      .map(task => ({ task, daysUntil: daysUntilDeadline(task) }))
      .filter(item => item.daysUntil !== null)
      .sort((a, b) => a.daysUntil - b.daysUntil ||
        String(a.task.package_deadline_at || a.task.package_deadline_date || "")
          .localeCompare(String(b.task.package_deadline_at || b.task.package_deadline_date || "")));

    text(dom.teamDeadlineCount, upcoming.length);
    text(dom.teamDeadlineDaysLabel, state.deadlineWindowDays);
    const visibleTaskIds = new Set(upcoming.map(({ task }) => String(task.task_id)));
    state.selectedDeadlineTaskIds = new Set(
      [...state.selectedDeadlineTaskIds].filter(taskId => visibleTaskIds.has(taskId))
    );
    if (dom.selectAllTeamDeadlineTasks) {
      const selectedCount = upcoming.filter(({ task }) =>
        state.selectedDeadlineTaskIds.has(String(task.task_id))
      ).length;
      dom.selectAllTeamDeadlineTasks.checked = upcoming.length > 0 && selectedCount === upcoming.length;
      dom.selectAllTeamDeadlineTasks.indeterminate = selectedCount > 0 && selectedCount < upcoming.length;
      dom.selectAllTeamDeadlineTasks.disabled = upcoming.length === 0;
    }
    if (dom.remindSelectedTeamTasks) {
      dom.remindSelectedTeamTasks.disabled = state.selectedDeadlineTaskIds.size === 0;
    }
    if (!upcoming.length) {
      dom.teamDeadlineList.innerHTML =
        '<p class="team-deadline-empty">Chưa có công việc nhóm sắp đến hạn.</p>';
      return;
    }

    dom.teamDeadlineList.innerHTML = upcoming.map(({ task }) => {
      const groups = [...new Set(task.assignments.map(assignment => assignment.role).filter(Boolean))];
      const members = [...new Set(task.assignments
        .filter(assignment => assignment.member_id)
        .map(assignment => memberLabel(assignment.member_id)))];
      const taskId = String(task.task_id);
      return `<div class="team-deadline-item">
        <input type="checkbox" class="team-deadline-checkbox" data-select-deadline-task="${esc(taskId)}"
          aria-label="Chọn ${esc(task.task_title || task.submission_label || task.task_id)}"
          ${state.selectedDeadlineTaskIds.has(taskId) ? "checked" : ""}>
        <button type="button" class="team-deadline-task-button" data-team-deadline-task="${esc(taskId)}">
          <span class="team-deadline-task-info">
            <strong>${esc(task.task_title || task.submission_label || task.task_id)}</strong>
            <small>${esc(groups.join(", ") || "Chưa phân nhóm")} · ${esc(members.join(", ") || "Chưa phân công")}</small>
          </span>
          <span class="team-deadline-task-due">
            <strong>${esc(deadline(task))}</strong>
            <small>${esc(STATUS[taskStatus(task)])}</small>
          </span>
        </button>
      </div>`;
    }).join("");
  }

  function setDeadlineFeedback(message, isError = false) {
    if (!dom.teamDeadlineFeedback) return;
    dom.teamDeadlineFeedback.textContent = message;
    dom.teamDeadlineFeedback.hidden = !message;
    dom.teamDeadlineFeedback.classList.toggle("is-error", isError);
  }

  async function remindSelectedTasks() {
    const selectedIds = [...state.selectedDeadlineTaskIds];
    if (!state.isTeamLeader || !selectedIds.length) return;

    dom.remindSelectedTeamTasks.disabled = true;
    setDeadlineFeedback("Đang gửi nhắc nhở...");
    try {
      // v2: server tự tra người nhận từ DB theo task_ids — frontend không dựng
      // recipients nữa (không tin email từ client). Chỉ Leader mới được gọi.
      const { data, error } = await state.db.functions.invoke("send-comment-notification", {
        body: { task_ids: selectedIds }
      });
      if (error) {
        let message = error.message || "Không thể gọi dịch vụ gửi nhắc.";
        if (error.context instanceof Response) {
          const response = await error.context.clone().json().catch(() => null);
          if (typeof response?.error === "string") message = response.error;
        }
        throw new Error(message);
      }

      const sentCount = Number(data?.sent_count);
      const failedCount = Number(data?.failed_count || 0);
      if (!Number.isSafeInteger(sentCount) || sentCount < 0 ||
          !Number.isSafeInteger(failedCount) || failedCount < 0) {
        throw new Error("Dịch vụ gửi nhắc trả về kết quả không hợp lệ.");
      }
      if (sentCount === 0 && failedCount === 0) {
        throw new Error("Dịch vụ không xác nhận email nhắc nào đã được gửi.");
      }

      if (sentCount > 0) {
        state.selectedDeadlineTaskIds.clear();
        renderTeamDeadlines();
      }
      // v2: frontend không còn biết số người nhận — mẫu số lấy từ server trả về.
      const resultMessage = failedCount
        ? `Đã gửi ${sentCount}/${sentCount + failedCount} email nhắc task; ${failedCount} email gửi thất bại.`
        : `Đã gửi ${sentCount} email nhắc task đến thành viên được giao.`;
      setDeadlineFeedback(resultMessage, failedCount > 0);
    } catch (error) {
      console.error("[task-list] Không thể gửi nhắc task:", error);
      setDeadlineFeedback(`Không thể gửi nhắc task: ${error.message || "Lỗi không xác định."}`, true);
    } finally {
      if (dom.remindSelectedTeamTasks) {
        dom.remindSelectedTeamTasks.disabled = state.selectedDeadlineTaskIds.size === 0;
      }
    }
  }

  function statusHTML(status, label = STATUS[status] || STATUS.not_started) {
    return `<span class="status-chip status-${status}">${label}</span>`;
  }

  function safeProductUrl(value) {
    try {
      const url = new URL(value);
      return ["http:", "https:"].includes(url.protocol) ? url.href : "";
    } catch {
      return "";
    }
  }

  function showMessage(message) {
    if (dom.tbody) dom.tbody.innerHTML =
      `<tr><td colspan="8" class="table-message">${esc(message)}</td></tr>`;
  }

  async function loadData() {
    showMessage("Đang tải danh sách công việc...");
    const workspaceMembersQuery = state.membershipWorkspaceId
      ? state.db.from("team_members").select("member_id, user_id, account_role")
        .eq("workspace_id", state.membershipWorkspaceId)
      : Promise.resolve({ data: [], error: null });
    const [tasksResult, assignmentsResult, membersResult, eventsResult, workspaceMembersResult] = await Promise.all([
      state.db.from("tasks").select(`
        task_id, task_no, event_id, task_title, task_type, submission_label, status,
        description, on_air_date, on_air_time, on_air_at,
        package_deadline_date, package_deadline_time, package_deadline_at,
        posted_on_main_page, post_method, is_cancelled, post_done
      `),
      state.db.from("task_assignments").select("task_id, role, assignment_state, member_id, backup_member_id, is_done"),
      state.db.from("members").select("member_id, member_label, email, member_roles(role)"),
      state.db.from("events").select("event_id, event_label, status, is_completed, workspace_id, color, first_on_air_date"),
      workspaceMembersQuery
    ]);

    if (tasksResult.error) throw tasksResult.error;
    if (assignmentsResult.error) throw assignmentsResult.error;
    if (membersResult.error) throw membersResult.error;
    if (eventsResult.error) throw eventsResult.error;
    if (workspaceMembersResult.error) throw workspaceMembersResult.error;
    const eventsById = new Map((eventsResult.data || []).map(event =>
      [String(event.event_id), event]
    ));
    state.events = eventsResult.data || [];
    state.eventsById = eventsById;
    initEventScopeBar();
    const activeEventIds = new Set((eventsResult.data || [])
      .filter(event => event.is_completed !== true)
      .map(event => String(event.event_id)));
    const activeEventTasks = (tasksResult.data || []).filter(task =>
      task.event_id != null && activeEventIds.has(String(task.event_id))
    );
    const activeTaskIds = activeEventTasks.map(task => task.task_id);
    const attachmentsResult = activeTaskIds.length
      ? await state.db.from("task_attachments").select(
        "attachment_id, task_id, file_name, file_url, file_type, file_size, uploaded_by, created_at"
      ).in("task_id", activeTaskIds).order("created_at", { ascending: false })
      : { data: [], error: null };
    if (attachmentsResult.error) throw attachmentsResult.error;

    state.memberNames = new Map((membersResult.data || []).map(member =>
      [String(member.member_id), member.member_label || member.member_id]
    ));
    state.memberEmails = new Map((membersResult.data || []).map(member =>
      [String(member.member_id), member.email || ""]
    ));
    state.workspaceMemberIds = new Set((workspaceMembersResult.data || [])
      .filter(member => member.member_id != null)
      .map(member => String(member.member_id)));
    state.workspaceMentionUsers = new Map((workspaceMembersResult.data || [])
      .filter(member => member.member_id != null && member.user_id != null)
      .map(member => [String(member.member_id), {
        id: member.user_id,
        role: member.account_role || "member"
      }]));
    state.workspaceDepartments = new Map();
    (membersResult.data || []).forEach(member => {
      const memberId = String(member.member_id || "");
      if (!state.workspaceMemberIds.has(memberId)) return;
      const roles = Array.isArray(member.member_roles) ? member.member_roles : [];
      roles.forEach(memberRole => {
        const department = formatFunctionGroup(memberRole.role);
        if (!department) return;
        const key = department.toLocaleLowerCase("vi");
        const currentDepartment = state.workspaceDepartments.get(key) || {
          name: department,
          memberIds: new Set()
        };
        currentDepartment.memberIds.add(memberId);
        state.workspaceDepartments.set(key, currentDepartment);
      });
    });

    const byTask = new Map();
    (assignmentsResult.data || []).forEach(a => {
      if (!byTask.has(a.task_id)) byTask.set(a.task_id, []);
      byTask.get(a.task_id).push(a);
    });
    const attachmentsByTask = new Map();
    (attachmentsResult.data || []).forEach(attachment => {
      if (!attachmentsByTask.has(attachment.task_id)) attachmentsByTask.set(attachment.task_id, []);
      attachmentsByTask.get(attachment.task_id).push(attachment);
    });

    state.tasks = activeEventTasks.map(task => ({
      ...task,
      workspace_id: eventsById.get(String(task.event_id))?.workspace_id,
      assignments: byTask.get(task.task_id) || [],
      attachments: attachmentsByTask.get(task.task_id) || []
    }));
    applyFilters();

    const params = new URLSearchParams(window.location.search);
    const taskId = params.get("taskId");
    const shouldScrollToTask = params.get("scrollToTask") === "1";
    if (taskId) {
      const task = state.tasks.find(item => String(item.task_id) === taskId);
      const currentUrl = new URL(window.location.href);
      currentUrl.searchParams.delete("taskId");
      currentUrl.searchParams.delete("scrollToTask");
      window.history.replaceState(null, "", currentUrl.href);

      if (task && shouldScrollToTask) {
        if (!scrollToTaskRow(task.task_id)) {
          notifyFeedback("Không tìm thấy công việc trong danh sách đang hiển thị.");
        }
      } else if (task) openDetail(task.task_id);
      else notifyFeedback("Không tìm thấy công việc hoặc công việc không còn thuộc sự kiện đang hoạt động.");
    }
  }

  function notifyFeedback(message, type = "error") {
    if (window.AppFeedback?.toast) window.AppFeedback.toast(message, type);
    else window.alert(message);
  }

  function syncResponsiveTableLabels(tbody) {
    const table = tbody?.closest("table");
    if (!table) return;

    const labels = [...table.querySelectorAll("thead th")].map(cell =>
      cell.textContent.trim() || cell.getAttribute("aria-label") || ""
    );
    [...tbody.rows].forEach(row => [...row.cells].forEach((cell, index) => {
      if (cell.colSpan > 1) return;
      cell.dataset.label = labels[index] || "";
    }));
  }

  function scrollToTaskRow(taskId) {
    const target = state.tasks.find(task => String(task.task_id) === String(taskId));
    if (target) {
      // Mở chi tiết sự kiện của task để hàng chắc chắn hiển thị (kể cả khi không gần hạn).
      state.detailEventId = String(target.event_id || "");
      applyFilters();
    }
    let taskIndex = state.filtered.findIndex(task => String(task.task_id) === String(taskId));
    if (taskIndex === -1) {
      if (dom.search) dom.search.value = "";
      if (dom.groupFilter) dom.groupFilter.value = "";
      state.group = "";
      state.status = "all";
      state.overdueOnly = false;
      dom.groupTabs.forEach(button => button.classList.toggle("active", !button.dataset.group));
      syncFilterControls();
      applyFilters();
      taskIndex = state.filtered.findIndex(task => String(task.task_id) === String(taskId));
    }
    if (taskIndex === -1) return false;

    state.page = Math.floor(taskIndex / PAGE_SIZE) + 1;
    render();
    const row = [...dom.tbody.querySelectorAll("[data-task-id]")]
      .find(item => String(item.dataset.taskId) === String(taskId));
    if (!row) return false;

    row.classList.add("task-row-notification-target");
    const pageTop = window.scrollY + row.getBoundingClientRect().top - 24;
    window.scrollTo({ top: Math.max(0, pageTop), behavior: "smooth" });
    window.setTimeout(() => row.classList.remove("task-row-notification-target"), 4000);
    window.setTimeout(() => openDetail(taskId), 500);
    return true;
  }

  let eventScopeBar = null;
  let eventScopeBound = false;

  function initEventScopeBar() {
    if (!window.EventScope) return;
    window.EventScope.setEvents(state.events);
    const counts = {};
    state.tasks.forEach(task => {
      const id = String(task.event_id || "");
      if (id) counts[id] = (counts[id] || 0) + 1;
    });
    const container = document.getElementById("taskListEventScope");
    if (container && !eventScopeBar) {
      eventScopeBar = window.EventScope.mount(container, { counts });
    } else if (eventScopeBar) {
      eventScopeBar.render({ counts });
    }
    if (!eventScopeBound) {
      eventScopeBound = true;
      window.EventScope.onChange(() => applyFilters());
    }
  }

  function applyFilters() {
    if (eventScopeBar) {
      const counts = {};
      state.tasks.forEach(task => {
        const id = String(task.event_id || "");
        if (id) counts[id] = (counts[id] || 0) + 1;
      });
      eventScopeBar.render({ counts });
    }
    const query = dom.search?.value.trim().toLocaleLowerCase("vi") || "";
    const role = dom.groupFilter?.value || "";

    state.filtered = state.tasks.filter(task => {
      const roles = task.assignments.map(a => a.role);
      const status = taskStatus(task);
      const haystack = [
        task.task_id, task.task_no, task.task_title, task.submission_label,
        task.description, task.task_type, ...roles
      ].join(" ").toLocaleLowerCase("vi");

      return task.is_cancelled !== true &&
        (!window.EventScope || window.EventScope.includes(task.event_id)) &&
        (!state.detailEventId || String(task.event_id) === String(state.detailEventId)) &&
        (!query || haystack.includes(query)) &&
        (!state.group || roles.some(r =>
          normalizeFunctionGroup(r) === normalizeFunctionGroup(state.group)
        )) &&
        (!role || roles.some(r =>
          normalizeFunctionGroup(r) === normalizeFunctionGroup(role)
        )) &&
        (state.status === "all" || status === state.status) &&
        (!state.overdueOnly || overdueDays(task) > 0);
    });

    const sort = dom.sort?.value || "deadline_asc";
    state.filtered.sort((a, b) => {
      if (sort === "deadline_asc" || sort === "deadline_desc") {
        const av = a.package_deadline_at || a.package_deadline_date || "9999-12-31";
        const bv = b.package_deadline_at || b.package_deadline_date || "9999-12-31";
        return sort === "deadline_asc" ? av.localeCompare(bv) : bv.localeCompare(av);
      }
      const av = a.on_air_at || a.on_air_date || "";
      const bv = b.on_air_at || b.on_air_date || "";
      return bv.localeCompare(av);
    });

    state.page = 1;
    render();
  }

  function taskRowHTML(task) {
    const roles = [...new Set(task.assignments.map(a => a.role).filter(Boolean))];
    const members = [...new Set(task.assignments.map(a => a.member_id).filter(Boolean))];
    const backups = [...new Set(task.assignments.map(a => a.backup_member_id).filter(Boolean))];
    const lateBy = overdueDays(task);
    const editable = editableColumnsFor(task);
    const editAttr = column => editable.includes(column)
      ? ` class="editable-cell" title="Bấm đúp để sửa"`
      : "";
    return `
          <tr class="task-row${lateBy ? " task-row-overdue" : ""}" data-task-id="${esc(task.task_id)}" tabindex="0">
            <td class="task-name-cell${editable.includes("name") ? " editable-cell" : ""}"${editable.includes("name") ? ' title="Bấm đúp để sửa tên"' : ""}>${esc(task.task_title || task.submission_label || task.task_id)}<small class="task-row-meta">${esc(task.task_no ? `#${task.task_no} · ` : "")}${esc(task.submission_label || task.task_id)}</small></td>
            <td><span class="event-color-dot" style="background:${esc(eventColorOf(task))}"></span>${esc([eventLabelOf(task), task.task_type].filter(Boolean).join(" · ") || "—")}</td>
            <td>${roles.length ? roles.map(r => `<span class="group-chip">${esc(r)}</span>`).join(" ") : "—"}</td>
            <td${editAttr("assignee")}>${members.length ? members.map(id => esc(memberLabel(id))).join(", ") : "Chưa phân công"}${backups.length ? `<br><small style="color:#64748b;">(Dự phòng: ${backups.map(id => esc(memberLabel(id))).join(", ")})</small>` : ""}</td>
            <td>${esc(onAir(task))}</td>
            <td${editAttr("deadline")}><span class="deadline-cell"><span>${esc(deadline(task))}</span>${lateBy ? `<span class="overdue-badge">Trễ hạn · ${lateBy} ngày</span>` : ""}</span></td>
            <td>${esc(publicationStatus(task))}</td>
            <td${editAttr("status")}>${task.is_cancelled === true ? '<span class="status-chip status-cancelled">Đã hủy</span>' : statusHTML(taskStatus(task))}</td>
          </tr>`;
  }

  function renderGroupedByEvent() {
    // Nhóm theo sự kiện; mỗi nhóm chỉ hiện việc gần hạn (7 ngày + quá hạn).
    const groups = new Map();
    state.filtered.forEach(task => {
      const key = String(task.event_id || "");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(task);
    });
    const totalsByEvent = new Map();
    state.tasks.forEach(task => {
      const key = String(task.event_id || "");
      totalsByEvent.set(key, (totalsByEvent.get(key) || 0) + 1);
    });
    const ordered = [...groups.entries()].map(([eventId, tasks]) => {
      const near = tasks.filter(isNearTerm).sort((a, b) =>
        String(a.package_deadline_at || a.package_deadline_date || "9999")
          .localeCompare(String(b.package_deadline_at || b.package_deadline_date || "9999")));
      const overdueCount = tasks.filter(t => overdueDays(t) > 0).length;
      return { eventId, tasks, near, overdueCount, total: totalsByEvent.get(eventId) || tasks.length };
    }).sort((a, b) => {
      const aKey = a.near[0] ? String(a.near[0].package_deadline_at || a.near[0].package_deadline_date || "") : "9999";
      const bKey = b.near[0] ? String(b.near[0].package_deadline_at || b.near[0].package_deadline_date || "") : "9999";
      return aKey.localeCompare(bKey);
    });

    let nearTotal = 0;
    dom.tbody.innerHTML = ordered.map(group => {
      nearTotal += group.near.length;
      const sample = group.tasks[0];
      const color = sample ? eventColorOf(sample) : "#3b82f6";
      const label = sample ? eventLabelOf(sample) : group.eventId;
      const header = `
          <tr class="event-group-header" style="--event-color:${esc(color)}">
            <td colspan="8">
              <span class="event-color-dot" style="background:${esc(color)}"></span>
              <strong>${esc(label)}</strong>
              <span class="event-group-meta">${group.near.length} việc gần hạn${group.overdueCount ? ` · ${group.overdueCount} quá hạn` : ""} · tổng ${group.total} việc</span>
              <button type="button" class="event-group-detail-btn" data-event-detail="${esc(group.eventId)}">Chi tiết</button>
            </td>
          </tr>`;
      const body = group.near.length
        ? group.near.map(taskRowHTML).join("")
        : `<tr class="event-group-empty"><td colspan="8">Không có việc gần hạn trong 7 ngày tới. Bấm Chi tiết để xem toàn bộ.</td></tr>`;
      return header + body;
    }).join("");

    text(dom.tableInfo, `${ordered.length} sự kiện · ${nearTotal} việc gần hạn (7 ngày + quá hạn)`);
    text(dom.pageLabel, "—");
    if (dom.previous) dom.previous.disabled = true;
    if (dom.next) dom.next.disabled = true;
  }

  function render() {
    renderTeamDeadlines();
    const counts = { total: state.tasks.length, not_started: 0, in_progress: 0, completed: 0, overdue: 0 };
    state.tasks.forEach(task => {
      const s = taskStatus(task);
      if (s === "not_started") counts.not_started++;
      if (s === "in_progress" || s === "pending_review") counts.in_progress++;
      if (s === "completed") counts.completed++;
      if (overdueDays(task) > 0) counts.overdue++;
    });

    text(dom.total, counts.total);
    text(dom.notStarted, counts.not_started);
    text(dom.inProgress, counts.in_progress);
    text(dom.completed, counts.completed);
    text(dom.overdue, counts.overdue);
    text(dom.overdueTabCount, counts.overdue);
    syncFilterControls();
    text(dom.resultInfo, `Có ${state.filtered.length} công việc phù hợp`);

    // Thanh chi tiết theo sự kiện (bước 4)
    if (dom.detailEventBar) {
      dom.detailEventBar.hidden = !state.detailEventId;
      if (state.detailEventId && dom.detailEventLabel) {
        const event = state.eventsById.get(String(state.detailEventId));
        dom.detailEventLabel.innerHTML =
          `<span class="event-color-dot" style="background:${esc(event ? eventColorOf({ event_id: state.detailEventId }) : "#3b82f6")}"></span>${esc(event?.event_label || state.detailEventId)}`;
      }
    }

    if (!state.tasks.length) {
      showMessage(
        "Hiện chưa có công việc nào thuộc các sự kiện đang hoạt động. Công việc của sự kiện đã hoàn tất có thể xem trong mục Lịch sử."
      );
      syncResponsiveTableLabels(dom.tbody);
      if (window.lucide) window.lucide.createIcons();
      return;
    }

    if (!state.detailEventId) {
      if (!state.filtered.length) showMessage("Không tìm thấy công việc phù hợp.");
      else renderGroupedByEvent();
      syncResponsiveTableLabels(dom.tbody);
      if (window.lucide) window.lucide.createIcons();
      return;
    }

    const start = (state.page - 1) * PAGE_SIZE;
    const rows = state.filtered.slice(start, start + PAGE_SIZE);

    if (!rows.length) {
      showMessage("Không tìm thấy công việc phù hợp.");
    }
    else {
      dom.tbody.innerHTML = rows.map(taskRowHTML).join("");
    }

    const pages = Math.max(1, Math.ceil(state.filtered.length / PAGE_SIZE));
    text(dom.tableInfo, `Hiển thị ${state.filtered.length ? start + 1 : 0}–${Math.min(start + PAGE_SIZE, state.filtered.length)} / ${state.filtered.length} công việc`);
    text(dom.pageLabel, `${state.page} / ${pages}`);
    if (dom.previous) dom.previous.disabled = state.page <= 1;
    if (dom.next) dom.next.disabled = state.page >= pages;
    syncResponsiveTableLabels(dom.tbody);
    if (window.lucide) window.lucide.createIcons();
  }

  function openModal(modal) {
    if (!modal) return;
    modal.hidden = false;
    document.body.classList.add("modal-open");
  }

  function closeModal(modal) {
    if (!modal) return;
    if (modal === dom.detailModal && window.TaskComments) {
      window.TaskComments.unmount();
    }
    modal.hidden = true;
    if (![dom.detailModal, dom.progressModal].some(m => m && !m.hidden)) {
      document.body.classList.remove("modal-open");
    }
  }

  function renderDetail(task) {
    const assignments = task.assignments || [];
    const roles = [...new Set(assignments.map(a => a.role).filter(Boolean))];
    const members = [...new Set(assignments.map(a => a.member_id).filter(Boolean))];
    const backups = [...new Set(assignments.map(a => a.backup_member_id).filter(Boolean))];
    const dependencies = taskDependencies(task);
    const dependenciesHTML = dependencies.length
      ? `<ul class="dependency-list">${dependencies.map(dependency => {
        const prerequisite = dependency.task;
        const prerequisiteStatus = prerequisite ? taskStatus(prerequisite) : "";
        const status = prerequisite?.is_cancelled ? "cancelled" : prerequisiteStatus;
        const statusLabelText = prerequisite?.is_cancelled
          ? "Đã hủy"
          : STATUS[prerequisiteStatus];
        return `<li class="dependency-item">
          <button type="button" class="dependency-task" data-open-dependency="${esc(prerequisite?.task_id || "")}" ${prerequisite ? "" : "disabled"}>
            <strong>${esc(prerequisite?.task_title || prerequisite?.submission_label || dependency.reference)}</strong>
            <small>${esc(prerequisite?.task_id || "Không tìm thấy công việc")}</small>
            <span class="dependency-open-label">Xem chi tiết</span>
          </button>
          ${prerequisite
            ? statusHTML(status, statusLabelText)
            : '<span class="status-chip status-cancelled">Không tìm thấy</span>'}
        </li>`;
      }).join("")}</ul>`
      : '<p class="attachment-empty">Công việc này không phụ thuộc công việc nào khác.</p>';
    const assignmentsHTML = assignments.length
      ? `<ul class="assignee-contact-list">${assignments.map(assignment => {
        const email = state.memberEmails.get(String(assignment.member_id));
        const status = assignmentStatus(assignment);
        const contact = email
          ? `<a href="mailto:${esc(email)}">${esc(email)}</a>`
          : '<span class="contact-unavailable">Chưa có email</span>';
        return `<li class="assignee-contact">
          <span class="assignee-contact-info">
            <strong>${esc(memberLabel(assignment.member_id))}</strong>
            <small>${esc(assignment.role || "Thành viên")}${assignment.backup_member_id ? ` · Dự phòng: ${esc(memberLabel(assignment.backup_member_id))}` : ""}</small>
          </span>
          ${statusHTML(status)}
          ${contact}
        </li>`;
      }).join("")}</ul>`
      : '<p class="attachment-empty">Công việc chưa có phân công.</p>';
    const products = renderTaskProducts(task.attachments);
    const editableFields = detailEditableFields(task);
    const editBtn = (field, label) => editableFields.includes(field)
      ? `<button type="button" class="detail-edit-btn" data-detail-edit="${field}" title="${label}" aria-label="${label}"><i data-lucide="pencil"></i></button>`
      : "";
    text(dom.detailTitle, "Chi tiết công việc");

    dom.detail.innerHTML = `
      <button type="button" class="detail-back-button" data-back-task ${state.detailHistory.length ? "" : "hidden"}>
        <i data-lucide="arrow-left"></i><span>Quay lại công việc trước</span>
      </button>
      <section class="detail-section">
        <h2 class="detail-task-title">${esc(task.task_title || task.submission_label || task.task_id)}${editBtn("name", "Đổi tên công việc")}</h2>
        <div class="task-status-priority">${statusHTML(taskStatus(task))}${overdueDays(task) ? `<span class="overdue-badge detail-overdue-badge">Trễ hạn · ${overdueDays(task)} ngày</span>` : ""}</div>
      </section>
      <section class="detail-section">
        <h3>Mô tả công việc</h3>
        <p class="detail-description">${esc(task.description || "Chưa có mô tả.")}</p>
      </section>
      <section class="detail-section">
        <h3>Công việc cần hoàn thành trước</h3>
        ${dependenciesHTML}
      </section>
      <section class="detail-section">
        <h3>Người phụ trách và liên hệ${editBtn("assignee", "Đổi người phụ trách")}</h3>
        ${assignmentsHTML}
      </section>
      <section class="detail-section">
        <h3>Sản phẩm của công việc</h3>
        <div id="taskProductList">${products}</div>
      </section>
      <div class="task-meta-grid">
        <div class="meta-item"><span>Mã công việc</span><strong>${esc(task.task_id)}</strong></div>
        <div class="meta-item"><span>Số thứ tự</span><strong>${esc(task.task_no ?? "—")}</strong></div>
        <div class="meta-item"><span>Mã sự kiện</span><strong>${esc(task.event_id || "—")}</strong></div>
        <div class="meta-item"><span>Nhãn nộp bài</span><strong>${esc(task.submission_label || "—")}</strong></div>
        <div class="meta-item"><span>Loại công việc</span><strong>${esc(task.task_type || "—")}</strong></div>
        <div class="meta-item"><span>Vai trò</span><strong>${roles.length ? roles.map(esc).join(", ") : "—"}</strong></div>
        <div class="meta-item"><span>Người thực hiện</span><strong>${members.length ? members.map(id => esc(memberLabel(id))).join(", ") : "Chưa phân công"}${backups.length ? ` (Dự phòng: ${backups.map(id => esc(memberLabel(id))).join(", ")})` : ""}</strong></div>
        <div class="meta-item" data-detail-field="deadline"><span>Deadline</span><strong>${esc(deadline(task))}</strong>${editBtn("deadline", "Đổi deadline")}</div>
        <div class="meta-item"><span>Ngày lên sóng</span><strong>${esc(onAir(task))}</strong></div>
        <div class="meta-item"><span>Đăng trên trang chính</span><strong>${task.posted_on_main_page == null ? "Chưa rõ" : task.posted_on_main_page ? "Có" : "Không"}</strong></div>
        <div class="meta-item"><span>Phương thức đăng</span><strong>${esc(task.post_method || "—")}</strong></div>
        <div class="meta-item"><span>Đã đăng bài</span><strong>${task.post_done == null ? "Chưa rõ" : task.post_done ? "Đã đăng" : "Chưa đăng"}</strong></div>
        <div class="meta-item"><span>Đã hủy</span><strong>${task.is_cancelled == null ? "Chưa rõ" : task.is_cancelled ? "Có" : "Không"}</strong></div>
      </div>
      <section class="detail-section" style="margin-top:20px">
        <h4>Phân công theo vai trò</h4>
        ${assignments.length ? `<div class="assignment-list">${assignments.map(a => `
          <div class="attachment-item assignment-item">
            <span><strong>${esc(a.role)}</strong><small>${esc(memberLabel(a.member_id))} · ${STATUS[assignmentStatus(a)]}${a.assignment_state ? ` · ${esc(a.assignment_state)}` : ""}${a.backup_member_id ? ` · Dự phòng: ${esc(memberLabel(a.backup_member_id))}` : ""}</small></span>
          </div>`).join("")}</div>` : `<p class="attachment-empty">Công việc chưa có phân công.</p>`}
      </section>
      <section class="detail-section" id="taskHistorySection"></section>
      <section class="detail-section task-comments-section" id="taskListCommentsSection"></section>`;
    if (dom.updateButton) {
      dom.updateButton.hidden = !state.isTeamLeader;
      dom.updateButton.disabled = !state.isTeamLeader;
    }
    if (window.lucide) window.lucide.createIcons();
    if (window.TaskHistory) {
      window.TaskHistory.mount(document.getElementById("taskHistorySection"), task.task_id);
    }
    if (window.TaskComments) {
      window.TaskComments.mount(
        document.getElementById("taskListCommentsSection"),
        task.task_id,
        {
          title: task.task_title || task.submission_label || task.task_id,
          workspaceId: state.membershipWorkspaceId || state.workspaceId || "WS_01",
          currentMemberId: state.memberId,
          isLeader: state.isTeamLeader
        }
      );
    }
  }

  function renderTaskProducts(attachments = []) {
    return attachments.length
      ? `<div class="task-attachment-list">${attachments.map(attachment => {
        const url = safeProductUrl(attachment.file_url);
        const label = attachment.file_name || "Sản phẩm công việc";
        const createdAt = attachment.created_at ? new Date(attachment.created_at) : null;
        const timestamp = attachment.created_at
          && createdAt && !Number.isNaN(createdAt.getTime())
          ? new Intl.DateTimeFormat(window.AppI18n?.locale || "vi-VN", {
            dateStyle: "medium", timeStyle: "short"
          }).format(createdAt)
          : "Chưa rõ ngày cập nhật";
        return `<div class="task-attachment-row">
          ${url
            ? `<a class="attachment-item task-submission-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer"><i data-lucide="external-link"></i><span><strong>${esc(label)}</strong><small>${esc(timestamp)}</small></span></a>`
            : `<div class="attachment-item task-submission-link is-invalid"><i data-lucide="file-warning"></i><span><strong>${esc(label)}</strong><small>Liên kết không hợp lệ</small></span></div>`}
        </div>`;
      }).join("")}</div>`
      : '<p class="attachment-empty">Chưa có sản phẩm hoặc link nào được lưu cho công việc.</p>';
  }

  async function refreshTaskProducts(task) {
    const { data, error } = await state.db.from("task_attachments").select(
      "attachment_id, task_id, file_name, file_url, file_type, file_size, uploaded_by, created_at"
    ).eq("task_id", task.task_id).order("created_at", { ascending: false });
    if (error) throw error;

    task.attachments = data || [];
    if (state.selected !== task) return;
    const productList = dom.detail.querySelector("#taskProductList");
    if (productList) productList.innerHTML = renderTaskProducts(task.attachments);
    if (window.lucide) window.lucide.createIcons();
  }

  function openDetail(taskId, navigation = "root") {
    const task = state.tasks.find(t => String(t.task_id) === String(taskId));
    if (!task) return;
    if (navigation === "dependency" && state.selected) {
      state.detailHistory.push(state.selected.task_id);
    } else if (navigation === "root") {
      state.detailHistory = [];
    }
    state.replyParentId = null;
    state.selected = task;
    renderDetail(task);
    openModal(dom.detailModal);
    refreshTaskProducts(task).catch(error => {
      console.error("Không thể tải sản phẩm của công việc:", error);
      if (state.selected !== task) return;
      const productList = dom.detail.querySelector("#taskProductList");
      if (productList) {
        productList.innerHTML = '<p class="attachment-empty">Không thể tải sản phẩm. Vui lòng thử lại.</p>';
      }
    });
  }

  function goBackToPreviousTask() {
    const previousTaskId = state.detailHistory.pop();
    if (previousTaskId) openDetail(previousTaskId, "back");
  }

  async function saveProgress(event) {
    event.preventDefault();
    const task = state.selected;
    if (!state.isTeamLeader) {
      notifyFeedback("Chỉ trưởng nhóm mới có thể cập nhật trạng thái trong Danh sách công việc.");
      return;
    }
    if (!task) return;

    const status = dom.status.value;
    const isDone = status === "completed";
    const { data: taskData, error: taskError } = await state.db.from("tasks")
      .update({ status })
      .eq("task_id", task.task_id)
      .select("task_id");
    if (taskError) {
      console.error("[task-list] Không thể cập nhật trạng thái công việc:", taskError);
      notifyFeedback(`Không thể cập nhật trạng thái công việc: ${taskError.message}`);
      return;
    }
    if (!taskData?.length) {
      notifyFeedback("Không có công việc nào được cập nhật. Kiểm tra quyền truy cập của trưởng nhóm.");
      return;
    }

    if (task.assignments?.length) {
      const { data: assignmentData, error: assignmentError } = await state.db.from("task_assignments")
        .update({
          assignment_state: status,
          is_done: isDone
        })
        .eq("task_id", task.task_id)
        .select("task_id");
      if (assignmentError || !assignmentData?.length) {
        console.error("[task-list] Không thể đồng bộ trạng thái phân công:", assignmentError);
        closeModal(dom.progressModal);
        closeModal(dom.detailModal);
        await loadData();
        notifyFeedback(
          `Đã cập nhật trạng thái công việc, nhưng không thể đồng bộ trạng thái phân công${assignmentError ? `: ${assignmentError.message}` : "."}`
        );
        return;
      }
    }

    closeModal(dom.progressModal);
    closeModal(dom.detailModal);
    await loadData();
  }

  function openProgress() {
    const task = state.selected;
    if (!state.isTeamLeader || !task) return;

    text(dom.progressTitle, task.task_title || task.task_id);
    text(dom.progressGroup, task.assignments?.length
      ? `Tất cả ${task.assignments.length} phân công`
      : "Công việc chưa có phân công");
    dom.status.value = taskStatus(task);
    openModal(dom.progressModal);
  }

  // --- Sửa trực tiếp trên bảng: mở editor + lưu ---
  let activeCellEditor = null;
  function closeCellEditor(restore = true) {
    if (!activeCellEditor) return;
    const { cell, originalHTML } = activeCellEditor;
    activeCellEditor = null;
    cell.classList.remove("cell-editing");
    if (restore) cell.innerHTML = originalHTML;
  }
  function membersForRole(role) {
    const key = String(normalizeFunctionGroup(role) || "").toLocaleLowerCase("vi");
    const dept = state.workspaceDepartments.get(key);
    const ids = dept ? [...dept.memberIds] : [...state.memberNames.keys()];
    return ids
      .map(id => ({ id: String(id), label: memberLabel(id) }))
      .sort((a, b) => a.label.localeCompare(b.label, "vi"));
  }
  async function saveTaskStatusInline(task, status) {
    if (state.isTeamLeader) {
      const { error } = await state.db.from("tasks").update({ status }).eq("task_id", task.task_id);
      if (error) throw error;
      const { error: assignError } = await state.db.from("task_assignments")
        .update({ assignment_state: status, is_done: status === "completed" }).eq("task_id", task.task_id);
      if (assignError) console.error("[task-list] Không đồng bộ được phân công:", assignError);
    } else {
      const { data, error } = await state.db.from("task_assignments")
        .update({ assignment_state: status, is_done: false })
        .eq("task_id", task.task_id).eq("member_id", state.memberId).select("task_id");
      if (error) throw error;
      if (!data?.length) throw new Error("Không có phân công nào được cập nhật.");
    }
  }
  function startCellEdit(cell, task, column) {
    if (activeCellEditor) return;
    if (!editableColumnsFor(task).includes(column)) return;
    const originalHTML = cell.innerHTML;
    cell.classList.add("cell-editing");
    let settled = false;
    const finish = (restore = true) => {
      if (settled) return;
      settled = true;
      activeCellEditor = null;
      cell.classList.remove("cell-editing");
      if (restore) cell.innerHTML = originalHTML;
    };
    activeCellEditor = { cell, finish };
    const fail = message => { notifyFeedback(message); finish(); };
    const done = async () => { finish(false); await loadData(); };

    if (column === "name") {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "cell-editor-input";
      input.value = task.task_title || "";
      input.setAttribute("aria-label", "Tên công việc");
      cell.replaceChildren(input);
      input.focus();
      input.select();
      const commit = async () => {
        if (settled) return;
        const value = input.value.trim();
        if (!value) { notifyFeedback("Tên công việc không được để trống."); input.focus(); return; }
        if (value === (task.task_title || "")) { finish(); return; }
        input.disabled = true;
        const { error } = await state.db.from("tasks").update({ task_title: value }).eq("task_id", task.task_id);
        if (error) { fail(`Không lưu được tên công việc: ${error.message}`); return; }
        await done();
      };
      input.addEventListener("keydown", event => {
        if (event.key === "Enter") commit();
        else if (event.key === "Escape") finish();
      });
      input.addEventListener("blur", () => { if (!settled) commit(); });
      return;
    }

    if (column === "deadline") {
      if (isLiveTask(task)) {
        notifyFeedback("Task live (vd: chụp hình tại ngày on-air) có deadline = ngày on-air, không sửa riêng deadline được.");
        finish();
        return;
      }
      const input = document.createElement("input");
      input.type = "datetime-local";
      input.className = "cell-editor-input";
      input.value = taskDeadlineInputValue(task);
      input.setAttribute("aria-label", "Deadline gói");
      cell.replaceChildren(input);
      input.focus();
      const commit = async () => {
        if (settled) return;
        if (!input.value) { notifyFeedback("Chọn ngày giờ deadline."); input.focus(); return; }
        const [date, time] = input.value.split("T");
        const iso = vnDateTimeToISO(date, time);
        if (!iso) { notifyFeedback("Ngày giờ deadline chưa đúng."); input.focus(); return; }
        if (task.package_deadline_date === date && (task.package_deadline_time || "22:00") === time) { finish(); return; }
        input.disabled = true;
        const { error } = await state.db.from("tasks").update({
          package_deadline_date: date, package_deadline_time: time, package_deadline_at: iso
        }).eq("task_id", task.task_id);
        if (error) { fail(`Không lưu được deadline: ${error.message}`); return; }
        await done();
      };
      input.addEventListener("keydown", event => {
        if (event.key === "Enter") commit();
        else if (event.key === "Escape") finish();
      });
      input.addEventListener("blur", () => { if (!settled) commit(); });
      return;
    }

    if (column === "status") {
      const select = document.createElement("select");
      select.className = "cell-editor-input";
      select.setAttribute("aria-label", "Trạng thái");
      const options = state.isTeamLeader
        ? Object.keys(STATUS)
        : Object.keys(STATUS).filter(s => s !== "completed" && s !== "cancelled");
      options.forEach(value => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = STATUS[value];
        select.append(option);
      });
      select.value = taskStatus(task);
      cell.replaceChildren(select);
      select.focus();
      const commit = async () => {
        if (settled) return;
        if (select.value === taskStatus(task)) { finish(); return; }
        select.disabled = true;
        try {
          await saveTaskStatusInline(task, select.value);
        } catch (error) {
          fail(`Không lưu được trạng thái: ${error.message || "Lỗi không xác định."}`);
          return;
        }
        await done();
      };
      select.addEventListener("change", commit);
      select.addEventListener("keydown", event => {
        if (event.key === "Enter") commit();
        else if (event.key === "Escape") finish();
      });
      select.addEventListener("blur", () => { if (!settled) commit(); });
      return;
    }

    if (column === "assignee") {
      const assignments = task.assignments || [];
      if (!assignments.length) {
        notifyFeedback("Task này chưa có phân công nào để sửa.");
        finish();
        return;
      }
      const wrap = document.createElement("div");
      wrap.className = "cell-editor-assignees";
      const selects = assignments.map(a => {
        const row = document.createElement("div");
        row.className = "cell-editor-row";
        const label = document.createElement("span");
        label.textContent = `${a.role || "Thành viên"}:`;
        const select = document.createElement("select");
        select.className = "cell-editor-input";
        const empty = document.createElement("option");
        empty.value = "";
        empty.textContent = "Chưa phân công";
        select.append(empty);
        membersForRole(a.role).forEach(m => {
          const option = document.createElement("option");
          option.value = m.id;
          option.textContent = m.label;
          select.append(option);
        });
        select.value = a.member_id ? String(a.member_id) : "";
        row.append(label, select);
        wrap.append(row);
        return { assignment: a, select };
      });
      const actions = document.createElement("div");
      actions.className = "cell-editor-actions";
      const okButton = document.createElement("button");
      okButton.type = "button";
      okButton.className = "cell-editor-ok";
      okButton.textContent = "Lưu";
      const cancelButton = document.createElement("button");
      cancelButton.type = "button";
      cancelButton.textContent = "Hủy";
      okButton.addEventListener("click", async () => {
        if (settled) return;
        okButton.disabled = true;
        cancelButton.disabled = true;
        try {
          for (const { assignment, select } of selects) {
            const nextId = select.value || null;
            const prevId = assignment.member_id ? String(assignment.member_id) : null;
            if (nextId === prevId) continue;
            const patch = { member_id: nextId };
            if (nextId && assignment.backup_member_id && String(assignment.backup_member_id) === nextId) {
              patch.backup_member_id = null; // tránh chính = dự phòng
            }
            const { error } = await state.db.from("task_assignments").update(patch)
              .eq("task_id", task.task_id).eq("role", assignment.role);
            if (error) throw error;
          }
        } catch (error) {
          fail(`Không lưu được người phụ trách: ${error.message || "Lỗi không xác định."}`);
          return;
        }
        await done();
      });
      cancelButton.addEventListener("click", () => finish());
      actions.append(okButton, cancelButton);
      wrap.append(actions);
      cell.replaceChildren(wrap);
      selects[0]?.select.focus();
    }
  }

  // --- Sửa trong panel chi tiết (nút bút chì) ---
  // Hủy = vẽ lại panel từ dữ liệu cũ; lưu xong = tải lại dữ liệu rồi
  // vẽ lại panel từ dữ liệu mới.
  let activeDetailEditor = null;
  async function refreshDetailAfterSave(taskId) {
    await loadData();
    const fresh = state.tasks.find(t => String(t.task_id) === String(taskId));
    if (fresh) { state.selected = fresh; renderDetail(fresh); }
  }
  function startDetailEdit(field, task) {
    if (activeDetailEditor) return;
    if (!detailEditableFields(task).includes(field)) return;
    let settled = false;
    const cancel = () => { if (settled) return; settled = true; activeDetailEditor = null; renderDetail(task); };
    const fail = message => { notifyFeedback(message); cancel(); };
    const done = async () => {
      if (settled) return;
      settled = true; activeDetailEditor = null;
      try { await refreshDetailAfterSave(task.task_id); }
      catch (error) { notifyFeedback(`Đã lưu nhưng không tải lại được chi tiết: ${error.message || "Lỗi không xác định."}`); renderDetail(task); }
    };
    activeDetailEditor = { field, finish: cancel };

    if (field === "name") {
      const titleEl = dom.detail.querySelector(".detail-task-title");
      if (!titleEl) { cancel(); return; }
      const input = document.createElement("input");
      input.type = "text";
      input.className = "cell-editor-input detail-editor-input";
      input.value = task.task_title || "";
      input.setAttribute("aria-label", "Tên công việc");
      titleEl.replaceChildren(input);
      input.focus();
      input.select();
      const commit = async () => {
        if (settled) return;
        const value = input.value.trim();
        if (!value) { notifyFeedback("Tên công việc không được để trống."); input.focus(); return; }
        if (value === (task.task_title || "")) { cancel(); return; }
        input.disabled = true;
        const { error } = await state.db.from("tasks").update({ task_title: value }).eq("task_id", task.task_id);
        if (error) { fail(`Không lưu được tên công việc: ${error.message}`); return; }
        await done();
      };
      input.addEventListener("keydown", event => {
        if (event.key === "Enter") commit();
        else if (event.key === "Escape") cancel();
      });
      input.addEventListener("blur", () => { if (!settled) commit(); });
      return;
    }

    if (field === "deadline") {
      const wrap = dom.detail.querySelector('[data-detail-field="deadline"] strong');
      if (!wrap) { cancel(); return; }
      const input = document.createElement("input");
      input.type = "datetime-local";
      input.className = "cell-editor-input detail-editor-input";
      input.value = taskDeadlineInputValue(task);
      input.setAttribute("aria-label", "Deadline gói");
      wrap.replaceChildren(input);
      input.focus();
      const commit = async () => {
        if (settled) return;
        if (!input.value) { notifyFeedback("Chọn ngày giờ deadline."); input.focus(); return; }
        const [date, time] = input.value.split("T");
        const iso = vnDateTimeToISO(date, time);
        if (!iso) { notifyFeedback("Ngày giờ deadline chưa đúng."); input.focus(); return; }
        if (task.package_deadline_date === date && (task.package_deadline_time || "22:00") === time) { cancel(); return; }
        input.disabled = true;
        const { error } = await state.db.from("tasks").update({
          package_deadline_date: date, package_deadline_time: time, package_deadline_at: iso
        }).eq("task_id", task.task_id);
        if (error) { fail(`Không lưu được deadline: ${error.message}`); return; }
        await done();
      };
      input.addEventListener("keydown", event => {
        if (event.key === "Enter") commit();
        else if (event.key === "Escape") cancel();
      });
      input.addEventListener("blur", () => { if (!settled) commit(); });
      return;
    }

    if (field === "assignee") {
      const list = dom.detail.querySelector(".assignee-contact-list");
      if (!list) { cancel(); return; }
      const assignments = task.assignments || [];
      const wrap = document.createElement("div");
      wrap.className = "cell-editor-assignees";
      const selects = assignments.map(a => {
        const row = document.createElement("div");
        row.className = "cell-editor-row";
        const label = document.createElement("span");
        label.textContent = `${a.role || "Thành viên"}:`;
        const select = document.createElement("select");
        select.className = "cell-editor-input";
        const empty = document.createElement("option");
        empty.value = "";
        empty.textContent = "Chưa phân công";
        select.append(empty);
        membersForRole(a.role).forEach(m => {
          const option = document.createElement("option");
          option.value = m.id;
          option.textContent = m.label;
          select.append(option);
        });
        select.value = a.member_id ? String(a.member_id) : "";
        row.append(label, select);
        wrap.append(row);
        return { assignment: a, select };
      });
      const actions = document.createElement("div");
      actions.className = "cell-editor-actions";
      const okButton = document.createElement("button");
      okButton.type = "button";
      okButton.className = "cell-editor-ok";
      okButton.textContent = "Lưu";
      const cancelButton = document.createElement("button");
      cancelButton.type = "button";
      cancelButton.textContent = "Hủy";
      okButton.addEventListener("click", async () => {
        if (settled) return;
        okButton.disabled = true;
        cancelButton.disabled = true;
        try {
          for (const { assignment, select } of selects) {
            const nextId = select.value || null;
            const prevId = assignment.member_id ? String(assignment.member_id) : null;
            if (nextId === prevId) continue;
            const patch = { member_id: nextId };
            if (nextId && assignment.backup_member_id && String(assignment.backup_member_id) === nextId) {
              patch.backup_member_id = null; // tránh chính = dự phòng
            }
            const { error } = await state.db.from("task_assignments").update(patch)
              .eq("task_id", task.task_id).eq("role", assignment.role);
            if (error) throw error;
          }
        } catch (error) {
          fail(`Không lưu được người phụ trách: ${error.message || "Lỗi không xác định."}`);
          return;
        }
        await done();
      });
      cancelButton.addEventListener("click", () => cancel());
      actions.append(okButton, cancelButton);
      wrap.append(actions);
      list.replaceChildren(wrap);
      selects[0]?.select.focus();
    }
  }

  function bind() {
    let searchTimer;
    dom.search?.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(applyFilters, 200);
    });
    dom.sort?.addEventListener("change", applyFilters);
    dom.groupFilter?.addEventListener("change", applyFilters);

    dom.toggleFilters?.addEventListener("click", () => {
      dom.advancedFilters.hidden = !dom.advancedFilters.hidden;
      dom.toggleFilters.setAttribute("aria-expanded", String(!dom.advancedFilters.hidden));
    });
    dom.resetFilters?.addEventListener("click", () => {
      dom.search.value = "";
      if (dom.groupFilter) dom.groupFilter.value = "";
      state.group = "";
      state.status = "all";
      state.overdueOnly = false;
      state.detailEventId = null;
      dom.groupTabs.forEach(b => b.classList.toggle("active", !b.dataset.group));
      syncFilterControls();
      applyFilters();
    });

    document.addEventListener("click", event => {
      if (!event.target.closest(".filter-menu-container") && !dom.advancedFilters.hidden) {
        dom.advancedFilters.hidden = true;
        dom.toggleFilters.setAttribute("aria-expanded", "false");
      }
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && !dom.advancedFilters.hidden) {
        dom.advancedFilters.hidden = true;
        dom.toggleFilters.setAttribute("aria-expanded", "false");
        dom.toggleFilters.focus();
      }
    });

    dom.groupTabs.forEach(button => button.addEventListener("click", () => {
      state.group = button.dataset.group || "";
      dom.groupTabs.forEach(b => b.classList.toggle("active", b === button));
      applyFilters();
    }));
    dom.statusTabs.forEach(button => button.addEventListener("click", () => {
      if (button.hasAttribute("data-overdue-filter")) {
        state.overdueOnly = !state.overdueOnly;
      } else {
        state.status = button.dataset.status || "all";
      }
      syncFilterControls();
      applyFilters();
    }));
    dom.overdueCard?.addEventListener("click", () => {
      state.overdueOnly = !state.overdueOnly;
      syncFilterControls();
      applyFilters();
    });

    dom.tbody?.addEventListener("click", event => {
      const detailBtn = event.target.closest("[data-event-detail]");
      if (detailBtn) {
        state.detailEventId = detailBtn.dataset.eventDetail;
        applyFilters();
        return;
      }
      const row = event.target.closest("[data-task-id]");
      if (row) openDetail(row.dataset.taskId);
    });
    dom.detailBackBtn?.addEventListener("click", () => {
      state.detailEventId = null;
      applyFilters();
    });
    dom.tbody?.addEventListener("dblclick", event => {
      const cell = event.target.closest("td");
      const row = event.target.closest("[data-task-id]");
      if (!cell || !row) return;
      const task = state.tasks.find(t => String(t.task_id) === String(row.dataset.taskId));
      if (!task) return;
      const columnIndex = [...row.cells].indexOf(cell);
      const column = Object.keys(EDITABLE_COLUMNS).find(key => EDITABLE_COLUMNS[key] === columnIndex);
      if (!column) return;
      event.preventDefault();
      startCellEdit(cell, task, column);
    });
    dom.tbody?.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        const row = event.target.closest("[data-task-id]");
        if (row) { event.preventDefault(); openDetail(row.dataset.taskId); }
      }
    });
    dom.teamDeadlineList?.addEventListener("click", event => {
      const button = event.target.closest("[data-team-deadline-task]");
      if (button) openDetail(button.dataset.teamDeadlineTask);
    });
    dom.teamDeadlineList?.addEventListener("change", event => {
      const checkbox = event.target.closest("[data-select-deadline-task]");
      if (!checkbox) return;
      const taskId = checkbox.dataset.selectDeadlineTask;
      if (checkbox.checked) state.selectedDeadlineTaskIds.add(taskId);
      else state.selectedDeadlineTaskIds.delete(taskId);
      setDeadlineFeedback("");
      renderTeamDeadlines();
    });
    dom.teamDeadlineDays?.addEventListener("change", () => {
      const inputValue = dom.teamDeadlineDays.value.trim();
      const days = Number(inputValue);
      if (!inputValue || !Number.isSafeInteger(days) || days < 0) {
        dom.teamDeadlineDays.value = String(state.deadlineWindowDays);
        return;
      }
      state.deadlineWindowDays = days;
      state.selectedDeadlineTaskIds.clear();
      setDeadlineFeedback("");
      renderTeamDeadlines();
    });
    dom.selectAllTeamDeadlineTasks?.addEventListener("change", () => {
      const upcomingIds = state.tasks
        .filter(task => daysUntilDeadline(task) !== null)
        .map(task => String(task.task_id));
      state.selectedDeadlineTaskIds = dom.selectAllTeamDeadlineTasks.checked
        ? new Set(upcomingIds)
        : new Set();
      setDeadlineFeedback("");
      renderTeamDeadlines();
    });
    dom.remindSelectedTeamTasks?.addEventListener("click", remindSelectedTasks);
    dom.detail?.addEventListener("click", event => {
      const editButton = event.target.closest("[data-detail-edit]");
      if (editButton && state.selected) {
        startDetailEdit(editButton.dataset.detailEdit, state.selected);
        return;
      }
      if (event.target.closest("[data-back-task]")) {
        goBackToPreviousTask();
        return;
      }
      const dependencyButton = event.target.closest("[data-open-dependency]");
      if (dependencyButton?.dataset.openDependency) {
        openDetail(dependencyButton.dataset.openDependency, "dependency");
      }
    });

    dom.previous?.addEventListener("click", () => {
      if (state.page > 1) { state.page--; render(); }
    });
    dom.next?.addEventListener("click", () => {
      if (state.page < Math.ceil(state.filtered.length / PAGE_SIZE)) { state.page++; render(); }
    });

    document.querySelectorAll("[data-close-modal]").forEach(button => {
      button.addEventListener("click", () => closeModal(document.getElementById(button.dataset.closeModal)));
    });
    [dom.detailModal, dom.progressModal].forEach(modal => modal?.addEventListener("click", e => {
      if (e.target === modal) closeModal(modal);
    }));
    dom.updateButton?.addEventListener("click", openProgress);
    dom.form?.addEventListener("submit", saveProgress);
    document.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        if (activeCellEditor) { closeCellEditor(); return; }
        closeModal(dom.progressModal);
        closeModal(dom.detailModal);
      }
    });
  }

  function syncFilterControls() {
    dom.statusTabs.forEach(button => {
      const isOverdueTab = button.hasAttribute("data-overdue-filter");
      const active = isOverdueTab
        ? state.overdueOnly
        : button.dataset.status === state.status;
      button.classList.toggle("active", active);
      if (isOverdueTab) button.setAttribute("aria-pressed", String(state.overdueOnly));
    });
    dom.overdueCard?.classList.toggle("is-active", state.overdueOnly);
    dom.overdueCard?.setAttribute("aria-pressed", String(state.overdueOnly));
  }

  async function init() {
    bind();
    state.db = client();
    if (!state.db) {
      showMessage("Không tìm thấy Supabase client. Hãy nạp Supabase SDK và supabase.js trước task-list.js.");
      return;
    }

    try {
      const { data, error } = await state.db.auth.getSession();
      if (error) throw error;
      const user = data.session?.user;
      state.currentUser = user || null;
      state.currentUserId = user?.id || null;
      if (CONFIG.memberId) state.memberId = String(CONFIG.memberId);

      if (user) {
        const { data: membership, error: membershipError } = await state.db
          .from("team_members")
          .select("member_id, account_role, workspace_id")
          .eq("user_id", user.id)
          .maybeSingle();
        if (membershipError) console.error("[task-list] Không thể tải vai trò tài khoản:", membershipError);
        const accountRole = String(membership?.account_role || user.app_metadata?.role || "")
          .trim().toLocaleLowerCase("vi");
        state.accountRole = accountRole;
        state.membershipWorkspaceId = membership?.workspace_id || null;
        state.isTeamLeader = ["leader", "team_leader", "trưởng nhóm"].includes(accountRole);
        state.memberId = state.memberId || membership?.member_id ||
          user?.user_metadata?.member_id || user?.app_metadata?.member_id || null;
      }
      if (dom.pageNote) dom.pageNote.hidden = state.isTeamLeader;
      await loadData();
    } catch (error) {
      console.error("[task-list]", error);
      showMessage(error.message || "Không thể tải danh sách công việc. Kiểm tra quyền truy cập Supabase/RLS.");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else init();

  // Hook cho smoke test (drive-fixed/test-inline-edit.js, test-detail-modal-edit.js).
  window.TaskListInlineEdit = { vnDateTimeToISO, isoToDatetimeLocalValue, isLiveTask };
  window.TaskListDetailEdit = { detailEditableFields, editableColumnsFor, startDetailEdit };
})();
