
/* =====================================================
   MULTIMEDIA TASK - MEMBERS PAGE
   Member Management
   API-ready: Không sử dụng dữ liệu test
===================================================== */


/* =====================================================
   1. API CONFIGURATION
===================================================== */

// Dữ liệu lấy từ API, không khởi tạo dữ liệu mẫu.
let members = [];

let currentFilter = "all";
let currentMemberId = null;
let currentAccountMemberId = null;
let currentAccountIsTeamLeader = false;
let currentWorkspace = null;
let currentUserCanManageWorkspace = false;
let workspaceMemberRemovalReady = false;
let currentWorkspaceMemberIds = new Set();
let currentUser = null;
let searchKeyword = "";
let isLoading = false;
let availabilityByDay = {};


/* =====================================================
   2. DOM ELEMENTS
===================================================== */

const DOM = {
    search: document.getElementById("memberSearch"),

    tableBody: document.getElementById("memberTableBody"),

    emptyState: document.getElementById("memberEmptyState"),

    totalCount: document.getElementById("totalMemberCount"),

    filteredCount: document.getElementById("filteredMemberCount"),

    tableTitle: document.getElementById("tableTitle"),

    footerInfo: document.getElementById("tableFooterInfo"),

    filters: document.querySelectorAll(".filter-btn"),

    clearFilter: document.getElementById("clearFilter"),

    openAddButton: document.getElementById("openAddMember"),

    addModal: document.getElementById("addMemberModal"),

    updateModal: document.getElementById("updateMemberModal"),

    addForm: document.getElementById("addMemberForm"),

    outgoingInvitations: document.getElementById("outgoingWorkspaceInvitations"),

    incomingInvitations: document.getElementById("incomingWorkspaceInvitations"),

    invitationFeedback: document.getElementById("workspaceInvitationFeedback"),

    updateForm: document.getElementById("updateMemberForm"),

    detailPanel: document.getElementById("memberDetailPanel"),

    detailContent: document.getElementById("memberDetailContent"),

    closeDetail: document.getElementById("closeDetailPanel"),

    removeConfirmModal: document.getElementById("removeMemberConfirmModal"),

    removeConfirmTitle: document.getElementById("removeMemberConfirmTitle"),

    removeConfirmStepOne: document.getElementById("removeMemberConfirmStepOne"),

    removeConfirmStepTwo: document.getElementById("removeMemberConfirmStepTwo"),

    removeConfirmName: document.getElementById("removeMemberConfirmName"),

    removeConfirmNameFinal: document.getElementById("removeMemberConfirmNameFinal"),

    continueMemberRemoval: document.getElementById("continueMemberRemoval"),

    confirmMemberRemoval: document.getElementById("confirmMemberRemoval")
};

let pendingMemberRemoval = null;

if (DOM.openAddButton) {
    DOM.openAddButton.hidden = true;
}
/* =====================================================
   4. LOAD MEMBERS FROM DATABASE
===================================================== */

const MEMBER_PROFILE_FIELDS = `
    member_id,
    workspace_id,
    member_label,
    email,
    is_active,
    n_roles_in_roster,
    n_tasks_assigned,
    member_roles (
        role,
        in_roster,
        n_tasks_assigned
    )
`;

// Đếm số phân công đang mở của từng thành viên (người phụ trách chính,
// chưa hoàn thành) — cùng cách đếm với TimelineEngine.countOpenAssignments.
function countOpenAssignments(rows) {
    const counts = new Map();
    (rows || []).forEach(row => {
        if (!row || row.member_id == null) return;
        if (row.is_done === true) return;
        const id = String(row.member_id);
        counts.set(id, (counts.get(id) || 0) + 1);
    });
    return counts;
}

// Danh sách việc cho panel chi tiết thành viên: nối task_assignments với
// tasks theo task_id. Trước đây loadMembers không hề nạp member.tasks nên
// panel luôn hiện "Công việc đang thực hiện (0)" và số đã hoàn thành 0,
// dù số việc được giao (đếm từ task_assignments) là số thật.
// Việc đã hủy (is_cancelled) bị loại; việc coi là hoàn thành khi
// assignment.is_done = true hoặc tasks.status = "completed".
function buildMemberTaskLists(assignmentRows, taskRows) {
    const taskById = new Map();
    (taskRows || []).forEach(task => {
        if (!task || task.task_id == null) return;
        if (task.is_cancelled === true) return;
        taskById.set(String(task.task_id), task);
    });
    const lists = new Map();
    (assignmentRows || []).forEach(row => {
        if (!row || row.member_id == null || row.task_id == null) return;
        const task = taskById.get(String(row.task_id));
        if (!task) return;
        const id = String(row.member_id);
        if (!lists.has(id)) lists.set(id, { tasks: [], completedTasks: 0 });
        const entry = lists.get(id);
        const completed = row.is_done === true || task.status === "completed";
        if (completed) entry.completedTasks += 1;
        entry.tasks.push({
            title: task.task_title || "",
            deadline: task.package_deadline_date ||
                (task.package_deadline_at ? String(task.package_deadline_at).slice(0, 10) : ""),
            status: completed ? "completed" : (task.status || "not_started")
        });
    });
    return lists;
}

async function loadMemberProfiles() {
    const client = window.supabaseClient;
    const result = await client
        .from("members")
        .select(`removed_from_workspace_at, ${MEMBER_PROFILE_FIELDS}`);

    if (!result.error) {
        workspaceMemberRemovalReady = true;
        return result;
    }

    const errorText = `${result.error.message || ""} ${result.error.details || ""}`;
    if (!errorText.includes("removed_from_workspace_at")) {
        throw result.error;
    }

    workspaceMemberRemovalReady = false;
    return client
        .from("members")
        .select(MEMBER_PROFILE_FIELDS);
}

async function loadMembers() {
    showLoading();

    try {
        const { data: sessionData, error: sessionError } =
            await window.supabaseClient.auth.getSession();
        if (sessionError) throw sessionError;
        const user = sessionData.session?.user || null;
        currentUser = user;

        const [membersResult, availabilityResult, accountRolesResult, assignmentsResult, tasksResult] = await Promise.all([
            loadMemberProfiles(),
            window.supabaseClient
                .from("member_availability")
                .select("availability_id, member_id, weekday, start_time, end_time")
                .order("weekday")
                .order("start_time"),
            window.supabaseClient
                .from("team_members")
                .select("user_id, member_id, account_role"),
            // Đếm việc thật từ task_assignments: cột n_tasks_assigned
            // không được duy trì (luôn 0) nên số việc hiển thị trước đây
            // luôn là 0. Lỗi ở truy vấn này thì quay về cột cũ.
            Promise.resolve()
                .then(() => window.supabaseClient
                    .from("task_assignments")
                    .select("member_id, task_id, is_done"))
                .catch(error => ({ data: null, error })),
            // Chi tiết việc cho panel thành viên (tiêu đề, hạn, trạng thái).
            // Lỗi ở truy vấn này chỉ làm danh sách việc trống như trước,
            // không chặn việc tải danh sách thành viên.
            Promise.resolve()
                .then(() => window.supabaseClient
                    .from("tasks")
                    .select("task_id, task_title, package_deadline_date, package_deadline_at, status, is_cancelled"))
                .catch(error => ({ data: null, error }))
        ]);

        if (membersResult.error) throw membersResult.error;
        if (availabilityResult.error) throw availabilityResult.error;
        if (accountRolesResult.error) throw accountRolesResult.error;

        const ownMembership = (accountRolesResult.data || []).find(row =>
            user && String(row.user_id) === String(user.id)
        );
        currentAccountMemberId = ownMembership?.member_id ||
            user?.user_metadata?.member_id ||
            user?.app_metadata?.member_id ||
            null;
        currentAccountIsTeamLeader = isTeamLeaderRole(
            ownMembership?.account_role || user?.app_metadata?.role
        );

        const availabilityByMember = new Map();
        (availabilityResult.data || []).forEach(row => {
            const memberAvailability = availabilityByMember.get(String(row.member_id)) || [];
            memberAvailability.push(row);
            availabilityByMember.set(String(row.member_id), memberAvailability);
        });
        const openTaskCounts = assignmentsResult?.error
            ? null
            : countOpenAssignments(assignmentsResult?.data || []);
        const memberTaskLists = (assignmentsResult?.error || tasksResult?.error)
            ? new Map()
            : buildMemberTaskLists(assignmentsResult?.data || [], tasksResult?.data || []);
        const accountRoleByMember = new Map(
            (accountRolesResult.data || []).map(row => [
                String(row.member_id),
                formatAccountRole(row.account_role)
            ])
        );

        members = (membersResult.data || []).map(member => {
            const roles = Array.isArray(member.member_roles)
                ? member.member_roles
                : [];
            const groups = [...new Set(roles
                .map(memberRole => normalizeMemberGroup(memberRole.role))
                .filter(Boolean))];

            return {
                id: member.member_id,
                workspaceId: member.workspace_id || null,
                removedFromWorkspace: Boolean(member.removed_from_workspace_at),
                name: member.member_label || "",
                email: member.email || "",
                groups,
                group: groups.join(", "),
                role: accountRoleByMember.get(String(member.member_id)) || "Thành viên",
                status: member.is_active
                    ? "active"
                    : "inactive",
                assignedTasks: openTaskCounts
                    ? (openTaskCounts.get(String(member.member_id)) || 0)
                    : (Number(member.n_tasks_assigned) || 0),
                tasks: memberTaskLists.get(String(member.member_id))?.tasks || [],
                completedTasks: memberTaskLists.get(String(member.member_id))?.completedTasks || 0,
                member_roles: roles,
                availability: availabilityByMember.get(String(member.member_id)) || []
            };
        });

        await loadWorkspaceInvitations(user);
        const workspaceMembers = members.filter(member => {
            if (member.removedFromWorkspace) return false;
            const belongsToWorkspace = currentWorkspace?.workspace_id &&
                String(member.workspaceId) === String(currentWorkspace.workspace_id);
            const hasLegacyWorkspaceLink = currentWorkspaceMemberIds.has(String(member.id));
            const isCurrentMember = currentAccountMemberId &&
                String(currentAccountMemberId) === String(member.id);
            return belongsToWorkspace || hasLegacyWorkspaceLink || isCurrentMember;
        });
        members = workspaceMembers;
        renderMembers();
        updateMemberCounts();
        refreshEventMembersPanel();
    } catch (error) {
        console.error("Không thể tải danh sách thành viên:", error);
        showError("Không thể tải danh sách thành viên.");
    }
}

function invitationStatusLabel(status) {
    return {
        pending: "Đang chờ",
        accepted: "Đã chấp nhận",
        cancelled: "Đã hủy",
        declined: "Đã từ chối"
    }[status] || status;
}

function renderWorkspaceInvitations(container, invitations, direction) {
    if (!container) return;
    container.replaceChildren();

    if (!invitations.length) {
        const emptyMessage = document.createElement("p");
        emptyMessage.className = "workspace-invitations-empty";
        emptyMessage.textContent = "Chưa có lời mời.";
        container.appendChild(emptyMessage);
        return;
    }

    invitations.forEach(invitation => {
        const item = document.createElement("article");
        item.className = "workspace-invitation-item";

        const details = document.createElement("div");
        details.className = "workspace-invitation-details";

        const email = document.createElement("strong");
        email.textContent = invitation.email;
        details.appendChild(email);

        const status = document.createElement("span");
        status.className = `workspace-invitation-status is-${invitation.status}`;
        status.textContent = invitationStatusLabel(invitation.status);
        details.appendChild(status);

        const actions = document.createElement("div");
        actions.className = "workspace-invitation-actions";
        if (invitation.status === "pending") {
            const actionNames = direction === "incoming"
                ? [["accept", "Chấp nhận"], ["decline", "Từ chối"]]
                : [["cancel", "Hủy lời mời"]];
            actionNames.forEach(([action, label]) => {
                const button = document.createElement("button");
                button.type = "button";
                button.dataset.invitationAction = action;
                button.dataset.invitationId = invitation.invitation_id;
                button.textContent = label;
                actions.appendChild(button);
            });
        }

        item.append(details, actions);
        container.appendChild(item);
    });
}

async function loadWorkspaceInvitations(user) {
    const showLoadError = message => {
        [DOM.outgoingInvitations, DOM.incomingInvitations].forEach(container => {
            if (!container) return;
            container.replaceChildren();
            const errorMessage = document.createElement("p");
            errorMessage.className = "workspace-invitations-error";
            errorMessage.textContent = message;
            container.appendChild(errorMessage);
        });
    };

    if (!user?.id) {
        currentWorkspace = null;
        if (DOM.openAddButton) DOM.openAddButton.hidden = true;
        currentWorkspaceMemberIds = new Set();
        showLoadError("Cần đăng nhập để tải lời mời workspace.");
        return;
    }

    try {
        if (typeof window.ensurePersonalWorkspace !== "function") {
            throw new Error("Chưa khởi tạo chức năng tải workspace cá nhân.");
        }

        currentWorkspace = await window.ensurePersonalWorkspace(user);
        const isWorkspaceOwner = String(currentWorkspace.created_by) === String(user.id);

        const client = window.supabaseClient;
        const outgoingRequest = isWorkspaceOwner || currentAccountIsTeamLeader
            ? client
                .from("workspace_invitations")
                .select("invitation_id, email, member_id, status, created_at")
                .eq("workspace_id", currentWorkspace.workspace_id)
                .order("created_at", { ascending: false })
            : Promise.resolve({ data: [], error: null });
        const incomingRequest = user.email
            ? client
                .from("workspace_invitations")
                .select("invitation_id, workspace_id, email, member_id, status, created_at")
                .ilike("email", user.email)
                .order("created_at", { ascending: false })
            : Promise.resolve({ data: [], error: null });
        const workspaceMembersRequest = client
            .from("team_members")
            .select("member_id")
            .eq("workspace_id", currentWorkspace.workspace_id);

        const [outgoingResult, incomingResult, workspaceMembersResult] = await Promise.all([
            outgoingRequest,
            incomingRequest,
            workspaceMembersRequest
        ]);
        if (outgoingResult.error) throw outgoingResult.error;
        if (incomingResult.error) throw incomingResult.error;
        if (workspaceMembersResult.error) throw workspaceMembersResult.error;

        const hasAcceptedWorkspaceInvitation = (incomingResult.data || []).some(invitation =>
            invitation.status === "accepted" &&
            String(invitation.workspace_id) === String(currentWorkspace.workspace_id)
        );
        currentUserCanManageWorkspace = currentAccountIsTeamLeader &&
            (isWorkspaceOwner || hasAcceptedWorkspaceInvitation);
        const workspaceMemberIds = (workspaceMembersResult.data || [])
            .map(membership => String(membership.member_id));
        const acceptedInvitationMemberIds = [
            ...(outgoingResult.data || []),
            ...(incomingResult.data || [])
        ]
            .filter(invitation =>
                invitation.status === "accepted" &&
                String(invitation.workspace_id || currentWorkspace.workspace_id) ===
                    String(currentWorkspace.workspace_id) &&
                invitation.member_id
            )
            .map(invitation => String(invitation.member_id));
        currentWorkspaceMemberIds = new Set([
            ...workspaceMemberIds,
            ...acceptedInvitationMemberIds
        ]);
        if (DOM.openAddButton) {
            DOM.openAddButton.hidden = !currentUserCanManageWorkspace;
        }

        renderWorkspaceInvitations(
            DOM.outgoingInvitations,
            outgoingResult.data || [],
            "outgoing"
        );
        renderWorkspaceInvitations(
            DOM.incomingInvitations,
            incomingResult.data || [],
            "incoming"
        );
    } catch (error) {
        console.error("Không thể tải lời mời workspace:", error);
        currentWorkspace = null;
        currentUserCanManageWorkspace = false;
        currentWorkspaceMemberIds = new Set();
        if (DOM.openAddButton) DOM.openAddButton.hidden = true;
        showLoadError("Không thể tải lời mời. Vui lòng kiểm tra quyền truy cập Supabase.");
    }
}


/* =====================================================
   5. FILTER MEMBERS
===================================================== */

function getFilteredMembers() {

    return members.filter(member => {

        const keyword = searchKeyword.toLowerCase();

        const name = (member.name || "").toLowerCase();

        const email = (member.email || "").toLowerCase();

        const groups = getMemberGroups(member);

        const matchesSearch =
            name.includes(keyword) ||
            email.includes(keyword);

        const matchesGroup =
            currentFilter === "all" ||
            groups.some(group =>
                normalizeMemberGroup(group) === normalizeMemberGroup(currentFilter)
            );

        return matchesSearch && matchesGroup;

    }).sort((memberA, memberB) => {
        const memberAIsCurrent = currentAccountMemberId != null &&
            String(memberA.id) === String(currentAccountMemberId);
        const memberBIsCurrent = currentAccountMemberId != null &&
            String(memberB.id) === String(currentAccountMemberId);
        return Number(memberBIsCurrent) - Number(memberAIsCurrent);
    });

}


function getMemberGroups(member) {
    const roles = Array.isArray(member.member_roles)
        ? member.member_roles.map(memberRole => memberRole.role)
        : [];
    const legacyGroups = [member.group, member.department]
        .flatMap(value => Array.isArray(value)
            ? value
            : String(value || "").split(","));
    const groups = [
        ...(Array.isArray(member.groups) ? member.groups : []),
        ...roles,
        ...legacyGroups
    ]
        .filter(Boolean)
        .map(normalizeMemberGroup)
        .filter(Boolean);

    return [...new Set(groups)];
}

function normalizeMemberGroup(value) {
    const normalized = String(value || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_");

    const groupLabels = {
        edit: "Edit",
        editor: "Edit",
        video_editor: "Edit",
        design: "Design",
        designer: "Design",
        content: "Content",
        content_writer: "Content",
        content_creator: "Content",
        photo: "Photo",
        photographer: "Photo",
        photography: "Photo"
    };

    return groupLabels[normalized] || String(value || "").trim();
}

function formatAccountRole(value) {
    const role = String(value || "").trim().toLowerCase();
    if (isTeamLeaderRole(role)) return "Trưởng nhóm";
    if (role === "member" || role === "thành viên") return "Thành viên";
    return value ? String(value).trim() : "Thành viên";
}

function isTeamLeaderRole(value) {
    return ["leader", "team_leader", "trưởng nhóm"]
        .includes(String(value || "").trim().toLocaleLowerCase("vi"));
}

function canUpdateMember(memberId) {
    return currentAccountIsTeamLeader ||
        (currentAccountMemberId != null &&
            String(currentAccountMemberId) === String(memberId));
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

function notifyFeedback(message, type = "info") {
    if (window.AppFeedback?.toast) {
        window.AppFeedback.toast(message, type);
    } else {
        window.alert(message);
    }
}

/* =====================================================
   6. RENDER MEMBER TABLE
===================================================== */

function renderMembers() {

    if (!DOM.tableBody) return;

    const filteredMembers = getFilteredMembers();

    DOM.tableBody.innerHTML = "";

    if (filteredMembers.length === 0) {

        DOM.emptyState.hidden = false;

        DOM.tableBody.innerHTML = "";

        updateTableInfo(0);

        return;

    }

    DOM.emptyState.hidden = true;

    filteredMembers.forEach(member => {

        const row = document.createElement("tr");

        const group = getMemberGroups(member).join(", ");

        const role = member.role || "Thành viên";

        const status = member.status || "active";

        const isActive =
            status === "active" ||
            status === "Đang hoạt động";

        row.dataset.memberId = member.id;
        if (currentAccountMemberId != null &&
            String(member.id) === String(currentAccountMemberId)) {
            row.classList.add("current-user-member");
        }

        row.innerHTML = `

            <td>
                <div class="member-name-cell">

                    <div class="member-avatar">
                        ${escapeHTML(getInitials(member.name))}
                    </div>

                    <span>
                        ${escapeHTML(member.name || "Chưa có tên")}
                    </span>

                </div>
            </td>

            <td>
                <span class="group-badge">
                    ${escapeHTML(group || "Chưa phân nhóm")}
                </span>
            </td>

            <td>
                <span class="member-role">
                    ${escapeHTML(role)}
                </span>
            </td>

            <td class="member-email">
                ${escapeHTML(member.email || "Chưa cập nhật")}
            </td>

            <td>
                <span class="member-status ${isActive ? "" : "inactive"}">
                    ${isActive ? "Đang hoạt động" : "Không hoạt động"}
                </span>
            </td>

            <td>
                <button
                    type="button"
                    class="member-action-btn"
                    data-action="detail"
                    data-id="${escapeHTML(member.id)}"
                    title="Xem chi tiết"
                >
                    <i data-lucide="ellipsis"></i>
                </button>
            </td>

        `;

        DOM.tableBody.appendChild(row);

    });

    syncResponsiveTableLabels(DOM.tableBody);

    updateTableInfo(filteredMembers.length);

    refreshIcons();

}


/* =====================================================
   7. UPDATE MEMBER COUNTS
===================================================== */

function updateMemberCounts() {

    if (DOM.totalCount) {
        DOM.totalCount.textContent = members.length;
    }

    document.querySelectorAll("[data-count]").forEach(element => {

        const group = element.dataset.count;

        const count = members.filter(member => {

            return getMemberGroups(member).some(memberGroup =>
                normalizeMemberGroup(memberGroup) === normalizeMemberGroup(group)
            );

        }).length;

        element.textContent = count;

    });

}


function updateTableInfo(count) {

    if (DOM.filteredCount) {
        DOM.filteredCount.textContent =
            `${count} thành viên`;
    }

    if (DOM.footerInfo) {

        DOM.footerInfo.textContent =
            `Hiển thị ${count} trong ${members.length} thành viên`;

    }

    if (DOM.clearFilter) {

        DOM.clearFilter.hidden =
            currentFilter === "all" && searchKeyword === "";

    }

}


/* =====================================================
   8. SEARCH MEMBERS
===================================================== */

if (DOM.search) {

    DOM.search.addEventListener("input", event => {

        searchKeyword = event.target.value.trim();

        renderMembers();

    });

}


/* =====================================================
   9. FILTER BY GROUP
===================================================== */

DOM.filters.forEach(button => {

    button.addEventListener("click", () => {
        setMemberFilter(button.dataset.group);
    });

});

function setMemberFilter(group) {
    if (!group) return;

    currentFilter = group;

    DOM.filters.forEach(button => {
        button.classList.toggle("active", button.dataset.group === group);
    });
    updateTableTitle();
    renderMembers();
}


function updateTableTitle() {

    if (!DOM.tableTitle) return;

    DOM.tableTitle.textContent =
        currentFilter === "all"
            ? "Danh sách thành viên"
            : `Thành viên nhóm ${currentFilter}`;

}


/* CLEAR FILTER */

if (DOM.clearFilter) {

    DOM.clearFilter.addEventListener("click", () => {

        currentFilter = "all";

        searchKeyword = "";

        if (DOM.search) {
            DOM.search.value = "";
        }

        DOM.filters.forEach(button => {

            button.classList.toggle(
                "active",
                button.dataset.group === "all"
            );

        });

        updateTableTitle();

        renderMembers();

    });

}


/* =====================================================
   10. VIEW MEMBER DETAIL
===================================================== */

async function openMemberDetail(memberId) {

    try {

        const member = members.find(
            item => String(item.id) === String(memberId)
        );

        if (!member) return;

        currentMemberId = memberId;

        renderMemberDetail(member);

        DOM.detailPanel.hidden = false;

        refreshIcons();

    } catch (error) {

        console.error("Không thể tải chi tiết thành viên:", error);

    }

}


/* RENDER DETAIL */

function renderMemberDetail(member) {
    if (!DOM.detailContent) return;

    const tasks = Array.isArray(member.tasks)
        ? member.tasks
        : [];

    const assignedTasks =
        member.assignedTasks ?? tasks.length;

    const completedTasks =
        member.completedTasks ??
        tasks.filter(task => task.status === "completed").length;

    const activeTasks = tasks.filter(task =>
        task.status !== "completed"
    );
    const availability = renderAvailabilitySummary(member.availability || []);
    const canEditMember = canUpdateMember(member.id);
    const canRemoveMember = workspaceMemberRemovalReady &&
        currentUserCanManageWorkspace &&
        !isTeamLeaderRole(member.role) &&
        String(member.id) !== String(currentAccountMemberId);

    DOM.detailContent.innerHTML = `

        <div class="detail-profile">

            <div class="detail-avatar">
                ${escapeHTML(getInitials(member.name))}
            </div>

            <div class="detail-profile-info">

                <h2>${escapeHTML(member.name || "")}</h2>

                <p>${escapeHTML(member.email || "")}</p>

            </div>

        </div>


        <div class="detail-section">

            <h4>Thông tin thành viên</h4>

            <div class="detail-info-row">
                <span>Nhóm chức năng</span>
                <strong>
                    ${escapeHTML(getMemberGroups(member).join(", ") || "Chưa cập nhật")}
                </strong>
            </div>

            <div class="detail-info-row">
                <span>Vai trò</span>
                <strong>
                    ${escapeHTML(member.role || "Thành viên")}
                </strong>
            </div>

            <div class="detail-info-row">
                <span>Trạng thái tài khoản</span>
                <strong>
                    ${member.status === "inactive"
                        ? "Không hoạt động"
                        : "Đang hoạt động"}
                </strong>
            </div>

        </div>


        <div class="detail-divider"></div>


        <div class="detail-stats">

            <div class="detail-stat-card">

                <span>Công việc được giao</span>

                <strong>${Number(assignedTasks) || 0}</strong>

            </div>

            <div class="detail-stat-card">

                <span>Công việc đã hoàn thành</span>

                <strong>${Number(completedTasks) || 0}</strong>

            </div>

        </div>


        <div class="detail-section">

            <h4>
                Công việc đang thực hiện
                (${activeTasks.length})
            </h4>

            <div class="detail-task-list">

                ${activeTasks.length
                    ? activeTasks.map(task => `

                        <div class="detail-task-item">

                            <div class="detail-task-icon">
                                <i data-lucide="file-text"></i>
                            </div>

                            <div class="detail-task-info">

                                <strong>
                                    ${escapeHTML(task.title || task.name || "")}
                                </strong>

                                <span>
                                    ${task.deadline
                                        ? `Hạn ${escapeHTML(task.deadline)}`
                                        : "Chưa có deadline"}
                                </span>

                            </div>

                        </div>

                    `).join("")
                    : `
                        <p class="field-description">
                            Không có công việc đang thực hiện.
                        </p>
                    `
                }

            </div>

        </div>

        <div class="detail-section">
            <h4>Thời gian rảnh</h4>
            ${availability}
        </div>


        ${canEditMember || canRemoveMember ? `
            <div class="detail-member-actions">
            ${canEditMember ? `
                <button
                    type="button"
                    class="save-btn"
                    id="openUpdateMember"
                    data-id="${escapeHTML(member.id)}"
                >
                    Cập nhật thông tin
                </button>
            ` : ""}
            ${canRemoveMember ? `
                <button
                    type="button"
                    class="delete-member-btn"
                    id="removeMemberFromWorkspace"
                    data-id="${escapeHTML(member.id)}"
                >
                    Xóa thành viên
                </button>
            ` : ""}
            </div>
        ` : ""}

    `;

    refreshIcons();

}


/* CLOSE DETAIL */

if (DOM.closeDetail) {

    DOM.closeDetail.addEventListener("click", () => {

        DOM.detailPanel.hidden = true;

        currentMemberId = null;

    });

}


/* =====================================================
   11. ADD MEMBER MODAL
===================================================== */

function openAddMemberModal() {
    if (
        !currentUser?.id ||
        !currentWorkspace ||
        !currentUserCanManageWorkspace ||
        !DOM.addModal
    ) return;

    setInvitationFeedback("");
    DOM.addModal.hidden = false;
    refreshIcons();
}


function closeAddMemberModal() {

    if (!DOM.addModal) return;

    DOM.addModal.hidden = true;
}

const toggleInitialPasswordButton = document.getElementById("toggleMemberInitialPassword");
toggleInitialPasswordButton?.addEventListener("click", () => {
    const passwordInput = DOM.addForm?.elements.initialPassword;
    if (!passwordInput) return;

    const showPassword = passwordInput.type === "password";
    passwordInput.type = showPassword ? "text" : "password";
    toggleInitialPasswordButton.textContent = showPassword ? "Ẩn" : "Hiện";
    toggleInitialPasswordButton.setAttribute(
        "aria-label",
        showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"
    );
});

if (DOM.openAddButton) {

    DOM.openAddButton.addEventListener(
        "click",
        openAddMemberModal
    );

}

function setInvitationFeedback(message, kind = "") {
    if (!DOM.invitationFeedback) return;
    DOM.invitationFeedback.textContent = message;
    DOM.invitationFeedback.classList.toggle("is-error", kind === "error");
    DOM.invitationFeedback.classList.toggle("is-success", kind === "success");
}

async function handleWorkspaceInvitationAction(event) {
    const button = event.target.closest("[data-invitation-action]");
    if (!button || button.disabled) return;

    const invitationId = button.dataset.invitationId;
    const action = button.dataset.invitationAction;
    const statusByAction = {
        accept: "accepted",
        decline: "declined",
        cancel: "cancelled"
    };
    const nextStatus = statusByAction[action];
    if (!invitationId || !nextStatus || !currentUser?.id) return;

    button.disabled = true;
    try {
        const client = window.supabaseClient;
        const updateValues = {
            status: nextStatus,
            responded_at: new Date().toISOString()
        };

        if (action === "accept") {
            const invitation = await client
                .from("workspace_invitations")
                .select("email")
                .eq("invitation_id", invitationId)
                .eq("status", "pending")
                .maybeSingle();
            if (invitation.error) throw invitation.error;
            if (!invitation.data) {
                throw new Error("Lời mời không còn ở trạng thái chờ phản hồi.");
            }

            const matchingMember = await client
                .from("members")
                .select("member_id")
                .ilike("email", invitation.data.email)
                .limit(1)
                .maybeSingle();
            if (matchingMember.error) throw matchingMember.error;
            updateValues.member_id = matchingMember.data?.member_id || null;
        }

        const { data, error } = await client
            .from("workspace_invitations")
            .update(updateValues)
            .eq("invitation_id", invitationId)
            .eq("status", "pending")
            .select("invitation_id")
            .maybeSingle();
        if (error) throw error;
        if (!data) {
            throw new Error("Lời mời đã được xử lý hoặc bạn không có quyền cập nhật.");
        }

        await loadMembers();
    } catch (error) {
        console.error("Không thể cập nhật lời mời workspace:", error);
        notifyFeedback("Không thể cập nhật lời mời. Vui lòng kiểm tra quyền truy cập Supabase.", "error");
        button.disabled = false;
    }
}

DOM.outgoingInvitations?.addEventListener("click", handleWorkspaceInvitationAction);
DOM.incomingInvitations?.addEventListener("click", handleWorkspaceInvitationAction);


/* =====================================================
   12. UPDATE MEMBER MODAL
===================================================== */

function openUpdateMemberModal(memberId) {

    const member = members.find(
        item => String(item.id) === String(memberId)
    );

    if (!member || !canUpdateMember(member.id) || !DOM.updateModal) return;

    currentMemberId = memberId;

    DOM.updateModal.hidden = false;

    // Xóa lựa chọn cũ trước khi điền nhóm chức năng của thành viên hiện tại.
    DOM.updateForm.reset();

    // Điền thông tin vào form dựa trên name của input.
    fillForm(DOM.updateForm, member);
    initializeAvailability(member.availability || {});
    showAvailabilityMessage("");

    refreshIcons();

}


function closeUpdateMemberModal() {

    if (!DOM.updateModal) return;

    DOM.updateModal.hidden = true;

}


// Hiển thị các nhóm đã chọn dưới dạng thẻ trong ô chọn.
function updateSelectedGroupsUI() {
    const selectedContainer = document.getElementById("selectedGroups");
    const optionsContainer = document.getElementById("groupOptions");

    if (!selectedContainer || !optionsContainer) return;

    const selectedValues = Array.from(
        optionsContainer.querySelectorAll('input[name="groups"]:checked')
    ).map(input => input.value);

    selectedContainer.innerHTML = `
        <span class="selected-group-tags">
            ${selectedValues.length
                ? selectedValues.map(group => `
                    <span class="selected-skill-tag">
                        ${escapeHTML(group)}
                        <span aria-hidden="true">×</span>
                    </span>
                `).join("")
                : '<span class="skill-placeholder">Chọn nhóm chức năng</span>'
            }
        </span>
        <span class="dropdown-arrow">⌄</span>
    `;
    selectedContainer.setAttribute("aria-expanded", String(!optionsContainer.hidden));
}

const AVAILABILITY_DAY_NAMES = {
    "2": "Thứ 2", "3": "Thứ 3", "4": "Thứ 4", "5": "Thứ 5",
    "6": "Thứ 6", "7": "Thứ 7", "8": "Chủ nhật"
};

const UI_DAY_TO_DB_WEEKDAY = {
    "2": 1, "3": 2, "4": 3, "5": 4, "6": 5, "7": 6, "8": 0
};

const DB_WEEKDAY_TO_UI_DAY = {
    0: "8", 1: "2", 2: "3", 3: "4", 4: "5", 5: "6", 6: "7"
};

const AVAILABILITY_START_LIMIT = "06:00";
const AVAILABILITY_END_LIMIT = "22:00";

function initializeAvailability(value = {}) {
    availabilityByDay = {};

    if (Array.isArray(value)) {
        value.forEach(row => {
            const day = DB_WEEKDAY_TO_UI_DAY[Number(row.weekday)];
            if (!day) return;
            if (!availabilityByDay[day]) availabilityByDay[day] = [];
            availabilityByDay[day].push({
                startTime: String(row.start_time).slice(0, 5),
                endTime: String(row.end_time).slice(0, 5)
            });
        });
    }

    renderAvailabilitySlots();
}

function renderAvailabilitySummary(rows) {
    const byDay = new Map();
    rows.forEach(row => {
        const name = AVAILABILITY_DAY_NAMES[DB_WEEKDAY_TO_UI_DAY[Number(row.weekday)]];
        if (!name) return;
        const ranges = byDay.get(name) || [];
        ranges.push(`${String(row.start_time).slice(0, 5)}–${String(row.end_time).slice(0, 5)}`);
        byDay.set(name, ranges);
    });

    if (!byDay.size) {
        return '<p class="field-description">Chưa có lịch rảnh.</p>';
    }

    return `<ul class="availability-summary">${[...byDay.entries()]
        .map(([day, ranges]) => `<li><strong>${day}</strong><span>${ranges.map(escapeHTML).join(", ")}</span></li>`)
        .join("")}</ul>`;
}

function getSelectedAvailabilityHours(ranges) {
    const hours = new Set();
    ranges.forEach(range => {
        for (let hour = 6; hour < 22; hour++) {
            const startTime = `${String(hour).padStart(2, "0")}:00`;
            const endTime = `${String(hour + 1).padStart(2, "0")}:00`;
            if (range.startTime < endTime && range.endTime > startTime) {
                hours.add(hour);
            }
        }
    });
    return hours;
}

function renderAvailabilitySlots() {
    const container = document.getElementById("availabilitySlots");
    const hidden = document.getElementById("availabilityValue");
    if (!container) return;

    const scrollPositions = new Map(
        [...container.querySelectorAll("[data-availability-hour-list]")]
            .map(list => [list.dataset.availabilityHourList, list.scrollLeft])
    );
    const selectedDays = Object.keys(availabilityByDay)
        .filter(day => Object.hasOwn(AVAILABILITY_DAY_NAMES, day))
        .sort((a, b) => Number(a) - Number(b));
    document.querySelectorAll(".weekday-list [data-availability-day]").forEach(button => {
        const day = button.dataset.availabilityDay;
        button.classList.toggle("is-active", selectedDays.includes(day));
        button.classList.toggle("has-hours", Boolean(availabilityByDay[day]?.length));
        button.setAttribute("aria-pressed", String(selectedDays.includes(day)));
    });

    const normalized = Object.fromEntries(
        selectedDays.map(day => [day, availabilityByDay[day] || []])
    );
    if (hidden) hidden.value = JSON.stringify(normalized);

    if (!selectedDays.length) {
        container.innerHTML = '<p class="availability-prompt">Chọn một thứ ở trên để thiết lập khung giờ rảnh.</p>';
        return;
    }

    container.innerHTML = selectedDays.map(day => {
        const selectedHours = getSelectedAvailabilityHours(availabilityByDay[day] || []);
        return `
            <section class="availability-day-row">
                <div class="availability-day-heading">
                    <strong>${AVAILABILITY_DAY_NAMES[day]}</strong>
                    <span>Chọn giờ rảnh</span>
                </div>
                <div class="availability-hour-list" data-availability-hour-list="${day}" role="group" aria-label="Chọn giờ rảnh ${AVAILABILITY_DAY_NAMES[day]}">
                    ${Array.from({ length: 16 }, (_, index) => index + 6).map(hour => {
                        const time = `${String(hour).padStart(2, "0")}:00`;
                        const endTime = `${String(hour + 1).padStart(2, "0")}:00`;
                        const selected = selectedHours.has(hour);
                        return `
                            <button type="button" class="availability-hour-option${selected ? " is-selected" : ""}"
                                    data-availability-hour="${hour}" data-day="${day}"
                                    aria-pressed="${selected}"
                                    aria-label="${time} đến ${endTime}">
                                ${time}
                            </button>
                        `;
                    }).join("")}
                </div>
            </section>
        `;
    }).join("") + '<p class="availability-help">Mỗi ô tương ứng 1 giờ. Chọn liên tiếp để tạo thành một khoảng giờ rảnh.</p>';

    container.querySelectorAll("[data-availability-hour-list]").forEach(list => {
        const scrollLeft = scrollPositions.get(list.dataset.availabilityHourList);
        if (scrollLeft !== undefined) list.scrollLeft = scrollLeft;
    });
}

document.addEventListener("click", event => {
    const dayButton = event.target.closest("[data-availability-day]");
    if (dayButton) {
        const day = dayButton.dataset.availabilityDay;
        if (Object.hasOwn(availabilityByDay, day)) {
            delete availabilityByDay[day];
        } else {
            availabilityByDay[day] = [];
        }
        renderAvailabilitySlots();
        return;
    }

    const hourButton = event.target.closest("[data-availability-hour]");
    if (hourButton) {
        const day = hourButton.dataset.day;
        const hour = Number(hourButton.dataset.availabilityHour);
        const selectedHours = getSelectedAvailabilityHours(availabilityByDay[day] || []);

        if (selectedHours.has(hour)) {
            selectedHours.delete(hour);
        } else {
            selectedHours.add(hour);
        }

        const sortedHours = [...selectedHours].sort((a, b) => a - b);
        const ranges = [];
        sortedHours.forEach(selectedHour => {
            const startTime = `${String(selectedHour).padStart(2, "0")}:00`;
            const endTime = `${String(selectedHour + 1).padStart(2, "0")}:00`;
            const previousRange = ranges[ranges.length - 1];
            if (previousRange && previousRange.endTime === startTime) {
                previousRange.endTime = endTime;
            } else {
                ranges.push({ startTime, endTime });
            }
        });
        availabilityByDay[day] = ranges;
        renderAvailabilitySlots();
    }
});

async function saveMemberAvailability() {
    const button = document.getElementById("saveAvailabilityButton");
    if (!currentMemberId || !button) return;
    if (!canUpdateMember(currentMemberId)) {
        showAvailabilityMessage("Bạn chỉ có thể cập nhật thời gian rảnh của chính mình.", "error");
        return;
    }

    const rows = [];
    for (const [day, ranges] of Object.entries(availabilityByDay)) {
        const sortedRanges = [...ranges].sort((a, b) => a.startTime.localeCompare(b.startTime));
        for (let index = 0; index < sortedRanges.length; index++) {
            const range = sortedRanges[index];
            if (!range.startTime || !range.endTime || range.endTime <= range.startTime) {
                showAvailabilityMessage("Mỗi khung giờ cần có giờ kết thúc sau giờ bắt đầu.", "error");
                return;
            }
            if (range.startTime < AVAILABILITY_START_LIMIT || range.endTime > AVAILABILITY_END_LIMIT) {
                showAvailabilityMessage("Khung giờ phải nằm trong khoảng 06:00–22:00.", "error");
                return;
            }
            if (index > 0 && range.startTime < sortedRanges[index - 1].endTime) {
                showAvailabilityMessage(`${AVAILABILITY_DAY_NAMES[day]} có các khung giờ bị chồng lấn.`, "error");
                return;
            }
            rows.push({
                member_id: currentMemberId,
                weekday: UI_DAY_TO_DB_WEEKDAY[day],
                start_time: range.startTime,
                end_time: range.endTime
            });
        }
    }

    const member = members.find(item => String(item.id) === String(currentMemberId));
    if (!member) {
        showAvailabilityMessage("Không tìm thấy thành viên cần cập nhật.", "error");
        return;
    }
    const previousRows = member.availability || [];
    button.disabled = true;
    button.textContent = "Đang lưu…";
    showAvailabilityMessage("");

    try {
        const { error: deleteError } = await window.supabaseClient
            .from("member_availability")
            .delete()
            .eq("member_id", currentMemberId);
        if (deleteError) throw deleteError;

        if (rows.length) {
            const { error: insertError } = await window.supabaseClient
                .from("member_availability")
                .insert(rows);
            if (insertError) {
                if (previousRows.length) {
                    const { error: restoreError } = await window.supabaseClient
                        .from("member_availability")
                        .insert(previousRows.map(({ member_id, weekday, start_time, end_time }) => ({
                            member_id, weekday, start_time, end_time
                        })));
                    if (restoreError) {
                        throw new Error(`Lưu lịch thất bại (${insertError.message}); khôi phục lịch cũ cũng thất bại (${restoreError.message}).`);
                    }
                }
                throw insertError;
            }
        }

        member.availability = rows;
        showAvailabilityMessage("Đã lưu thời gian rảnh.", "success");
        renderMemberDetail(member);
    } catch (error) {
        console.error("Không thể lưu thời gian rảnh:", error);
        showAvailabilityMessage(`Không lưu được thời gian rảnh: ${error.message}`, "error");
    } finally {
        button.disabled = false;
        button.textContent = "Lưu thời gian rảnh";
    }
}

function showAvailabilityMessage(text, type = "") {
    const message = document.getElementById("availabilityMessage");
    if (!message) return;
    message.textContent = text;
    message.classList.toggle("is-error", type === "error");
    message.classList.toggle("is-success", type === "success");
}

document.getElementById("saveAvailabilityButton")?.addEventListener("click", saveMemberAvailability);


// Mở/đóng danh sách nhóm và cập nhật thẻ khi checkbox thay đổi.
document.addEventListener("click", event => {
    const selectedContainer = event.target.closest("#selectedGroups");
    const optionsContainer = document.getElementById("groupOptions");

    if (selectedContainer && optionsContainer) {
        optionsContainer.hidden = !optionsContainer.hidden;
        selectedContainer.setAttribute("aria-expanded", String(!optionsContainer.hidden));
        return;
    }

    if (!event.target.closest("#groupSelect") && optionsContainer) {
        optionsContainer.hidden = true;
        const selected = document.getElementById("selectedGroups");
        if (selected) selected.setAttribute("aria-expanded", "false");
    }
});

document.addEventListener("change", event => {
    if (event.target.matches('#groupOptions input[name="groups"]')) {
        updateSelectedGroupsUI();
    }
});


/* =====================================================
   13. MODAL EVENTS
===================================================== */

document.addEventListener("click", event => {

    // Mở chi tiết thành viên
    const detailButton = event.target.closest(
        '[data-action="detail"]'
    );

    if (detailButton) {

        openMemberDetail(detailButton.dataset.id);

    }


    // Mở modal cập nhật
    const updateButton = event.target.closest(
        "#openUpdateMember"
    );

    if (updateButton) {

        openUpdateMemberModal(updateButton.dataset.id);

    }

    const removeMemberButton = event.target.closest("#removeMemberFromWorkspace");
    if (removeMemberButton) {
        openRemoveMemberConfirmation(removeMemberButton.dataset.id, removeMemberButton);
    }

    if (event.target.closest("#cancelMemberRemoval")) {
        pendingMemberRemoval = null;
    }

    // Đóng modal
    const closeButton = event.target.closest(
        "[data-close-modal], .close-modal, .cancel-btn"
    );

    if (closeButton) {

        const modal = closeButton.closest(".modal-overlay");

        if (modal) {
            modal.hidden = true;
        }

    }


    // Nhấn ra ngoài modal để đóng
    if (event.target.classList.contains("modal-overlay")) {
        event.target.hidden = true;
        if (event.target === DOM.removeConfirmModal) {
            pendingMemberRemoval = null;
        }
    }

});

function openRemoveMemberConfirmation(memberId, button) {
    const member = members.find(item => String(item.id) === String(memberId));
    if (!member) {
        notifyFeedback("Không tìm thấy thành viên cần xóa.", "error");
        return;
    }
    if (!currentUserCanManageWorkspace) {
        notifyFeedback("Chỉ trưởng nhóm mới có thể xóa thành viên khác khỏi workspace.", "error");
        return;
    }
    if (String(memberId) === String(currentAccountMemberId)) {
        notifyFeedback("Bạn không thể tự xóa mình khỏi workspace.", "error");
        return;
    }

    pendingMemberRemoval = { memberId, button };
    const memberName = member.name || "thành viên này";
    DOM.removeConfirmName.textContent = memberName;
    DOM.removeConfirmNameFinal.textContent = memberName;
    DOM.removeConfirmStepOne.hidden = false;
    DOM.removeConfirmStepTwo.hidden = true;
    DOM.continueMemberRemoval.hidden = false;
    DOM.confirmMemberRemoval.hidden = true;
    DOM.removeConfirmTitle.textContent = "Xác nhận xóa thành viên";
    DOM.removeConfirmModal.hidden = false;
}

DOM.continueMemberRemoval?.addEventListener("click", () => {
    if (!pendingMemberRemoval) return;
    DOM.removeConfirmStepOne.hidden = true;
    DOM.removeConfirmStepTwo.hidden = false;
    DOM.continueMemberRemoval.hidden = true;
    DOM.confirmMemberRemoval.hidden = false;
    DOM.removeConfirmTitle.textContent = "Xác nhận xóa lần cuối";
});

DOM.confirmMemberRemoval?.addEventListener("click", async () => {
    if (!pendingMemberRemoval) return;
    const { memberId, button } = pendingMemberRemoval;
    pendingMemberRemoval = null;
    DOM.removeConfirmModal.hidden = true;
    await removeWorkspaceMember(memberId, button);
});

async function removeWorkspaceMember(memberId, button) {
    const member = members.find(item => String(item.id) === String(memberId));
    if (!member) return;

    button.disabled = true;
    button.textContent = "Đang xóa…";
    try {
        const { error } = await window.supabaseClient.rpc("remove_workspace_member", {
            p_member_id: String(memberId)
        });
        if (error) throw error;

        DOM.detailPanel.hidden = true;
        currentMemberId = null;
        await loadMembers();
        notifyFeedback(`${member.name || "Thành viên"} đã được xóa khỏi workspace.`, "success");
    } catch (error) {
        console.error("Không thể xóa thành viên khỏi workspace:", error);
        notifyFeedback(`Không thể xóa thành viên khỏi workspace: ${error.message || "Lỗi Supabase không xác định."}`, "error");
    } finally {
        if (button.isConnected) {
            button.disabled = false;
            button.textContent = "Xóa thành viên";
        }
    }
}

/* =====================================================
   14. CREATE WORKSPACE MEMBER ACCOUNT
===================================================== */

async function createWorkspaceMemberAccount({
    memberName,
    email,
    initialPassword,
    accountRole
}) {
    const client = window.supabaseClient;
    if (!client?.functions?.invoke) {
        throw new Error("Supabase client chưa hỗ trợ gọi Edge Function.");
    }

    const { data, error } = await client.functions.invoke("create-workspace-member", {
        body: {
            memberName,
            email,
            initialPassword,
            accountRole,
            workspaceId: currentWorkspace.workspace_id
        }
    });

    if (error) {
        if (error.context instanceof Response) {
            const response = await error.context.clone().json().catch(() => null);
            if (typeof response?.error === "string") {
                throw new Error(response.error);
            }
        }
        throw error;
    }
    if (!data?.userId || !data?.memberId || data.workspaceId !== currentWorkspace.workspace_id) {
        throw new Error("Edge Function không trả về thông tin liên kết thành viên hợp lệ.");
    }

    return { requiresEmailConfirmation: false };
}

if (DOM.addForm) {

    DOM.addForm.addEventListener("submit", async event => {

        event.preventDefault();
        if (
            !currentUser?.id ||
            !currentWorkspace ||
            !currentUserCanManageWorkspace
        ) {
            setInvitationFeedback("Chỉ trưởng nhóm trong workspace mới có thể thêm thành viên.", "error");
            return;
        }

        const formData = new FormData(DOM.addForm);
        const memberName = String(formData.get("memberName") || "").trim();
        const email = String(formData.get("memberEmail") || "")
            .trim()
            .toLowerCase();
        const initialPassword = String(formData.get("initialPassword") || "");
        const accountRole = String(formData.get("accountRole") || "");
        if (
            !memberName ||
            memberName.length > 100 ||
            !email ||
            initialPassword.length < 6 ||
            initialPassword.length > 128 ||
            !["member", "leader"].includes(accountRole)
        ) {
            setInvitationFeedback("Vui lòng nhập họ tên, email hợp lệ, vai trò và mật khẩu từ 6 đến 128 ký tự.", "error");
            return;
        }
        if (email === String(currentUser.email || "").trim().toLowerCase()) {
            setInvitationFeedback("Bạn không thể gửi lời mời cho chính mình.", "error");
            return;
        }

        const submitButton = DOM.addForm.querySelector('button[type="submit"]');
        if (submitButton) submitButton.disabled = true;
        setInvitationFeedback("");
        try {
            const result = await createWorkspaceMemberAccount({
                memberName,
                email,
                initialPassword,
                accountRole
            });

            DOM.addForm.reset();
            await loadMembers();
            closeAddMemberModal();
            notifyFeedback(result.requiresEmailConfirmation
                ? "Đã tạo tài khoản và thêm vào workspace. Thành viên cần xác nhận email trước khi đăng nhập."
                : "Đã tạo tài khoản và thêm thành viên vào workspace.", "success");
        } catch (error) {
            console.error("Không thể tạo tài khoản thành viên:", error);
            setInvitationFeedback(
                error.message || "Không thể tạo tài khoản. Vui lòng thử lại.",
                "error"
            );
        } finally {
            if (submitButton) submitButton.disabled = false;
        }
    });

}


/* =====================================================
   15. UPDATE MEMBER INFORMATION
===================================================== */

if (DOM.updateForm) {

    DOM.updateForm.addEventListener("submit", async event => {

        event.preventDefault();

        if (!currentMemberId) return;
        if (!canUpdateMember(currentMemberId)) {
            notifyFeedback("Bạn chỉ có thể cập nhật thông tin của chính mình.", "error");
            closeUpdateMemberModal();
            return;
        }

        const formData = new FormData(DOM.updateForm);
        const memberName = String(formData.get("memberName") || "").trim();
        const selectedGroups = [...new Set(formData.getAll("groups").map(String))];
        const submitButton = DOM.updateForm.querySelector('button[type="submit"]');
        const member = members.find(item =>
            String(item.id) === String(currentMemberId)
        );

        if (!member) {
            notifyFeedback("Không tìm thấy thành viên cần cập nhật.", "error");
            return;
        }
        if (!memberName) {
            document.getElementById("updateNameError").style.display = "block";
            document.getElementById("updateMemberName").focus();
            return;
        }

        const previousButtonText = submitButton?.textContent;
        if (submitButton) {
            submitButton.disabled = true;
            submitButton.textContent = "Đang lưu…";
        }

        try {
            const { data: updatedMember, error: memberError } = await window.supabaseClient
                .from("members")
                .update({ member_label: memberName })
                .eq("member_id", currentMemberId)
                .select("member_id");
            if (memberError) throw memberError;
            if (!updatedMember?.length) {
                throw new Error("Không có dữ liệu được cập nhật. Kiểm tra quyền cập nhật thành viên (RLS).");
            }

            const existingRoles = member.member_roles || [];
            const selectableGroups = new Set(
                [...DOM.updateForm.querySelectorAll('input[name="groups"]')]
                    .map(input => normalizeMemberGroup(input.value))
            );
            const selectedGroupSet = new Set(selectedGroups.map(normalizeMemberGroup));
            const removeRole = async role => {
                const { data, error } = await window.supabaseClient
                    .from("member_roles")
                    .delete()
                    .eq("member_id", currentMemberId)
                    .eq("role", role)
                    .select("role");
                if (error) throw error;
                if (!data?.length) {
                    throw new Error(`Không thể xóa vai trò "${role}". Kiểm tra quyền member_roles (RLS).`);
                }
            };

            for (const group of selectableGroups) {
                const matchingRoles = existingRoles.filter(item =>
                    normalizeMemberGroup(item.role) === group
                );
                const canonicalRole = matchingRoles.find(item => item.role === group);

                if (selectedGroupSet.has(group)) {
                    if (!canonicalRole && matchingRoles.length) {
                        const [roleToRename, ...duplicateRoles] = matchingRoles;
                        const { data: renamedRole, error: renameError } = await window.supabaseClient
                            .from("member_roles")
                            .update({ role: group })
                            .eq("member_id", currentMemberId)
                            .eq("role", roleToRename.role)
                            .select("role");
                        if (renameError) throw renameError;
                        if (!renamedRole?.length) {
                            throw new Error(`Không thể đồng bộ vai trò "${roleToRename.role}" thành "${group}". Kiểm tra quyền member_roles (RLS).`);
                        }

                        for (const duplicate of duplicateRoles) {
                            await removeRole(duplicate.role);
                        }
                    } else if (!matchingRoles.length) {
                        const { error: insertRoleError } = await window.supabaseClient
                            .from("member_roles")
                            .insert({
                                member_id: currentMemberId,
                                role: group,
                                in_roster: false,
                                n_tasks_assigned: 0
                            });
                        if (insertRoleError) throw insertRoleError;
                    } else {
                        for (const duplicate of matchingRoles) {
                            if (duplicate === canonicalRole) continue;
                            await removeRole(duplicate.role);
                        }
                    }
                } else {
                    for (const role of matchingRoles) {
                        await removeRole(role.role);
                    }
                }
            }

            const memberId = currentMemberId;
            closeUpdateMemberModal();
            await loadMembers();
            await openMemberDetail(memberId);
            if (String(memberId) === String(currentAccountMemberId) && window.appUser) {
                const updatedMember = members.find(item => String(item.id) === String(memberId));
                if (updatedMember) {
                    window.appUser = { ...window.appUser, name: updatedMember.name };
                    window.renderAppUser?.(window.appUser);
                }
            }

        } catch (error) {
            console.error("Không thể cập nhật thành viên:", error);
            notifyFeedback(`Không thể cập nhật thông tin: ${error.message || "Lỗi Supabase không xác định."}`, "error");
        } finally {
            if (submitButton) {
                submitButton.disabled = false;
                submitButton.textContent = previousButtonText || "Lưu thành viên";
            }
        }

    });

}


/* =====================================================
   16. FORM HELPER
===================================================== */

function fillForm(form, data) {

    if (!form || !data) return;

    // Chuẩn hóa dữ liệu nhóm để hỗ trợ cả API trả về groups hoặc group.
    const groups = Array.isArray(data.groups)
        ? data.groups
        : (data.group ? String(data.group).split(",").map(item => item.trim()).filter(Boolean) : []);
    const formData = {
        ...data,
        memberName: data.memberName || data.name || data.member_label || "",
        groups: groups.map(normalizeMemberGroup)
    };

    Object.entries(formData).forEach(([key, value]) => {

        const field = form.elements.namedItem(key);

        if (!field) return;

        if (field instanceof RadioNodeList) {

            Array.from(field).forEach(input => {

                if (input.type === "checkbox") {
                    input.checked = Array.isArray(value)
                        ? value.includes(input.value)
                        : false;
                }

                if (input.type === "radio") {
                    input.checked = input.value === String(value);
                }

            });

        } else if (field.type === "checkbox") {

            field.checked = Boolean(value);

        } else if (field.type !== "file") {

            field.value = value ?? "";

        }

    });

    if (form.id === "updateMemberForm") {
        updateSelectedGroupsUI();
    }

}


/* =====================================================
   17. LOADING & ERROR STATES
===================================================== */

function showLoading() {

    if (!DOM.tableBody) return;

    DOM.tableBody.innerHTML = `
        <tr>
            <td colspan="6" style="text-align:center; padding:35px;">
                Đang tải danh sách thành viên...
            </td>
        </tr>
    `;

    if (DOM.emptyState) {
        DOM.emptyState.hidden = true;
    }

}


function showError(message) {

    if (!DOM.tableBody) return;

    DOM.tableBody.innerHTML = "";

    if (DOM.emptyState) {

        DOM.emptyState.hidden = false;

        const heading = DOM.emptyState.querySelector("h3");

        const description = DOM.emptyState.querySelector("p");

        if (heading) heading.textContent = "Không thể tải dữ liệu";

        if (description) description.textContent = message;

    }

    if (DOM.filteredCount) {
        DOM.filteredCount.textContent = "Lỗi tải dữ liệu";
    }

    if (DOM.footerInfo) {
        DOM.footerInfo.textContent = "Vui lòng thử tải lại trang";
    }

}


/* =====================================================
   18. UTILITY FUNCTIONS
===================================================== */

function getInitials(name = "") {

    return name
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .slice(-2)
        .map(word => word.charAt(0).toUpperCase())
        .join("");

}


function escapeHTML(value = "") {

    return String(value).replace(/[&<>"']/g, character => {

        const entities = {
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#039;"
        };

        return entities[character];

    });

}


function refreshIcons() {

    if (window.lucide) {
        window.lucide.createIcons();
    }

}


/* =====================================================
   19. EVENT MEMBERS (multi-event step 3)
   Thành viên theo sự kiện: thêm thủ công + import Excel.
   Email đã có trong workspace được reuse (không tạo account
   mới); email mới tạo account mật khẩu 123456 rồi thêm.
===================================================== */

const EVENT_FUNCTION_LABELS = {
    content: "Content",
    design: "Design",
    photo: "Photo",
    edit: "Edit"
};

const EVENT_ROLE_LABELS = {
    leader: "Trưởng nhóm",
    member: "Thành viên"
};

const EVENT_STATUS_LABELS = {
    draft: "Nháp",
    active: "Đang chạy",
    finished: "Đã xong"
};

const eventMembersState = {
    events: [],
    selectedEventId: null,
    rows: [],
    canManage: false,
    editingMemberId: null,
    busy: false
};

const EMDOM = {
    section: document.getElementById("eventMembersSection"),
    eventSelect: document.getElementById("eventMemberEventSelect"),
    count: document.getElementById("eventMemberCount"),
    hint: document.getElementById("eventMembersHint"),
    tableBody: document.getElementById("eventMemberTableBody"),
    emptyState: document.getElementById("eventMemberEmptyState"),
    addForm: document.getElementById("eventMemberAddForm"),
    emailInput: document.getElementById("eventMemberEmail"),
    nameInput: document.getElementById("eventMemberName"),
    functionSelect: document.getElementById("eventMemberFunction"),
    roleSelect: document.getElementById("eventMemberRole"),
    submitButton: document.getElementById("eventMemberSubmit"),
    cancelEditButton: document.getElementById("eventMemberCancelEdit"),
    feedback: document.getElementById("eventMemberFeedback"),
    importBox: document.getElementById("eventImportBox"),
    importFile: document.getElementById("eventMemberImportFile"),
    importResult: document.getElementById("eventImportResult"),
    templateButton: document.getElementById("eventImportTemplate")
};

function setEventMemberFeedback(message, type = "info") {
    if (!EMDOM.feedback) return;
    EMDOM.feedback.textContent = message || "";
    EMDOM.feedback.dataset.type = type;
}

function eventMemberRpcErrorMessage(error) {
    const text = String(error?.message || error || "");
    if (text.includes("not_event_leader")) {
        return "Bạn không phải trưởng nhóm của sự kiện này.";
    }
    if (text.includes("event_not_found")) {
        return "Không tìm thấy sự kiện trong workspace của bạn.";
    }
    if (text.includes("invalid_email")) return "Email không hợp lệ.";
    if (text.includes("invalid_function")) {
        return "Nhóm chức năng không hợp lệ. Chỉ nhận Content, Design, Photo, Edit.";
    }
    if (text.includes("invalid_role")) {
        return "Vai trò không hợp lệ. Chỉ nhận Trưởng nhóm hoặc Thành viên.";
    }
    return text || "Không thực hiện được thao tác.";
}

let membersEventScopeBar = null;
let membersEventScopeBound = false;

function initMembersEventScope() {
    if (!window.EventScope) return;
    window.EventScope.setEvents(eventMembersState.events);
    const container = document.getElementById("membersEventScope");
    if (container && !membersEventScopeBar) {
        membersEventScopeBar = window.EventScope.mount(container, {});
    } else if (membersEventScopeBar) {
        membersEventScopeBar.render({});
    }
    if (!membersEventScopeBound) {
        membersEventScopeBound = true;
        window.EventScope.onChange(({ selected }) => {
            // Chon dung 1 su kien o thanh chung thi panel roster theo su kien do;
            // chon nhieu/tat ca thi giu nguyen su kien dang quan ly.
            if (selected.length !== 1) return;
            const match = eventMembersState.events.find(e => String(e.event_id) === selected[0]);
            if (!match || match.event_id === eventMembersState.selectedEventId) return;
            eventMembersState.selectedEventId = match.event_id;
            if (EMDOM.eventSelect) EMDOM.eventSelect.value = match.event_id;
            loadEventMemberRows();
        });
    }
}

async function refreshEventMembersPanel() {
    if (!EMDOM.section || !window.supabaseClient) return;
    try {
        const { data: events, error } = await window.supabaseClient
            .from("events")
            .select("event_id, event_label, status, is_completed, color, first_on_air_date, last_on_air_date")
            .order("first_on_air_date", { ascending: false, nullsFirst: false });
        if (error) throw error;

        eventMembersState.events = events || [];
        initMembersEventScope();
        if (!eventMembersState.events.some(e => e.event_id === eventMembersState.selectedEventId)) {
            const scoped = window.EventScope?.getSelected() || [];
            eventMembersState.selectedEventId =
                (scoped.length === 1 && eventMembersState.events.some(e => String(e.event_id) === scoped[0])
                    ? eventMembersState.events.find(e => String(e.event_id) === scoped[0]).event_id
                    : eventMembersState.events[0]?.event_id) || null;
        }

        if (EMDOM.eventSelect) {
            EMDOM.eventSelect.innerHTML = eventMembersState.events.map(e => {
                const status = EVENT_STATUS_LABELS[e.status] || e.status || "";
                const selected = e.event_id === eventMembersState.selectedEventId ? " selected" : "";
                return `<option value="${escapeHTML(e.event_id)}"${selected}>${escapeHTML(e.event_label || e.event_id)}${status ? ` (${escapeHTML(status)})` : ""}</option>`;
            }).join("");
        }

        await loadEventMemberRows();
    } catch (error) {
        console.error("Không thể tải thành viên theo sự kiện:", error);
        setEventMemberFeedback("Không thể tải danh sách thành viên theo sự kiện.", "error");
    }
}

async function loadEventMemberRows() {
    const eventId = eventMembersState.selectedEventId;
    if (!eventId) {
        eventMembersState.rows = [];
        eventMembersState.canManage = false;
        renderEventMembers();
        return;
    }
    const { data, error } = await window.supabaseClient
        .from("event_members")
        .select("event_member_id, event_id, member_id, function_group, event_role, created_at, members(member_label, email)")
        .eq("event_id", eventId)
        .order("created_at", { ascending: true });
    if (error) throw error;

    eventMembersState.rows = data || [];
    eventMembersState.canManage = Boolean(currentAccountIsTeamLeader) ||
        eventMembersState.rows.some(row =>
            String(row.member_id) === String(currentAccountMemberId) &&
            row.event_role === "leader"
        );
    renderEventMembers();
}

function renderEventMembers() {
    if (!EMDOM.tableBody) return;
    const rows = eventMembersState.rows;
    const canManage = eventMembersState.canManage;

    if (EMDOM.count) {
        EMDOM.count.textContent = rows.length
            ? `${rows.length} thành viên trong sự kiện`
            : "Chưa có thành viên theo sự kiện";
    }
    if (EMDOM.hint) {
        EMDOM.hint.textContent = rows.length
            ? "Luật mới đang áp dụng cho sự kiện này: chỉ thành viên trong danh sách mới thấy sự kiện, lịch và việc của nó."
            : "Sự kiện chưa có danh sách thành viên theo sự kiện nên vẫn dùng cầu nối cũ: mọi thành viên workspace đều thấy được.";
    }
    if (EMDOM.emptyState) EMDOM.emptyState.hidden = rows.length > 0;
    if (EMDOM.addForm) EMDOM.addForm.hidden = !canManage;
    if (EMDOM.importBox) EMDOM.importBox.hidden = !canManage;

    EMDOM.tableBody.innerHTML = rows.map(row => {
        const name = row.members?.member_label || row.member_id;
        const email = row.members?.email || "";
        const actions = canManage
            ? `<div class="event-member-actions">
                   <button type="button" data-event-member-action="edit" data-member-id="${escapeHTML(row.member_id)}">Sửa</button>
                   <button type="button" data-event-member-action="remove" data-member-id="${escapeHTML(row.member_id)}">Xóa</button>
               </div>`
            : "";
        return `<tr>
            <td>${escapeHTML(name)}</td>
            <td>${escapeHTML(email)}</td>
            <td>${escapeHTML(EVENT_FUNCTION_LABELS[row.function_group] || row.function_group)}</td>
            <td>${escapeHTML(EVENT_ROLE_LABELS[row.event_role] || row.event_role)}</td>
            <td>${actions}</td>
        </tr>`;
    }).join("");
    refreshIcons();
}

// One add path shared by the manual form and Excel import.
// Resolves { outcome: "created" | "reused" | "updated" }.
async function addOneEventMember({ email, name, functionGroup, eventRole }) {
    const client = window.supabaseClient;
    const eventId = eventMembersState.selectedEventId;
    if (!eventId) throw new Error("Chưa chọn sự kiện.");

    const callRpc = () => client.rpc("aecpt_add_event_member", {
        p_event_id: eventId,
        p_email: email,
        p_function_group: functionGroup,
        p_event_role: eventRole
    });

    let { data, error } = await callRpc();
    if (error) throw new Error(eventMemberRpcErrorMessage(error));

    if (data?.status === "needs_account") {
        if (!name) {
            throw new Error("Email chưa có tài khoản và dòng này thiếu họ tên để tạo tài khoản mới.");
        }
        await createWorkspaceMemberAccount({
            memberName: name,
            email,
            initialPassword: "123456",
            accountRole: "member"
        });
        ({ data, error } = await callRpc());
        if (error) throw new Error(eventMemberRpcErrorMessage(error));
        if (data?.status === "reused") return { outcome: "created" };
    }

    if (data?.status === "reused") return { outcome: "reused" };
    if (data?.status === "updated") return { outcome: "updated" };
    if (data?.status === "removed_member") {
        throw new Error("Email thuộc thành viên đã rời workspace. Hãy khôi phục thành viên trước khi thêm vào sự kiện.");
    }
    if (data?.status === "blocked_last_leader") {
        throw new Error("Không thể hạ vai trò trưởng nhóm duy nhất của sự kiện. Hãy thêm một trưởng nhóm khác trước.");
    }
    throw new Error("Máy chủ trả về trạng thái không rõ: " + (data?.status || "rỗng"));
}

function resetEventMemberForm() {
    eventMembersState.editingMemberId = null;
    if (EMDOM.addForm) EMDOM.addForm.reset();
    if (EMDOM.emailInput) EMDOM.emailInput.readOnly = false;
    if (EMDOM.submitButton) EMDOM.submitButton.textContent = "Thêm vào sự kiện";
    if (EMDOM.cancelEditButton) EMDOM.cancelEditButton.hidden = true;
}

async function handleEventMemberSubmit(event) {
    event.preventDefault();
    if (eventMembersState.busy) return;
    const email = String(EMDOM.emailInput?.value || "").trim().toLowerCase();
    const name = String(EMDOM.nameInput?.value || "").trim();
    const functionGroup = EMDOM.functionSelect?.value || "";
    const eventRole = EMDOM.roleSelect?.value || "member";
    if (!window.EventImportUtils?.isValidEmail(email)) {
        setEventMemberFeedback("Vui lòng nhập email hợp lệ.", "error");
        return;
    }

    eventMembersState.busy = true;
    if (EMDOM.submitButton) EMDOM.submitButton.disabled = true;
    setEventMemberFeedback("");
    try {
        const { outcome } = await addOneEventMember({ email, name, functionGroup, eventRole });
        const messages = {
            created: `Đã tạo tài khoản (mật khẩu 123456) và thêm ${email} vào sự kiện.`,
            reused: `Đã thêm ${email} vào sự kiện bằng tài khoản sẵn có.`,
            updated: `Đã cập nhật chức năng/vai trò của ${email} trong sự kiện.`
        };
        setEventMemberFeedback(messages[outcome] || "Đã thêm thành viên vào sự kiện.", "success");
        resetEventMemberForm();
        await loadEventMemberRows();
        if (outcome === "created") await loadMembers();
    } catch (error) {
        console.error("Không thể thêm thành viên vào sự kiện:", error);
        setEventMemberFeedback(error.message || "Không thêm được thành viên.", "error");
    } finally {
        eventMembersState.busy = false;
        if (EMDOM.submitButton) EMDOM.submitButton.disabled = false;
    }
}

async function handleEventMemberAction(event) {
    const button = event.target.closest("[data-event-member-action]");
    if (!button || eventMembersState.busy) return;
    const memberId = button.dataset.memberId;
    const row = eventMembersState.rows.find(r => String(r.member_id) === String(memberId));
    if (!row) return;

    if (button.dataset.eventMemberAction === "edit") {
        eventMembersState.editingMemberId = memberId;
        if (EMDOM.emailInput) {
            EMDOM.emailInput.value = row.members?.email || "";
            EMDOM.emailInput.readOnly = true;
        }
        if (EMDOM.nameInput) EMDOM.nameInput.value = row.members?.member_label || "";
        if (EMDOM.functionSelect) EMDOM.functionSelect.value = row.function_group;
        if (EMDOM.roleSelect) EMDOM.roleSelect.value = row.event_role;
        if (EMDOM.submitButton) EMDOM.submitButton.textContent = "Lưu thay đổi";
        if (EMDOM.cancelEditButton) EMDOM.cancelEditButton.hidden = false;
        EMDOM.addForm?.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
    }

    if (button.dataset.eventMemberAction === "remove") {
        const name = row.members?.member_label || memberId;
        const eventLabel = eventMembersState.events
            .find(e => e.event_id === eventMembersState.selectedEventId)?.event_label || "";
        // Two-step confirm on the button itself instead of
        // window.confirm: clearer on mobile and testable.
        if (button.dataset.confirming !== "1") {
            button.dataset.confirming = "1";
            button.textContent = "Xác nhận xóa?";
            button.classList.add("is-confirming");
            setEventMemberFeedback(
                `Nhấn "Xác nhận xóa?" để xóa ${name} khỏi sự kiện "${eventLabel}". Tài khoản và lịch sử công việc vẫn được giữ lại.`,
                "info"
            );
            window.setTimeout(() => {
                if (button.isConnected && button.dataset.confirming === "1") {
                    button.dataset.confirming = "";
                    button.textContent = "Xóa";
                    button.classList.remove("is-confirming");
                }
            }, 6000);
            return;
        }
        button.dataset.confirming = "";
        eventMembersState.busy = true;
        try {
            const { data, error } = await window.supabaseClient.rpc("aecpt_remove_event_member", {
                p_event_id: eventMembersState.selectedEventId,
                p_member_id: memberId
            });
            if (error) throw new Error(eventMemberRpcErrorMessage(error));
            if (data?.status === "removed") {
                setEventMemberFeedback(`Đã xóa ${name} khỏi sự kiện.`, "success");
                if (String(eventMembersState.editingMemberId) === String(memberId)) {
                    resetEventMemberForm();
                }
                await loadEventMemberRows();
            } else if (data?.status === "blocked_last_leader") {
                setEventMemberFeedback("Không thể xóa trưởng nhóm duy nhất của sự kiện. Hãy thêm một trưởng nhóm khác trước.", "error");
                renderEventMembers();
            } else if (data?.status === "blocked_open_tasks") {
                setEventMemberFeedback(
                    `Chưa xóa được: thành viên còn ${data.open_tasks || 0} việc chưa xong và ${data.backup_tasks || 0} việc dự phòng trong sự kiện. Hãy chuyển việc cho người khác trước.`,
                    "error"
                );
                renderEventMembers();
            } else {
                setEventMemberFeedback("Thành viên không còn trong danh sách sự kiện.", "error");
                await loadEventMemberRows();
            }
        } catch (error) {
            console.error("Không thể xóa thành viên khỏi sự kiện:", error);
            setEventMemberFeedback(error.message || "Không xóa được thành viên.", "error");
            renderEventMembers();
        } finally {
            eventMembersState.busy = false;
        }
    }
}

let sheetJsPromise = null;
function loadSheetJs() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    if (!sheetJsPromise) {
        sheetJsPromise = new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = "../vendor/xlsx.full.min.js";
            script.onload = () => resolve(window.XLSX);
            script.onerror = () => reject(new Error("Không tải được thư viện đọc Excel."));
            document.head.appendChild(script);
        });
    }
    return sheetJsPromise;
}

async function parseImportFile(file) {
    const XLSX = await loadSheetJs();
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: "array" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    return XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
}

function renderImportResult(summary, validationErrors) {
    if (!EMDOM.importResult) return;
    const allErrors = [...(validationErrors || []), ...(summary?.errors || [])]
        .sort((a, b) => a.rowNumber - b.rowNumber);
    const errorItems = allErrors
        .map(e => `<li>Dòng ${e.rowNumber}: ${escapeHTML(e.reason)}</li>`)
        .join("");
    EMDOM.importResult.innerHTML = `
        <p><strong>Kết quả import:</strong>
        tạo mới ${summary?.created || 0} ·
        dùng lại tài khoản ${summary?.reused || 0} ·
        cập nhật ${summary?.updated || 0} ·
        lỗi ${allErrors.length}</p>
        ${errorItems ? `<ul>${errorItems}</ul>` : "<p>Không có dòng lỗi.</p>"}
    `;
    EMDOM.importResult.hidden = false;
}

async function handleEventImportFile(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || eventMembersState.busy) return;
    if (!eventMembersState.selectedEventId) {
        setEventMemberFeedback("Chưa chọn sự kiện để import.", "error");
        return;
    }

    eventMembersState.busy = true;
    setEventMemberFeedback(`Đang import ${file.name}...`);
    if (EMDOM.importResult) EMDOM.importResult.hidden = true;
    try {
        const rawRows = await parseImportFile(file);
        const { rows, errors } = window.EventImportUtils.validateImportRows(rawRows);
        const summary = await window.EventImportUtils.processImportRows(rows, addOneEventMember);
        renderImportResult(summary, errors);
        setEventMemberFeedback("Import xong. Xem kết quả từng dòng bên dưới.", "success");
        await loadEventMemberRows();
        if (summary.created > 0) await loadMembers();
    } catch (error) {
        console.error("Không thể import thành viên:", error);
        setEventMemberFeedback(error.message || "Không đọc được file import.", "error");
    } finally {
        eventMembersState.busy = false;
    }
}

function downloadImportTemplate() {
    const csv = "﻿Email,Tên,Nhóm chức năng,Vai trò\n" +
        "ten.thanhvien@example.com,Nguyễn Văn A,Content,Thành viên\n";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "mau-import-thanh-vien-su-kien.csv";
    link.click();
    URL.revokeObjectURL(url);
}

function initEventMembersPanel() {
    if (!EMDOM.section) return;
    EMDOM.eventSelect?.addEventListener("change", async () => {
        eventMembersState.selectedEventId = EMDOM.eventSelect.value || null;
        resetEventMemberForm();
        setEventMemberFeedback("");
        if (EMDOM.importResult) EMDOM.importResult.hidden = true;
        try {
            await loadEventMemberRows();
        } catch (error) {
            console.error("Không thể tải thành viên sự kiện:", error);
            setEventMemberFeedback("Không thể tải danh sách thành viên của sự kiện.", "error");
        }
    });
    EMDOM.addForm?.addEventListener("submit", handleEventMemberSubmit);
    EMDOM.cancelEditButton?.addEventListener("click", resetEventMemberForm);
    EMDOM.tableBody?.addEventListener("click", handleEventMemberAction);
    EMDOM.importFile?.addEventListener("change", handleEventImportFile);
    EMDOM.templateButton?.addEventListener("click", downloadImportTemplate);
}


/* =====================================================
   20. INITIALIZE
===================================================== */

document.addEventListener("DOMContentLoaded", () => {

    // Mặc định đóng toàn bộ modal
    document.querySelectorAll(".modal-overlay").forEach(modal => {
        modal.hidden = true;
    });

    // Đóng panel chi tiết
    if (DOM.detailPanel) {
        DOM.detailPanel.hidden = true;
    }

    // Khởi tạo icon
    refreshIcons();

    // Chọn và áp dụng bộ lọc mặc định ngay khi mở trang.
    setMemberFilter("all");

    // Panel thành viên theo sự kiện (đa sự kiện bước 3)
    initEventMembersPanel();

    // Tải dữ liệu thành viên từ API
    loadMembers();

});
