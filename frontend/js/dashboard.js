/* =========================================
   AECPT - DASHBOARD
   AI ASSISTANT (Gemini 3.8 Flash)
========================================= */


/* =========================================
   1. DOM ELEMENTS
========================================= */

const DOM = {
    sidebarContainer: document.getElementById("sidebar-container"),
    greetingName: document.getElementById("greetingName"),
    chatMessages: document.getElementById("chatMessages"),
    chatForm: document.getElementById("chatForm"),
    messageInput: document.getElementById("messageInput"),
    chatSyncStatus: document.getElementById("chatSyncStatus"),
    sendButton: document.getElementById("sendButton"),
    newChatButton: document.getElementById("newDashboardChatButton"),
    quickActions: document.getElementById("quickActions"),
    noEventCard: document.querySelector(".no-event-card"),
    createEventAction: document.querySelector(".event-card-action"),
    createEventModal: document.getElementById("createEventModal"),
    createEventForm: document.getElementById("createEventForm"),
    newEventName: document.getElementById("newEventName"),
    newEventStartDate: document.getElementById("newEventStartDate"),
    newEventStartDatePicker: document.getElementById("newEventStartDatePicker"),
    newEventEndDate: document.getElementById("newEventEndDate"),
    newEventEndDatePicker: document.getElementById("newEventEndDatePicker"),
    newEventOnAirDate: document.getElementById("newEventOnAirDate"),
    newEventOnAirDatePicker: document.getElementById("newEventOnAirDatePicker"),
    newEventDescription: document.getElementById("newEventDescription"),
    newEventPackage: document.getElementById("newEventPackage"),
    newEventColor: document.getElementById("newEventColor"),
    newEventAttachment: document.getElementById("newEventAttachment"),
    newEventAttachmentName: document.getElementById("newEventAttachmentName"),
    createEventFeedback: document.getElementById("createEventFeedback"),
    submitCreateEvent: document.getElementById("submitCreateEvent"),
    closeCreateEventModal: document.getElementById("closeCreateEventModal"),
    cancelCreateEvent: document.getElementById("cancelCreateEvent"),
    attachButton: document.getElementById("attachButton"),
    fileInput: document.getElementById("fileInput"),
    chatAttachments: document.getElementById("chatAttachments"),
    activeEventSelect: document.getElementById("activeEventSelect"),
    activeEventCard: document.getElementById("activeEventCard"),
    activeEventName: document.getElementById("activeEventName"),
    activeEventDates: document.getElementById("activeEventDates"),
    activeEventDesc: document.getElementById("activeEventDesc"),
    activeEventAttachments: document.getElementById("activeEventAttachments"),
    activeEventTasksCount: document.getElementById("activeEventTasksCount"),
    activeEventStatus: document.getElementById("activeEventStatus"),
    toggleActiveEventDetails: document.getElementById("toggleActiveEventDetails"),
    completeEventButton: document.getElementById("completeEventButton"),
    createAnotherEventButton: document.getElementById("createAnotherEventButton")
};
const INITIAL_DASHBOARD_CHAT_HTML = DOM.chatMessages?.innerHTML || "";

const EVENT_ATTACHMENT_BUCKET = "event-attachments";
const MAX_EVENT_ATTACHMENT_SIZE = 20 * 1024 * 1024;
const EVENT_ATTACHMENT_EXTENSIONS = new Set(["pdf", "doc", "docx", "txt", "md"]);

// Đính kèm tệp trong khung chat Dashboard: tối đa 5 tệp/tin nhắn, tổng nội
// dung văn bản trích xuất gửi kèm cho AI tối đa 8000 ký tự.
const MAX_CHAT_ATTACHMENTS = 5;
const MAX_CHAT_ATTACHMENT_TEXT = 8000;

function parseEventDate(value) {
    const input = String(value || "").trim();
    if (!input) return "";

    let year;
    let month;
    let day;
    let match = /^(\d{4})[./\s-](\d{1,2})[./\s-](\d{1,2})$/.exec(input);
    if (match) {
        [, year, month, day] = match;
    } else {
        match = /^(\d{1,2})[./\s-](\d{1,2})[./\s-](\d{2}|\d{4})$/.exec(input);
        if (!match) return null;
        [, day, month, year] = match;
        if (year.length === 2) {
            const shortYear = Number(year);
            year = String(shortYear < 50 ? 2000 + shortYear : 1900 + shortYear);
        }
    }

    year = Number(year);
    month = Number(month);
    day = Number(day);
    const date = new Date(year, month - 1, day);
    if (year < 1000 ||
        date.getFullYear() !== year ||
        date.getMonth() !== month - 1 ||
        date.getDate() !== day) {
        return null;
    }

    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function formatEventDateInput(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
    return match ? `${match[3]}/${match[2]}/${match[1]}` : "";
}

function autoFormatEventDateInput(input, event) {
    const rawValue = input.value;
    const wasAutoFormatted = input.dataset.autoDateMask === "true";
    const previousValue = input.dataset.autoDateMaskValue || "";

    if (/\s/.test(rawValue)) {
        const values = rawValue.trim().split(/[\s./-]+/).filter(Boolean).slice(0, 3);
        const parts = values.map((value, index) =>
            index < 2 ? value.slice(-2).padStart(2, "0") : value.slice(0, 4)
        );
        let formatted = parts.join("/");
        if (/\s$/.test(rawValue) && parts.length > 0 && parts.length < 3) {
            formatted += "/";
        }
        input.value = formatted;
        input.setSelectionRange(formatted.length, formatted.length);
        input.dataset.autoDateMask = formatted.includes("/") ? "true" : "false";
        input.dataset.autoDateMaskValue = formatted;
        return;
    }

    if (event.inputType === "deleteContentBackward" &&
        wasAutoFormatted &&
        previousValue.endsWith("/") &&
        rawValue === previousValue.slice(0, -1)) {
        input.dataset.autoDateMask = "false";
        input.dataset.autoDateMaskValue = rawValue;
        return;
    }

    if (!wasAutoFormatted && /[./-]/.test(rawValue)) {
        input.dataset.autoDateMask = "false";
        input.dataset.autoDateMaskValue = rawValue;
        return;
    }

    const cursor = input.selectionStart ?? rawValue.length;
    const digitsBeforeCursor = (rawValue.slice(0, cursor).match(/\d/g) || []).length;
    const digits = rawValue.replace(/\D/g, "").slice(0, 8);
    let formatted = digits.slice(0, 2);
    if (digits.length >= 2) {
        formatted += `/${digits.slice(2, 4)}`;
    }
    if (digits.length >= 4) {
        formatted += `/${digits.slice(4)}`;
    }

    if (formatted !== rawValue) {
        input.value = formatted;
        let nextCursor = digitsBeforeCursor;
        if (digitsBeforeCursor >= 2 && formatted.length > digitsBeforeCursor) {
            nextCursor += 1;
        }
        if (digitsBeforeCursor >= 4 && formatted.length > nextCursor) {
            nextCursor += 1;
        }
        input.setSelectionRange(nextCursor, nextCursor);
    }

    input.dataset.autoDateMask = formatted.includes("/") ? "true" : "false";
    input.dataset.autoDateMaskValue = formatted;
}


/* =========================================
   2. APPLICATION STATE
========================================= */

const state = {
    currentUser: null,
    workspaceId: null,
    conversationId: null,
    messages: [],
    isSending: false,
    pendingAttachments: [],
    activeEvent: null,
    pendingTimelinePlan: null
};

window.addEventListener("ai-conversations-deleted", event => {
    const deletedIds = event.detail?.ids;
    if (!Array.isArray(deletedIds) || !deletedIds.includes(state.conversationId)) return;

    state.conversationId = null;
    clearOpenDashboardConversation();
    state.messages = [];
    state.pendingTimelinePlan = null;
    clearPendingTimelinePlan();
    DOM.chatMessages.innerHTML = INITIAL_DASHBOARD_CHAT_HTML;
});

// Việc 6 — Giữ cuộc chat Dashboard đang mở khi chuyển tab: lưu id cuộc
// đang mở vào localStorage (kèm userId để không mở nhầm cuộc của tài
// khoản khác dùng chung trình duyệt); quay lại Dashboard thì mở lại
// đúng cuộc đó, kèm tin nhắn đang gõ dở của từng cuộc. KHÔNG giữ bảng
// timeline chưa lưu (bảng đó chỉ tồn tại trong bộ nhớ của trang).
const OPEN_DASHBOARD_CONVERSATION_KEY = "mediatask_open_dashboard_conversation";

function saveOpenDashboardConversation() {
    try {
        if (!state.currentUser?.id || !state.conversationId) return;
        localStorage.setItem(OPEN_DASHBOARD_CONVERSATION_KEY, JSON.stringify({
            userId: state.currentUser.id,
            conversationId: state.conversationId
        }));
    } catch (error) {
        console.error("Không thể lưu cuộc trò chuyện Dashboard đang mở:", error);
    }
}

function clearOpenDashboardConversation() {
    try {
        localStorage.removeItem(OPEN_DASHBOARD_CONVERSATION_KEY);
    } catch (error) {
        console.error("Không thể xóa cuộc trò chuyện Dashboard đang mở:", error);
    }
}

function getStoredOpenDashboardConversationId() {
    try {
        const raw = localStorage.getItem(OPEN_DASHBOARD_CONVERSATION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.userId !== state.currentUser?.id) return null;
        return typeof parsed.conversationId === "string" ? parsed.conversationId : null;
    } catch (error) {
        return null;
    }
}

// Tin nhắn đang gõ dở: lưu theo từng cuộc (cuộc chưa có id thì khóa "new"),
// gõ đến đâu lưu đến đó, gửi xong thì xóa.
const DASHBOARD_CHAT_DRAFTS_KEY = "mediatask_dashboard_chat_drafts";

function loadDashboardChatDrafts() {
    try {
        const parsed = JSON.parse(localStorage.getItem(DASHBOARD_CHAT_DRAFTS_KEY) || "null");
        if (parsed?.userId === state.currentUser?.id && parsed.drafts && typeof parsed.drafts === "object") {
            return parsed.drafts;
        }
    } catch (error) {
        console.error("Không thể đọc tin nhắn Dashboard đang gõ dở:", error);
    }
    return {};
}

function saveDashboardChatDraft() {
    try {
        if (!state.currentUser?.id) return;
        const drafts = loadDashboardChatDrafts();
        const key = state.conversationId || "new";
        const text = DOM.messageInput?.value || "";
        if (text.trim()) drafts[key] = text;
        else delete drafts[key];
        localStorage.setItem(DASHBOARD_CHAT_DRAFTS_KEY, JSON.stringify({
            userId: state.currentUser.id,
            drafts
        }));
    } catch (error) {
        console.error("Không thể lưu tin nhắn Dashboard đang gõ dở:", error);
    }
}

function restoreDashboardChatDraft() {
    try {
        if (!DOM.messageInput) return;
        const drafts = loadDashboardChatDrafts();
        DOM.messageInput.value = drafts[state.conversationId || "new"] || "";
        DOM.messageInput.style.height = "auto";
        DOM.messageInput.style.height = `${Math.min(DOM.messageInput.scrollHeight, 120)}px`;
    } catch (error) {
        console.error("Không thể khôi phục tin nhắn Dashboard đang gõ dở:", error);
    }
}

function clearDashboardChatDraft() {
    try {
        if (!state.currentUser?.id) return;
        const drafts = loadDashboardChatDrafts();
        delete drafts[state.conversationId || "new"];
        localStorage.setItem(DASHBOARD_CHAT_DRAFTS_KEY, JSON.stringify({
            userId: state.currentUser.id,
            drafts
        }));
    } catch (error) {
        console.error("Không thể xóa tin nhắn Dashboard đang gõ dở:", error);
    }
}

// Bảng timeline vừa lập nhưng chưa lưu: planData nay được lưu kèm tin
// nhắn trên Supabase (messageForSave) nên mở lại lịch sử vẫn thấy thẻ.
// localStorage vẫn giữ một bản dự phòng (kèm userId + conversationId) cho
// trường hợp lưu cuộc trò chuyện thất bại và cho các cuộc cũ chưa có
// planData. Lưu xong bảng (bấm "Xác nhận & Lưu") hoặc xóa lịch sử thì
// xóa dấu.
const PENDING_TIMELINE_PLAN_KEY = "mediatask_pending_timeline_plan";

function savePendingTimelinePlan() {
    try {
        if (!state.currentUser?.id || !state.conversationId || !state.pendingTimelinePlan) return;
        localStorage.setItem(PENDING_TIMELINE_PLAN_KEY, JSON.stringify({
            userId: state.currentUser.id,
            conversationId: state.conversationId,
            plan: state.pendingTimelinePlan
        }));
    } catch (error) {
        console.error("Không thể lưu bảng timeline đang chờ:", error);
    }
}

function clearPendingTimelinePlan() {
    try {
        localStorage.removeItem(PENDING_TIMELINE_PLAN_KEY);
    } catch (error) {
        console.error("Không thể xóa bảng timeline đang chờ:", error);
    }
}

function revivePendingTimelinePlan(value) {
    if (Array.isArray(value)) return value.map(revivePendingTimelinePlan);
    if (value && typeof value === "object") {
        const out = {};
        for (const [key, item] of Object.entries(value)) out[key] = revivePendingTimelinePlan(item);
        return out;
    }
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value)) {
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? value : date;
    }
    return value;
}

function getStoredPendingTimelinePlan() {
    try {
        const raw = localStorage.getItem(PENDING_TIMELINE_PLAN_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.userId !== state.currentUser?.id) return null;
        if (parsed.conversationId !== state.conversationId) return null;
        if (!parsed.plan || typeof parsed.plan !== "object" || !Array.isArray(parsed.plan.tasks)) return null;
        return revivePendingTimelinePlan(parsed.plan);
    } catch (error) {
        return null;
    }
}

// Tin nhắn lưu lên Supabase: giữ kèm planData để mở lại lịch sử vẫn thấy
// bảng timeline (trước đây chỉ lưu role/content/attachments nên bảng mất
// khi tải lại trang, chỉ còn bản nháp chờ lưu trong localStorage máy này).
function messageForSave(m) {
    return {
        role: m.role,
        content: m.content,
        ...(m.attachments?.length ? { attachments: m.attachments } : {}),
        ...(m.planData ? { planData: m.planData } : {})
    };
}

// Kế hoạch chờ lưu trong danh sách tin nhắn đã tải: bản nháp mới nhất chưa
// lưu (không tính thẻ xem timeline mode "view" và bản đã lưu).
function pickPendingPlan(messages) {
    const list = Array.isArray(messages) ? messages : [];
    for (let i = list.length - 1; i >= 0; i--) {
        const plan = list[i]?.planData;
        if (plan && !plan.saved && plan.mode !== "view") return plan;
    }
    return null;
}

// Trạng thái nút lưu của thẻ timeline: "view" (chỉ xem), "saved" (đã lưu
// xong), "saved-assignment-error" (đã lưu task nhưng phân công lỗi —
// không cho lưu lại vì sẽ trùng task), "pending" (chưa lưu).
function planCardSaveState(plan) {
    if (!plan || plan.mode === "view") return "view";
    if (plan.saved) return plan.saved.assignmentError ? "saved-assignment-error" : "saved";
    return "pending";
}

// Lưu lại cuộc đang mở (kèm planData + cờ đã lưu) mà không vẽ lại giao
// diện; dùng sau khi sửa ô nháp hoặc sau khi lưu kế hoạch xong.
async function persistCurrentConversation() {
    try {
        if (!state.currentUser?.id || !state.conversationId) return;
        const firstUserMsg = stripAttachmentBlocks(
            state.messages.find(m => m.role === "user")?.content || "Cuộc trò chuyện"
        ) || "Cuộc trò chuyện";
        const conversation = {
            id: state.conversationId,
            title: firstUserMsg.length > 28 ? firstUserMsg.slice(0, 28) + "…" : firstUserMsg,
            updatedAt: new Date().toISOString(),
            activeEventId: state.activeEvent?.event_id || null,
            messages: state.messages.map(messageForSave)
        };
        window.GeminiService?.saveConversation(conversation);
        await window.AIConversationStore.save(state.currentUser.id, conversation);
    } catch (error) {
        console.warn("[Chat] Không lưu lại được cuộc trò chuyện:", error);
    }
}

// Hook kiểm thử (không dùng ở runtime): cho test gọi trực tiếp các hàm
// giữ chat + đọc/ghi state.
window.DashboardChatPersist = {
    saveOpen: saveOpenDashboardConversation,
    clearOpen: clearOpenDashboardConversation,
    getStoredOpen: getStoredOpenDashboardConversationId,
    saveDraft: saveDashboardChatDraft,
    restoreDraft: restoreDashboardChatDraft,
    clearDraft: clearDashboardChatDraft,
    savePlan: savePendingTimelinePlan,
    clearPlan: clearPendingTimelinePlan,
    getStoredPlan: getStoredPendingTimelinePlan,
    messageForSave,
    pickPendingPlan,
    planCardSaveState,
    revivePlan: revivePendingTimelinePlan,
    _state: state,
    _DOM: DOM
};


/* =========================================
   3. LUCIDE ICONS
========================================= */

function initializeIcons() {
    if (typeof lucide === "undefined") {
        console.error("Lucide chưa được tải!");
        return;
    }
    lucide.createIcons();
}


/* =========================================
   4. LOAD USER INFORMATION
========================================= */

async function loadUserInfo() {
    try {
        const user = await window.loadAppUser();
        if (!user) return;
        state.currentUser = user;
        updateEventCreationAccess();
        const workspace = await window.ensurePersonalWorkspace(user);
        state.workspaceId = workspace.workspace_id;
        if (DOM.greetingName) DOM.greetingName.textContent = user.name;
    } catch (error) {
        console.error("Không thể tải thông tin người dùng:", error);
    }
}


/* =========================================
   5. LOAD CHAT HISTORY
========================================= */

async function loadDashboardChatHistory() {
    try {
        const conversations = await window.loadChatHistory(state.currentUser);
        window.GeminiService?.setSavedConversations(conversations);
    } catch (error) {
        console.error("Không thể tải lịch sử trò chuyện:", error);
    }
}

/* =========================================
   6. OPEN CONVERSATION
========================================= */

async function openConversation(id) {
    // Ưu tiên bản đã có tin nhắn trong bộ nhớ (vừa chat xong); nếu chưa có
    // thì tải riêng cuộc đó từ Supabase, không chờ tải cả danh sách.
    // (Trước đây bấm mở khi danh sách chưa tải xong thì im lặng không làm gì.)
    const cached = (window.GeminiService?.getSavedConversations() || [])
        .find(c => c.id === id);
    let conversation = cached && Array.isArray(cached.messages) && cached.messages.length
        ? cached
        : null;

    if (!conversation) {
        setChatStatus("Đang tải cuộc trò chuyện...", "loading");
        try {
            if (!state.currentUser?.id) {
                throw new Error("Không xác định được tài khoản đang đăng nhập.");
            }
            conversation = await window.AIConversationStore.get(state.currentUser.id, id);
        } catch (error) {
            console.error("Không thể mở cuộc trò chuyện:", error);
            setChatStatus(`Không mở được cuộc trò chuyện: ${error.message || "Lỗi Supabase."}`, "error");
            return;
        }
        if (!conversation) {
            setChatStatus("Không tìm thấy cuộc trò chuyện này trong lịch sử.", "error");
            return;
        }
        const list = window.GeminiService?.getSavedConversations() || [];
        const index = list.findIndex(item => item.id === id);
        if (index >= 0) list[index] = conversation;
        else list.unshift(conversation);
        window.GeminiService?.setSavedConversations(list);
    }

    state.conversationId = conversation.id;
    saveOpenDashboardConversation();
    state.messages = conversation.messages || [];
    // Bảng timeline đi kèm tin nhắn (planData) được lưu trên Supabase nên
    // mở lại lịch sử vẫn thấy thẻ; ngày giờ trong plan được hồi sinh từ
    // chuỗi ISO. Kế hoạch chờ lưu = bản nháp mới nhất chưa lưu.
    state.messages.forEach(m => {
        if (m.planData) m.planData = revivePendingTimelinePlan(m.planData);
    });
    state.pendingTimelinePlan = pickPendingPlan(state.messages);
    if (!state.pendingTimelinePlan) {
        // Cuộc cũ (trước khi planData được lưu kèm tin nhắn): gắn lại bảng
        // từ localStorage vào tin nhắn AI cuối cùng như trước (việc 6).
        const storedPlan = getStoredPendingTimelinePlan();
        if (storedPlan) {
            state.pendingTimelinePlan = storedPlan;
            const lastAssistant = [...state.messages].reverse().find(m => m.role === "assistant");
            if (lastAssistant && !lastAssistant.planData) lastAssistant.planData = storedPlan;
        }
    }
    // Vẽ tin nhắn NGAY, không chờ tải dữ liệu sự kiện (trước đây phải chờ
    // tải xong sự kiện + danh sách sự kiện mới vẽ nên bấm mở thấy chậm/trống).
    renderAllMessages();
    restoreDashboardChatDraft();
    setChatStatus(
        state.messages.length ? "" : "Cuộc trò chuyện này chưa có tin nhắn nào được lưu.",
        state.messages.length ? "" : "error"
    );

    // Tải sự kiện liên kết chạy nền để cập nhật banner và ô chọn sự kiện.
    loadLinkedEvent(conversation);
}

async function loadLinkedEvent(conversation) {
    const linkedEventId = conversation.activeEventId;
    if (!linkedEventId || !window.supabaseClient) return;
    try {
        const { data: linkedEvent, error } = await window.supabaseClient
            .from("events")
            .select("event_id, event_label, event_category, category_note, n_tasks, first_on_air_date, last_on_air_date, is_completed, status")
            .eq("event_id", linkedEventId)
            .maybeSingle();
        if (error) throw error;
        // Bỏ qua phản hồi chậm nếu người dùng đã mở cuộc khác trong lúc chờ.
        if (state.conversationId !== conversation.id) return;

        if (linkedEvent) {
            state.activeEvent = linkedEvent;
            // Ngày on-air: lấy từ danh sách sự kiện (có cột on_air_date nếu migration đã chạy).
            try {
                const cached = (await window.GeminiService?.getEventsList?.()) || [];
                const found = cached.find(item => item.event_id === linkedEvent.event_id);
                if (found?.on_air_date) state.activeEvent.on_air_date = found.on_air_date;
            } catch { /* bỏ qua, ngày on-air không bắt buộc */ }
            window.GeminiService?.setActiveEventId(linkedEvent.event_id);
            if (DOM.noEventCard) DOM.noEventCard.style.display = "none";
            if (DOM.activeEventSelect) {
                let option = [...DOM.activeEventSelect.options]
                    .find(item => item.value === linkedEvent.event_id);
                if (!option) {
                    option = document.createElement("option");
                    option.value = linkedEvent.event_id;
                    DOM.activeEventSelect.appendChild(option);
                }
                option.textContent = `${linkedEvent.event_label} - ${linkedEvent.category_note || linkedEvent.event_category || linkedEvent.event_id}`;
                DOM.activeEventSelect.value = linkedEvent.event_id;
            }
            updateEventCardUI(linkedEvent);
        }
    } catch (error) {
        console.error("Không thể tải sự kiện liên kết:", error);
    }
}

window.openChatConversation = openConversation;


/* =========================================
   7. RENDER CHAT MESSAGES
========================================= */

function escapeHTML(text) {
    return String(text).replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[char]);
}

function formatMessage(content) {
    if (!content) return "";
    let safe = escapeHTML(content);

    // Hỗ trợ định dạng Markdown cơ bản của Gemini
    safe = safe.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
    safe = safe.replace(/\*(.*?)\*/g, "<em>$1</em>");
    safe = safe.replace(/`([^`]+)`/g, "<code style='background:rgba(0,0,0,0.06); padding:2px 5px; border-radius:4px; font-family:monospace;'>$1</code>");

    // Bảng Markdown: các dòng liên tiếp bắt đầu bằng |, dòng thứ 2 là
    // dòng phân cách (|---|---|). AI hay dùng bảng để liệt kê task hiện
    // có khi hỏi giữ/chỉnh trước khi xuất timeline (Quy tắc 2) — trước
    // đây bảng hiện thô vì formatMessage không biết vẽ bảng.
    const lines = safe.split("\n");
    const out = [];
    const splitRow = line => line.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());
    const isSeparator = line => {
        const cells = splitRow(line);
        return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
    };
    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith("|") && i + 1 < lines.length && isSeparator(lines[i + 1])) {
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
        if (!trimmed) continue;
        if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
            out.push(`<li style="margin-left: 18px; margin-bottom: 4px;">${trimmed.substring(2)}</li>`);
        } else {
            out.push(`<p style="margin-bottom: 6px;">${lines[i]}</p>`);
        }
    }
    return out.join("");
}

// --- Sửa trực tiếp trên bảng timeline (bản nháp, bấm đúp vào ô) ---
// Chỉ task MỚI được sửa: chế độ xem không có nút lưu, còn ở chế độ thêm,
// task đã có sẽ không được lưu lại nên sửa cũng mất. Sửa tên / hạn nộp /
// người phụ trách trên bản nháp; bấm "Xác nhận & Lưu" mới lưu xuống DB.
// Hạn nộp là kết quả CPM tính ra nên sửa tay không tính lại đường găng;
// cột Trạng thái không có trong bản nháp (task chưa lưu) nên sửa trạng thái
// ở bảng Danh sách công việc.
function tlIsEditableTask(task, planMode) {
    if (!task || planMode === "view") return false;
    if (planMode === "add") return !task.is_existing;
    return true;
}
function tlVnDateTimeToISO(dateStr, timeStr) {
    const m = String(dateStr || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const t = String(timeStr || "22:00").match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    if (!m || !t) return null;
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +t[1] - 7, +t[2])).toISOString();
}
function tlIsoToDatetimeLocalValue(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const vn = new Date(d.getTime() + 7 * 3600 * 1000);
    const p = n => String(n).padStart(2, "0");
    return `${vn.getUTCFullYear()}-${p(vn.getUTCMonth() + 1)}-${p(vn.getUTCDate())}T${p(vn.getUTCHours())}:${p(vn.getUTCMinutes())}`;
}
let tlMembersCache = null;
async function tlLoadWorkspaceMembers() {
    if (tlMembersCache) return tlMembersCache;
    const client = window.supabaseClient;
    if (!client) return [];
    const { data, error } = await client.from("members").select("member_id, member_label");
    if (error) {
        console.error("[dashboard] Không tải được danh sách thành viên:", error);
        return [];
    }
    tlMembersCache = (data || [])
        .map(m => ({ id: String(m.member_id), label: m.member_label || m.member_id }))
        .sort((a, b) => a.label.localeCompare(b.label, "vi"));
    return tlMembersCache;
}
function tlFormatDraft(date) {
    if (!date) return "—";
    const d = new Date(date);
    if (Number.isNaN(d.getTime())) return "—";
    return new Intl.DateTimeFormat(window.AppI18n?.locale || "vi-VN", {
        day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit"
    }).format(d);
}
// Sửa một ô của bản nháp trong bảng timeline: đổi thẳng trên đối tượng
// plan (state.pendingTimelinePlan giữ cùng tham chiếu) nên bấm "Xác nhận
// & Lưu" sẽ lưu đúng giá trị đã sửa; không tính lại CPM.
function tlEditDraftCell(cell, task, field) {
    if (cell.querySelector("input, select")) return;
    const originalHTML = cell.innerHTML;
    const cancel = () => { cell.innerHTML = originalHTML; };
    if (field === "name") {
        const input = document.createElement("input");
        input.type = "text";
        input.className = "cell-editor-input";
        input.value = task.name || "";
        input.setAttribute("aria-label", "Tên công việc");
        cell.replaceChildren(input);
        input.focus();
        input.select();
        let settled = false;
        const commit = () => {
            if (settled) return;
            settled = true;
            const value = input.value.trim();
            if (!value) {
                if (window.AppFeedback?.toast) window.AppFeedback.toast("Tên công việc không được để trống.", "error");
                else alert("Tên công việc không được để trống.");
                cancel();
                return;
            }
            task.name = value;
            cell.innerHTML = originalHTML;
            const strong = cell.querySelector("strong");
            if (strong) strong.textContent = value;
            savePendingTimelinePlan();
            persistCurrentConversation();
        };
        input.addEventListener("keydown", event => {
            if (event.key === "Enter") commit();
            else if (event.key === "Escape") { settled = true; cancel(); }
        });
        input.addEventListener("blur", () => { if (!settled) commit(); });
        return;
    }
    if (field === "deadline") {
        const input = document.createElement("input");
        input.type = "datetime-local";
        input.className = "cell-editor-input";
        input.value = task.deadline ? tlIsoToDatetimeLocalValue(new Date(task.deadline).toISOString()) : "";
        input.setAttribute("aria-label", "Hạn nộp nháp");
        cell.replaceChildren(input);
        input.focus();
        let settled = false;
        const commit = () => {
            if (settled) return;
            settled = true;
            if (!input.value) { cancel(); return; }
            const next = new Date(input.value);
            if (Number.isNaN(next.getTime())) {
                if (window.AppFeedback?.toast) window.AppFeedback.toast("Ngày giờ chưa đúng.", "error");
                else alert("Ngày giờ chưa đúng.");
                cancel();
                return;
            }
            task.deadline = next;
            cell.textContent = tlFormatDraft(next);
            savePendingTimelinePlan();
            persistCurrentConversation();
        };
        input.addEventListener("keydown", event => {
            if (event.key === "Enter") commit();
            else if (event.key === "Escape") { settled = true; cancel(); }
        });
        input.addEventListener("blur", () => { if (!settled) commit(); });
        return;
    }
    if (field === "assignee") {
        tlLoadWorkspaceMembers().then(members => {
            if (!members.length) {
                if (window.AppFeedback?.toast) window.AppFeedback.toast("Không tải được danh sách thành viên.", "error");
                else alert("Không tải được danh sách thành viên.");
                return;
            }
            const select = document.createElement("select");
            select.className = "cell-editor-input";
            select.setAttribute("aria-label", "Người phụ trách");
            const empty = document.createElement("option");
            empty.value = "";
            empty.textContent = "Chưa phân công";
            select.append(empty);
            members.forEach(m => {
                const option = document.createElement("option");
                option.value = m.id;
                option.textContent = m.label;
                select.append(option);
            });
            select.value = task.assignee ? String(task.assignee) : "";
            cell.replaceChildren(select);
            select.focus();
            let settled = false;
            const commit = () => {
                if (settled) return;
                settled = true;
                const value = select.value || null;
                task.assignee = value;
                task.assignee_name = value
                    ? (members.find(m => m.id === value)?.label || value)
                    : null;
                task.backup = null;
                task.backup_name = null;
                cell.innerHTML = value ? escapeHTML(task.assignee_name) : "Chưa phân công";
                savePendingTimelinePlan();
                persistCurrentConversation();
            };
            select.addEventListener("change", commit);
            select.addEventListener("keydown", event => {
                if (event.key === "Enter") commit();
                else if (event.key === "Escape") { settled = true; cancel(); }
            });
            select.addEventListener("blur", () => { if (!settled) commit(); });
        });
    }
}


// --- Đề xuất sửa xung đột / cân tải lại (giai đoạn 4) ---
// Thuật toán chỉ đề xuất, Leader xác nhận từng đề xuất mới ghi:
// bản nháp thì sửa bản nháp (ghi DB khi bấm Xác nhận & Lưu), kế hoạch
// xem lại thì ghi thẳng qua PlannerProposals.applyToDb (chặn Member ở
// tầng ghi). Bỏ qua không ghi gì. Trạng thái từng đề xuất lưu trên plan
// để tải lại trang vẫn giữ nguyên.
function tlT(key, fallback, vars) {
    let text = window.AppI18n?.t ? window.AppI18n.t(key, fallback) : fallback;
    if (vars) {
        Object.entries(vars).forEach(([k, v]) => {
            text = text.replaceAll(`{${k}}`, String(v ?? ""));
        });
    }
    return text;
}
function tlProposalChangeText(p) {
    const c = p.change || {};
    if (p.kind === "REBALANCE" || p.kind === "SWAP_PERSON") {
        if (!c.from) return tlT("planner.proposals.assignTo", "Gán cho {to} (đang chưa có người)", { to: c.to_name || c.to });
        return tlT("planner.proposals.changeAssignee", "Đổi người phụ trách: {from} → {to}", {
            from: c.from_name || c.from, to: c.to_name || c.to
        });
    }
    if (p.kind === "ADD_HELPER" && c.helper) {
        return tlT("planner.proposals.addHelper", "Thêm {helper} làm người dự phòng/hỗ trợ cho {from}", {
            helper: c.helper_name || c.helper, from: c.from_name || c.from
        });
    }
    if (p.kind === "SHIFT_ON_AIR") {
        return tlT("planner.proposals.shiftOnAir", "Dời on-air: {from} → {to}", {
            from: tlFormatDraft(c.from_on_air), to: tlFormatDraft(c.to_on_air)
        });
    }
    return p.detail || "";
}
function tlRefreshPlanRow(card, plan, taskId) {
    const task = plan.tasks.find(t => String(t.id) === String(taskId));
    const row = card.querySelector(`tr[data-task-row-id="${CSS.escape(String(taskId))}"]`);
    if (!task || !row) return;
    const assigneeCell = row.querySelector("td.tl-cell-assignee");
    if (assigneeCell) {
        const primary = task.assignee_name ||
            tlT("planner.proposals.unassigned", "Chưa phân công");
        const backup = task.backup_name
            ? `<br><small class="tl-backup-note">(${escapeHTML(tlT("planner.proposals.backup", "Dự phòng"))}: ${escapeHTML(task.backup_name)})</small>`
            : "";
        assigneeCell.innerHTML = `${escapeHTML(primary)}${backup}`;
    }
    const onAirCell = row.querySelector("td.tl-cell-onair");
    if (onAirCell) onAirCell.textContent = tlFormatDraft(task.on_air);
    const deadlineCell = row.querySelector("td.tl-cell-deadline");
    if (deadlineCell) deadlineCell.textContent = tlFormatDraft(task.deadline);
}
function mountPlannerProposals(card, plan) {
    const slot = card.querySelector(".planner-proposals-slot");
    if (!slot || !window.PlannerProposals) return;
    if (!Array.isArray(plan.proposals)) {
        try {
            plan.proposals = window.PlannerProposals.buildProposals(
                plan, window.TimelineEngine,
                // Cân tải lại bật khi lập kế hoạch mới/thêm task; kế hoạch
                // xem lại chỉ hiện gợi ý sửa xung đột/trễ hạn.
                { rebalance: plan.mode !== "view" }
            );
        } catch (err) {
            console.warn("[Dashboard] Không dựng được đề xuất planner:", err);
            plan.proposals = [];
        }
    }
    const proposals = plan.proposals;
    if (!proposals.length) { slot.remove(); return; }
    const isView = plan.mode === "view";

    slot.innerHTML = `
        <div class="planner-proposals">
            <strong class="planner-proposals-title">${escapeHTML(tlT("planner.proposals.title", "Đề xuất sửa & cân tải"))} (${proposals.length})</strong>
            <p class="planner-proposals-intro">${escapeHTML(isView
                ? tlT("planner.proposals.introView", "Thuật toán chỉ đề xuất. Leader áp dụng từng đề xuất mới ghi vào dữ liệu; bỏ qua thì không ghi gì.")
                : tlT("planner.proposals.introDraft", "Thuật toán chỉ đề xuất. Áp dụng từng đề xuất để sửa bản nháp; chỉ khi bấm Xác nhận & Lưu mới ghi vào dữ liệu. Bỏ qua thì không ghi gì."))}</p>
            <p class="planner-proposals-member-note" hidden>${escapeHTML(tlT("planner.proposals.memberNote", "Bạn chỉ xem được các đề xuất này. Chỉ Leader mới áp dụng được."))}</p>
            <div class="planner-proposal-list"></div>
        </div>`;
    const list = slot.querySelector(".planner-proposal-list");
    const memberNote = slot.querySelector(".planner-proposals-member-note");

    // Quyền áp dụng: Leader tài khoản, hoặc Leader của đúng sự kiện.
    // Trong lúc chờ kiểm tra vai sự kiện, nút để vô hiệu; Member thì ẩn
    // hẳn nút và hiện ghi chú chỉ-xem (tầng ghi vẫn chặn lại lần nữa).
    let canApply = canCreateEvent();
    const applyButtons = [];
    const refreshPermissionUI = () => {
        applyButtons.forEach(btn => {
            const p = proposals.find(x => x.id === btn.dataset.proposalId);
            const done = p && (p.state === "applied" || p.state === "dismissed");
            btn.hidden = !canApply;
            btn.disabled = done || !canApply;
        });
        memberNote.hidden = canApply;
    };
    if (!canApply && plan.event?.event_id && state.currentUser?.memberId && window.supabaseClient) {
        window.PlannerProposals.resolveEventRole(
            window.supabaseClient, plan.event.event_id, state.currentUser.memberId
        ).then(eventRole => {
            canApply = window.PlannerProposals.canApplyProposals({
                accountRole: state.currentUser?.role, eventRole
            });
            refreshPermissionUI();
        }).catch(err => {
            console.warn("[Dashboard] Không kiểm tra được vai Leader của sự kiện:", err);
            refreshPermissionUI();
        });
    }

    proposals.forEach(p => {
        const item = document.createElement("div");
        item.className = "planner-proposal-card";
        item.dataset.proposalId = p.id;
        const kindLabel = tlT(`planner.proposals.kind.${p.kind}`, p.kind);
        const changeText = tlProposalChangeText(p);
        item.innerHTML = `
            <div class="planner-proposal-head">
                <span class="planner-proposal-kind">${escapeHTML(kindLabel)}</span>
                <strong>${escapeHTML(p.task_code || "")} · ${escapeHTML(p.task_name || "")}</strong>
                ${p.actionable ? "" : `<span class="planner-proposal-advisory">${escapeHTML(tlT("planner.proposals.advisory", "Cần xử lý tay"))}</span>`}
            </div>
            ${changeText ? `<p class="planner-proposal-change">${escapeHTML(changeText)}</p>` : ""}
            ${p.detail && p.detail !== changeText ? `<p class="planner-proposal-detail">${escapeHTML(p.detail)}</p>` : ""}
            <div class="planner-proposal-actions">
                ${p.actionable ? `<button type="button" class="btn-proposal-apply" data-proposal-id="${escapeHTML(p.id)}">${escapeHTML(tlT("planner.proposals.apply", "Áp dụng"))}</button>` : ""}
                <button type="button" class="btn-proposal-dismiss" data-proposal-id="${escapeHTML(p.id)}">${escapeHTML(tlT("planner.proposals.dismiss", "Bỏ qua"))}</button>
                <span class="planner-proposal-status" role="status"></span>
            </div>`;
        list.append(item);
        const status = item.querySelector(".planner-proposal-status");
        const applyBtn = item.querySelector(".btn-proposal-apply");
        const dismissBtn = item.querySelector(".btn-proposal-dismiss");
        if (applyBtn) applyButtons.push(applyBtn);

        const renderState = () => {
            item.classList.toggle("is-applied", p.state === "applied");
            item.classList.toggle("is-dismissed", p.state === "dismissed");
            if (applyBtn) applyBtn.disabled = !canApply ||
                p.state === "applied" || p.state === "dismissed";
            if (dismissBtn) dismissBtn.disabled =
                p.state === "applied" || p.state === "dismissed";
            status.textContent = p.state === "applied"
                ? tlT("planner.proposals.applied", "Đã áp dụng")
                : p.state === "dismissed"
                    ? tlT("planner.proposals.dismissed", "Đã bỏ qua")
                    : (p.error
                        ? tlT("planner.proposals.error", "Không áp dụng được: {message}", { message: p.error })
                        : "");
            status.classList.toggle("is-error", Boolean(p.error) && p.state !== "applied");
        };
        renderState();

        dismissBtn.addEventListener("click", () => {
            // Bỏ qua: chỉ đổi trạng thái hiển thị, không ghi dữ liệu.
            window.PlannerProposals.dismissProposal(p);
            p.state = "dismissed";
            p.error = null;
            renderState();
            if (!isView) { savePendingTimelinePlan(); persistCurrentConversation(); }
        });

        applyBtn?.addEventListener("click", async () => {
            if (!canApply) return;
            applyBtn.disabled = true;
            dismissBtn.disabled = true;
            status.textContent = tlT("planner.proposals.applying", "Đang áp dụng...");
            status.classList.remove("is-error");
            try {
                if (isView) {
                    await window.PlannerProposals.applyToDb(
                        window.supabaseClient, p, {
                            accountRole: state.currentUser?.role,
                            memberId: state.currentUser?.memberId,
                            eventId: plan.event?.event_id || null
                        });
                    // Đồng bộ bản hiển thị với thay đổi vừa ghi.
                    const task = plan.tasks.find(t => String(t.id) === String(p.task_id));
                    const c = p.change || {};
                    if (task) {
                        if (p.kind === "SWAP_PERSON") {
                            task.assignee = c.to; task.assignee_name = c.to_name;
                            task.backup = c.from; task.backup_name = c.from_name;
                        } else if (p.kind === "REBALANCE") {
                            task.assignee = c.to; task.assignee_name = c.to_name;
                            if (String(task.backup || "") === c.to) {
                                task.backup = null; task.backup_name = null;
                            }
                        } else if (p.kind === "ADD_HELPER") {
                            task.backup = c.helper; task.backup_name = c.helper_name;
                        } else if (p.kind === "SHIFT_ON_AIR") {
                            task.on_air = new Date(c.to_on_air);
                            if (c.to_deadline) task.deadline = new Date(c.to_deadline);
                        }
                    }
                } else {
                    window.PlannerProposals.applyToDraft(plan, p);
                }
                p.state = "applied";
                p.error = null;
                tlRefreshPlanRow(card, plan, p.task_id);
                if (!isView) { savePendingTimelinePlan(); persistCurrentConversation(); }
            } catch (err) {
                // Lỗi ghi hiện rõ ngay trên thẻ đề xuất, không nuốt lỗi và
                // không đánh dấu đã áp dụng; Leader sửa rồi bấm lại được.
                console.error("[Dashboard] Không áp dụng được đề xuất:", err);
                p.error = err.message || String(err);
                if (!isView) { savePendingTimelinePlan(); persistCurrentConversation(); }
            }
            renderState();
        });
    });
    refreshPermissionUI();
}

function renderTimelinePlanCard(plan) {
    const { event, tasks, cpm } = plan;
    const codeOf = id => (plan.codeById && plan.codeById[id]) || id;
    const isAddPlan = plan.mode === "add";
    const isViewPlan = plan.mode === "view";
    const saveState = planCardSaveState(plan);
    const isSavedPlan = saveState === "saved" || saveState === "saved-assignment-error";
    const card = document.createElement("div");
    card.className = "timeline-preview-card";

    let rowsHtml = tasks.map((t, idx) => {
        const isCrit = cpm.criticalPath.includes(t.id);
        const locale = window.AppI18n?.locale || "vi-VN";
        const onAirStr = t.on_air ? new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(t.on_air)) : "—";
        const draftStr = t.deadline ? new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(t.deadline)) : "—";
        const fbStr = t.feedback_due ? new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(t.feedback_due)) : "—";
        const badge = isCrit ? `<span class="critical-badge">Đường găng</span>` : `<span class="normal-badge">Dư ${cpm.schedule[t.id]?.slack || 0}h</span>`;
        const primary = t.assignee_name || "Chưa phân công";
        const backup = t.backup_name ? `<br><small style="color:#64748b;">(Dự phòng: ${t.backup_name})</small>` : "";

        const isNew = isAddPlan && !t.is_existing;
        const depCodes = (t.depends_on || []).map(codeOf);
        const newBadge = isNew ? ` <span style="background:#dcfce7;color:#166534;font-size:10.5px;font-weight:700;padding:1px 6px;border-radius:4px;">MỚI</span>` : "";
        const depNote = isNew && depCodes.length ? `<br><small style="color:#64748b;">Làm sau ${depCodes.join(", ")}</small>` : "";
        const editable = !isSavedPlan && tlIsEditableTask(t, plan.mode);
        const editAttrs = field => editable
            ? ` data-field="${field}" data-task-id="${escapeHTML(t.id)}" title="Bấm đúp để sửa"`
            : "";
        const editClass = editable ? " tl-editable" : "";

        return `<tr data-task-row-id="${escapeHTML(t.id)}"${isNew ? ' style="background:rgba(34,197,94,0.10);"' : ""}>
            <td><strong>${t.code || t.id}</strong></td>
            <td class="tl-cell-name${editClass}"${editAttrs("name")}><strong>${escapeHTML(t.name)}</strong>${newBadge}${depNote}</td>
            <td>${t.duration}h</td>
            <td class="tl-cell-assignee${editClass}"${editAttrs("assignee")}>${primary}${backup}</td>
            <td class="tl-cell-onair">${onAirStr}</td>
            <td class="tl-cell-deadline${editable && !t.is_live ? editClass : ""}"${editable && !t.is_live ? editAttrs("deadline") : ""}>${draftStr}</td>
            <td>${fbStr}</td>
            <td>${badge}</td>
        </tr>`;
    }).join("");

    // Cảnh báo gói tối thiểu ngay trên bản nháp (giai đoạn 3 phân tích AI):
    // trước đây chỉ cảnh báo sau khi lưu. Số task tính cả task đã có;
    // lọc NLP loại task có thể làm bản nháp tụt dưới mức tối thiểu.
    const packageMinimums = { standard: 8, advanced: 10, vip: 13 };
    const packageLabels = { standard: "Tiêu chuẩn", advanced: "Nâng cao", vip: "VIP" };
    const planPackage = plan.event?.package;
    const packageMinimum = packageMinimums[planPackage];
    const packageNotice = (!isSavedPlan && !isViewPlan && packageMinimum &&
        tasks.length < packageMinimum)
        ? `<div style="background:#fff7ed;border:1px solid #fdba74;border-radius:8px;padding:8px 10px;margin-bottom:10px;font-size:12.5px;color:#9a3412;">⚠️ Gói ${packageLabels[planPackage]} yêu cầu tối thiểu ${packageMinimum} task, bản nháp hiện có ${tasks.length} task${plan.filteredOut?.length ? ` (đã lọc bỏ ${plan.filteredOut.length} task không thuộc Multimedia)` : ""}. Bạn vẫn lưu được, nhưng nên bổ sung task trước khi lưu.</div>`
        : "";

    const filterNotice = (plan.filteredOut && plan.filteredOut.length)
        ? `<div style="background:#fef9c3;border:1px solid #facc15;border-radius:8px;padding:8px 10px;margin-bottom:10px;font-size:12.5px;color:#713f12;">⚠️ Đã lọc bỏ ${plan.filteredOut.length} công việc không thuộc ban Multimedia (điểm &lt; 0.1): ${plan.filteredOut.map(f => `<strong>${escapeHTML(f.name)}</strong> (${Number(f.score).toFixed(2)})`).join(", ")}.</div>`
        : "";

    card.innerHTML = `
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; flex-wrap: wrap; gap: 8px;">
            <strong style="color: var(--primary-dark); font-size: 14px;">${plan.deletedSummary ? "🗑️ TIMELINE SAU KHI XÓA TASK:" : (isAddPlan ? "➕ TIMELINE SAU KHI THÊM TASK:" : (isViewPlan ? "📋 TIMELINE HIỆN TẠI:" : "📊 KẾ HOẠCH & TIMELINE:"))} ${escapeHTML(event.event_label || "Sự kiện mới")}</strong>
            <span style="font-size: 11.5px; color: #475569; background: #e0e7ff; padding: 2px 8px; border-radius: 4px; font-weight: 600;">
                Tổng thời lượng tối thiểu: ${cpm.totalHours} giờ
            </span>
        </div>
        ${filterNotice}
        ${packageNotice}
        <p style="font-size: 12px; color: #475569; margin: 0 0 8px;">
            📌 Đường găng (Critical Path): <strong style="color: #b91c1c;">${cpm.criticalPath.map(codeOf).join(" → ") || "Không có"}</strong>
        </p>
        ${(isViewPlan || isSavedPlan) ? "" : `<p style="font-size: 11.5px; color: #64748b; margin: 0 0 8px;">Bấm đúp vào Tên, Hạn nộp nháp hoặc Phân công của task mới để sửa bản nháp trước khi lưu.</p>`}
        <div style="overflow-x: auto;">
            <table class="timeline-table">
                <thead>
                    <tr>
                        <th>Mã</th>
                        <th>Công việc</th>
                        <th>Thời lượng</th>
                        <th>Phân công</th>
                        <th>Ngày On-air</th>
                        <th>Hạn nộp nháp</th>
                        <th>Hạn Feedback</th>
                        <th>Trạng thái CPM</th>
                    </tr>
                </thead>
                <tbody>
                    ${rowsHtml}
                </tbody>
            </table>
        </div>
        <div class="planner-proposals-slot"></div>
        <div style="margin-top: 12px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
            <button type="button" class="btn-confirm-save">
                <i data-lucide="database" style="width: 14px; height: 14px;"></i>
                ${isAddPlan ? "Xác nhận & Lưu task mới" : "Xác nhận & Lưu vào Supabase"}
            </button>
            <span class="save-status-msg" style="font-size: 12px; color: #64748b;"></span>
        </div>
    `;

    const saveBtn = card.querySelector(".btn-confirm-save");
    const statusMsg = card.querySelector(".save-status-msg");

    // Ghi nhận kết quả lưu kế hoạch vào Langfuse (đo chất lượng timeline);
    // lỗi ở bước này không được ảnh hưởng luồng lưu chính.
    const reportPlanSaved = async (result, assignedCount, unassignedCount) => {
        try {
            const { data: sessionData } = await window.supabaseClient.auth.getSession();
            const token = sessionData?.session?.access_token;
            if (!token) return;
            await fetch("/api/trace-event", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json; charset=utf-8",
                    "Authorization": `Bearer ${token}`
                },
                body: JSON.stringify({
                    event: "plan_saved",
                    conversationId: state.conversationId || "",
                    eventId: result.event_id || "",
                    tasksSaved: result.task_count || 0,
                    assigned: assignedCount || 0,
                    unassigned: unassignedCount || 0,
                    assignmentError: Boolean(result.assignmentError)
                })
            });
        } catch (err) {
            console.warn("[Trace] Không ghi nhận được kết quả lưu:", err);
        }
    };
    card.querySelector("table.timeline-table")?.addEventListener("dblclick", event => {
        const cell = event.target.closest("td.tl-editable");
        if (!cell) return;
        const task = plan.tasks.find(x => String(x.id) === String(cell.dataset.taskId));
        if (!task) return;
        tlEditDraftCell(cell, task, cell.dataset.field);
    });
    if (isViewPlan) {
        saveBtn.closest("div").remove();
        mountPlannerProposals(card, plan);
        return card;
    }
    if (isSavedPlan) {
        // Bản đã lưu (kể cả khi mở lại lịch sử): hiện trạng thái cuối,
        // không cho lưu lại vì lưu lại sẽ chèn trùng task.
        saveBtn.disabled = true;
        if (saveState === "saved-assignment-error") {
            saveBtn.style.background = "#f59e0b";
            saveBtn.innerHTML = `<i data-lucide="alert-triangle" style="width: 14px; height: 14px;"></i> Đã lưu task, phân công lỗi`;
            statusMsg.style.color = "#dc2626";
            statusMsg.textContent = `Đã lưu ${plan.saved.task_count} công việc vào sự kiện ${plan.saved.event_id}, nhưng lưu phân công thất bại: ${plan.saved.assignmentError}. Bạn phân công tay trong Danh sách công việc nhé.`;
        } else {
            saveBtn.style.background = "#10b981";
            saveBtn.innerHTML = `<i data-lucide="check" style="width: 14px; height: 14px;"></i> Đã lưu thành công!`;
            statusMsg.textContent = `Đã lưu vào sự kiện ${plan.saved.event_id} với ${plan.saved.task_count} công việc${plan.saved.unassigned_count ? ` (${plan.saved.unassigned_count} chưa có người phụ trách)` : ""}.`;
        }
        initializeIcons();
        card.querySelector(".planner-proposals-slot")?.remove();
        return card;
    }

    mountPlannerProposals(card, plan);
    saveBtn.addEventListener("click", async () => {
        saveBtn.disabled = true;
        saveBtn.innerHTML = `<i data-lucide="loader" style="width: 14px; height: 14px;"></i> Đang lưu vào Supabase...`;
        initializeIcons();

        try {
            const result = await window.TimelineEngine.savePlanToSupabase(plan);
            const assignedCount = result.assigned_count ?? result.task_count;
            const unassignedCount = result.unassigned_count ?? 0;
            const packageWarnings = await checkPackageMinimums(result.event_id);
            const packageWarningText = packageWarnings.length
                ? ` ⚠️ ${packageWarnings.join(" ")} Bản đã lưu vẫn giữ nguyên, bạn bổ sung thêm khi cần.`
                : "";
            reportPlanSaved(result, assignedCount, unassignedCount);
            if (result.assignmentError) {
                // Task đã lưu, phân công chưa lưu: báo rõ, KHÔNG hiện "thành công".
                // Không cho bấm lưu lại ở đây vì lưu lại sẽ chèn trùng task.
                plan.saved = {
                    event_id: result.event_id,
                    task_count: result.task_count,
                    assignmentError: String(result.assignmentError),
                    saved_at: new Date().toISOString()
                };
                saveBtn.style.background = "#f59e0b";
                saveBtn.innerHTML = `<i data-lucide="alert-triangle" style="width: 14px; height: 14px;"></i> Đã lưu task, phân công lỗi`;
                statusMsg.style.color = "#dc2626";
                statusMsg.textContent = `Đã lưu ${result.task_count} công việc vào sự kiện ${result.event_id}, nhưng lưu phân công thất bại: ${result.assignmentError}. Bạn phân công tay trong Danh sách công việc nhé.${packageWarningText}`;
                initializeIcons();

                state.pendingTimelinePlan = null;
                clearPendingTimelinePlan();

                // Làm mới bộ chọn sự kiện trên Dashboard
                if (typeof initializeEventSelector === "function") {
                    window.GeminiService.eventsCache = null;
                    await initializeEventSelector();
                }
                await persistCurrentConversation();
                return;
            }
            plan.saved = {
                event_id: result.event_id,
                event_label: result.event_label || plan.event?.event_label || "",
                task_count: result.task_count,
                assigned_count: assignedCount,
                unassigned_count: unassignedCount,
                saved_at: new Date().toISOString()
            };
            saveBtn.style.background = "#10b981";
            saveBtn.innerHTML = `<i data-lucide="check" style="width: 14px; height: 14px;"></i> Đã lưu thành công!`;
            statusMsg.textContent = `Đã lưu vào sự kiện ${result.event_id} với ${result.task_count} công việc${unassignedCount ? ` (${unassignedCount} chưa có người phụ trách)` : ""}.${packageWarningText}`;
            initializeIcons();

            state.pendingTimelinePlan = null;
            clearPendingTimelinePlan();

            // Làm mới bộ chọn sự kiện trên Dashboard
            if (typeof initializeEventSelector === "function") {
                window.GeminiService.eventsCache = null;
                await initializeEventSelector();
            }

            // Gửi thông báo xác nhận vào khung chat
            const confirmMsg = {
                role: "assistant",
                content: `🎉 **${plan.mode === "add" ? "Đã thêm công việc vào sự kiện" : "Đã lưu thành công sự kiện"}:** **${result.event_label}** (Mã: \`${result.event_id}\`) vào cơ sở dữ liệu Supabase!\n\n` +
                         `✅ **Số công việc đã lưu:** ${result.task_count} công việc\n` +
                         `👥 **Đã phân công:** ${assignedCount}/${result.task_count} công việc` +
                         (unassignedCount ? `\n⚠️ **Chưa có người phụ trách:** ${unassignedCount} công việc — bạn phân công tay trong [Danh sách công việc](task-list.html) nhé.` : "") +
                         (packageWarnings.length ? `\n⚠️ **Chưa đủ số lượng tối thiểu của gói:** ${packageWarnings.join(" ")} Bản đã lưu vẫn giữ nguyên.` : "") + `\n` +
                         `📌 **Truy xuất dữ liệu:** Các công việc này hiện đã hiển thị đồng bộ trên [Danh sách công việc](task-list.html) và [Lịch & Deadline](task-calendar.html).\n` +
                         `🎯 Dashboard hiện đã tự động chuyển theo dõi sang sự kiện này.`
            };
            state.messages.push(confirmMsg);
            renderMessage(confirmMsg);
            await persistCurrentConversation();

        } catch (err) {
            console.error("Lỗi lưu Supabase:", err);
            saveBtn.disabled = false;
            saveBtn.innerHTML = `<i data-lucide="refresh-cw" style="width: 14px; height: 14px;"></i> Thử lưu lại`;
            statusMsg.style.color = "#dc2626";
            statusMsg.textContent = `Lỗi: ${err.message}`;
            initializeIcons();
        }
    });

    return card;
}

/* =========================================
   TIMELINE_DATA: NHẬN DIỆN KHỐI JSON CỦA AI
   AI đôi khi không dùng đúng fence ```timeline_data (dùng ```json, ``` trần,
   JSON trần, hoặc trả lời bị cắt giữa chừng làm mất ``` đóng) — regex cũ chỉ
   nhận đúng 1 dạng nên không tạo bảng mà hiện nguyên JSON ra chat. Các hàm
   dưới đây nhận diện mọi dạng đó và đảm bảo JSON không bao giờ hiện nguyên
   văn cho người dùng.
========================================= */

function isTimelineDataObject(value) {
    return value && typeof value === "object" && !Array.isArray(value) &&
        (typeof value.mode === "string" || Array.isArray(value.tasks));
}

function tryParseTimelineJson(text) {
    const trimmed = String(text || "").trim();
    if (!trimmed.startsWith("{")) return null;
    try {
        const parsed = JSON.parse(trimmed);
        return isTimelineDataObject(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

// Nội dung có giống JSON timeline không (dùng khi JSON.parse lỗi, vd bị cắt).
function looksLikeTimelineJson(text) {
    const trimmed = String(text || "").trim();
    return trimmed.startsWith("{") &&
        (trimmed.includes('"mode"') || trimmed.includes('"tasks"'));
}

// Tìm khối JSON cân bằng bắt đầu từ vị trí "{" (tôn trọng chuỗi "..." và \").
// Trả về { end, raw } hoặc null nếu không đóng ngoặc.
function findBalancedJson(text, start) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
        } else if (ch === '"') {
            inString = true;
        } else if (ch === "{") {
            depth++;
        } else if (ch === "}") {
            depth--;
            if (depth === 0) return { end: i + 1, raw: text.slice(start, i + 1) };
        }
    }
    return null;
}

// Tìm khối dữ liệu timeline trong câu trả lời của AI, chấp nhận nhiều dạng.
// Trả về { parsed } khi đọc được, { parsed: null, truncated: true } khi tìm
// thấy khối JSON timeline nhưng không đọc được (vd bị cắt giữa chừng),
// hoặc null khi không có khối nào.
function extractTimelineData(reply) {
    const text = String(reply || "");
    if (!text.includes("{")) return null;

    // 1. Khối code fence: ```timeline_data | ```json | ``` (trần), kể cả chưa đóng.
    const fencePattern = /```\s*(?:timeline_data|json)?\s*([\s\S]*?)(?:```|$)/g;
    let match;
    while ((match = fencePattern.exec(text)) !== null) {
        const inner = (match[1] || "").trim();
        if (!inner) continue;
        const parsed = tryParseTimelineJson(inner);
        if (parsed) return { parsed };
        if (looksLikeTimelineJson(inner)) return { parsed: null, truncated: true };
    }

    // 2. JSON trần: khối {...} cân bằng trong văn bản.
    let from = 0;
    while (true) {
        const start = text.indexOf("{", from);
        if (start < 0) break;
        const found = findBalancedJson(text, start);
        if (found) {
            const parsed = tryParseTimelineJson(found.raw);
            if (parsed) return { parsed };
            from = found.end;
        } else {
            // Mở ngoặc nhưng không đóng: có thể là JSON bị cắt giữa chừng.
            if (looksLikeTimelineJson(text.slice(start))) return { parsed: null, truncated: true };
            break;
        }
    }
    return null;
}

// Bỏ mọi khối JSON timeline khỏi văn bản hiển thị (mọi dạng fence, JSON trần,
// và cả JSON bị cắt) để người dùng không bao giờ thấy JSON nguyên văn.
function stripTimelineDataBlocks(text) {
    let out = String(text || "");
    if (!out.includes("{")) return out;

    // 1. Khối fence chứa JSON timeline (kể cả chưa đóng).
    out = out.replace(/```\s*(?:timeline_data|json)?\s*\{[\s\S]*?(?:```|$)/g, (block) => {
        const inner = block.replace(/^```\s*(?:timeline_data|json)?\s*/, "").replace(/```\s*$/, "");
        return (tryParseTimelineJson(inner) || looksLikeTimelineJson(inner)) ? "" : block;
    });

    // 2. JSON timeline trần (khối {...} cân bằng) hoặc JSON bị cắt ở cuối.
    let cleaned = "";
    let from = 0;
    while (true) {
        const start = out.indexOf("{", from);
        if (start < 0) { cleaned += out.slice(from); break; }
        const found = findBalancedJson(out, start);
        if (found) {
            if (tryParseTimelineJson(found.raw)) {
                cleaned += out.slice(from, start);
                from = found.end;
            } else {
                cleaned += out.slice(from, found.end);
                from = found.end;
            }
        } else {
            // Không đóng ngoặc: bỏ phần còn lại nếu giống JSON timeline bị cắt.
            if (looksLikeTimelineJson(out.slice(start))) {
                cleaned += out.slice(from, start);
            } else {
                cleaned += out.slice(from);
            }
            break;
        }
    }
    return cleaned.trim();
}

function renderMessage(message) {
    const row = document.createElement("div");
    row.className = `message-row ${message.role}`;

    if (message.role === "assistant") {
        const avatar = document.createElement("div");
        avatar.className = "message-avatar";

        const icon = document.createElement("i");
        icon.setAttribute("data-lucide", "sparkles");

        const bubble = document.createElement("div");
        bubble.className = "message-bubble";

        // Tách bỏ khối timeline_data khỏi văn bản hiển thị nếu có
        // (mọi dạng fence/JSON trần/JSON bị cắt — xem stripTimelineDataBlocks).
        let cleanContent = stripTimelineDataBlocks(message.content || "");
        bubble.innerHTML = formatMessage(cleanContent);

        // Nếu tin nhắn có chứa dữ liệu kế hoạch timeline, đính kèm thẻ Timeline Preview
        if (message.planData) {
            bubble.appendChild(renderTimelinePlanCard(message.planData));
        }

        avatar.appendChild(icon);
        row.append(avatar, bubble);
    } else {
        const bubble = document.createElement("div");
        bubble.className = "message-bubble";
        if (message.attachments?.length) {
            const list = document.createElement("div");
            list.className = "message-attachments";
            message.attachments.forEach(att => list.appendChild(renderAttachmentChip(att)));
            bubble.appendChild(list);
        }
        const visibleText = stripAttachmentBlocks(message.content);
        if (visibleText) {
            const textEl = document.createElement("div");
            textEl.innerHTML = formatMessage(visibleText);
            bubble.appendChild(textEl);
        }

        const avatar = document.createElement("div");
        avatar.className = "message-avatar user-avatar-small";

        const userName = state.currentUser?.name || "";
        const words = userName.trim().split(/\s+/);
        avatar.textContent = userName
            ? words.map(word => word[0]).slice(-2).join("").toUpperCase()
            : "ME";

        row.append(bubble, avatar);
    }

    DOM.chatMessages.appendChild(row);
    initializeIcons();

    DOM.chatMessages.scrollTop = DOM.chatMessages.scrollHeight;
}

function renderAllMessages() {
    DOM.chatMessages.innerHTML = "";
    state.messages.forEach(message => {
        renderMessage(message);
    });
}


/* =========================================
   7b. ĐÍNH KÈM TỆP TRONG KHUNG CHAT
   - Tài liệu (.pdf/.docx/.xlsx/.txt...): FileParser trích xuất văn bản,
     nội dung được gộp vào tin nhắn gửi cho AI và lưu trong lịch sử.
   - Hình ảnh (.jpg/.png/.webp): gửi kèm cho Gemini dưới dạng ảnh
     (Groq chỉ đọc văn bản nên khi có ảnh sẽ dùng Gemini).
   - Bong bóng chat chỉ hiện chip tên tệp, không hiện khối văn bản trích xuất.
========================================= */

function attachmentTextBlock(att) {
    if (att.kind === "document" && att.extractedText) {
        return `\n\n=== TÀI LIỆU ĐÍNH KÈM: ${att.name} ===\n${att.extractedText}\n=== HẾT TÀI LIỆU: ${att.name} ===`;
    }
    if (att.kind === "image") {
        return `\n[Hình ảnh đính kèm: ${att.name}]`;
    }
    return "";
}

function stripAttachmentBlocks(content) {
    return String(content || "")
        .replace(/\n*=== TÀI LIỆU ĐÍNH KÈM:[\s\S]*?=== HẾT TÀI LIỆU:[^\n]*===/g, "")
        .replace(/\n\[Hình ảnh đính kèm: [^\]]+\]/g, "")
        .trim();
}

function attachmentMeta(att) {
    return {
        name: att.name,
        kind: att.kind,
        size: att.size || 0,
        thumbnailUrl: att.thumbnailUrl || null
    };
}

function setChatStatus(text, stateName) {
    if (!DOM.chatSyncStatus) return;
    DOM.chatSyncStatus.textContent = text || "";
    DOM.chatSyncStatus.dataset.state = stateName || "";
    DOM.chatSyncStatus.hidden = !text;
}

function renderAttachmentChip(att) {
    const chip = document.createElement("div");
    chip.className = "attachment-chip";
    if (att.kind === "image" && att.thumbnailUrl) {
        const img = document.createElement("img");
        img.src = att.thumbnailUrl;
        img.alt = att.name;
        chip.appendChild(img);
    } else {
        const icon = document.createElement("i");
        icon.setAttribute("data-lucide", att.kind === "image" ? "image" : "file-text");
        chip.appendChild(icon);
    }
    const name = document.createElement("span");
    name.className = "attachment-chip-name";
    name.textContent = att.name;
    chip.appendChild(name);
    if (att.size) {
        const size = document.createElement("span");
        size.className = "attachment-chip-size";
        size.textContent = window.FileParser?.formatBytes
            ? window.FileParser.formatBytes(att.size)
            : "";
        chip.appendChild(size);
    }
    return chip;
}

function renderPendingAttachments() {
    const tray = DOM.chatAttachments;
    if (!tray) return;
    tray.innerHTML = "";
    if (!state.pendingAttachments.length) {
        tray.hidden = true;
        return;
    }
    tray.hidden = false;
    state.pendingAttachments.forEach((att, index) => {
        const chip = renderAttachmentChip(att);
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "attachment-chip-remove";
        removeBtn.setAttribute("aria-label", `Gỡ tệp ${att.name}`);
        removeBtn.textContent = "×";
        removeBtn.addEventListener("click", () => {
            state.pendingAttachments.splice(index, 1);
            renderPendingAttachments();
        });
        chip.appendChild(removeBtn);
        tray.appendChild(chip);
    });
    // Chính sách A (13/12/2026): cảnh báo không chặn thao tác khi đính kèm.
    const privacyNote = document.createElement("p");
    privacyNote.className = "attachment-privacy-note";
    privacyNote.setAttribute("data-i18n", "planner.attachmentPrivacyNote");
    privacyNote.textContent = tlT("planner.attachmentPrivacyNote",
        "Lưu ý: ảnh/tài liệu đính kèm có thể được gửi qua Gemini gói miễn phí (Google có thể dùng nội dung để cải thiện sản phẩm, người kiểm duyệt có thể đọc). Text đi Groq trước, chỉ khi dự phòng mới qua Gemini. Tránh đính kèm nội dung nhạy cảm.");
    tray.appendChild(privacyNote);
    initializeIcons();
}


/* =========================================
   8. SEND MESSAGE (Gemini 3.8 Flash & Timeline Planning)
========================================= */

async function sendMessage(message) {
    const typedText = message.trim();
    if ((!typedText && !state.pendingAttachments.length) || state.isSending) return;

    // Kiểm tra nếu người dùng chat "Đồng ý lưu" / "Lưu vào Supabase" khi đang có kế hoạch chờ lưu
    // (kiểm tra trước khi lấy tệp đính kèm để không làm mất tệp khi chỉ xác nhận lưu).
    const lowerSave = typedText.toLowerCase();
    if (state.pendingTimelinePlan && (lowerSave.includes("đồng ý lưu") || lowerSave.includes("lưu vào supabase") || lowerSave.includes("xác nhận lưu"))) {
        const saveBtn = document.querySelector(".btn-confirm-save:not([disabled])");
        if (saveBtn) {
            saveBtn.click();
            return;
        }
    }

    // Lấy tệp đang chờ gửi: tài liệu trích xuất văn bản, hình ảnh gửi kèm cho AI.
    const attachments = state.pendingAttachments.splice(0);
    renderPendingAttachments();
    let attachmentText = "";
    const images = [];
    for (const att of attachments) {
        if (att.kind === "image" && att.imageDataUrl) {
            const comma = att.imageDataUrl.indexOf(",");
            images.push({
                mimeType: att.mimeType || "image/jpeg",
                data: comma >= 0 ? att.imageDataUrl.slice(comma + 1) : att.imageDataUrl
            });
        }
        attachmentText += attachmentTextBlock(att);
    }
    if (attachmentText.length > MAX_CHAT_ATTACHMENT_TEXT) {
        attachmentText = attachmentText.slice(0, MAX_CHAT_ATTACHMENT_TEXT) +
            "\n[... Nội dung tệp đính kèm đã được cắt ngắn để vừa giới hạn AI ...]";
    }
    const content = (typedText + attachmentText).trim() || typedText;


    state.isSending = true;
    DOM.sendButton.disabled = true;

    // Hiển thị tin nhắn người dùng
    const userMessage = {
        role: "user",
        content: content,
        ...(attachments.length ? { attachments: attachments.map(attachmentMeta) } : {})
    };

    state.messages.push(userMessage);
    renderMessage(userMessage);

    // Hiệu ứng AI đang suy nghĩ
    showTyping();

    try {
        if (!state.conversationId) {
            state.conversationId = "conv_" + Date.now();
            saveOpenDashboardConversation();
        }

        if (!window.GeminiService) {
            throw new Error("Dịch vụ Gemini AI chưa sẵn sàng. Vui lòng kiểm tra file js/gemini.js");
        }

        // Gọi Gemini Flash với sự kiện đang được chọn
        const targetEventId = state.activeEvent?.event_id || null;
        const result = await window.GeminiService.sendMessage(
            content, state.messages, targetEventId,
            { ...(images.length ? { images } : {}), conversationId: state.conversationId || "" }
        );

        // Xóa hiệu ứng đang nhập
        document.getElementById("typingIndicator")?.remove();

        if (result.event) {
            state.activeEvent = result.event;
            updateEventCardUI(result.event);
        }

        // Kiểm tra xem phản hồi có chứa khối dữ liệu timeline_data không
        // (chấp nhận nhiều dạng fence/JSON trần/JSON bị cắt — xem extractTimelineData).
        let detectedPlan = null;
        const extracted = extractTimelineData(result.reply);
        if (extracted && extracted.parsed && window.TimelineEngine) {
            try {
                const parsed = extracted.parsed;
                if (state.activeEvent?.event_id) {
                    parsed.event_id = state.activeEvent.event_id;
                    if (!parsed.event_label) parsed.event_label = state.activeEvent.event_label;
                    // Khoảng ngày người dùng đặt cho sự kiện = khung bắt buộc của mọi on-air/deadline
                    if (state.activeEvent.first_on_air_date && state.activeEvent.last_on_air_date) {
                        parsed.window_start = state.activeEvent.first_on_air_date;
                        parsed.window_end = state.activeEvent.last_on_air_date;
                    }
                    // Ngày on-air chính (người dùng nhập khi tạo sự kiện, không bắt buộc):
                    // engine neo task live (chụp hình...) theo ngày này; không có thì lấy event_start.
                    if (state.activeEvent?.on_air_date) parsed.event_on_air_date = state.activeEvent.on_air_date;
                }
                if (parsed.mode === "delete") {
                    // Xóa task: xóa mềm (is_cancelled) trong DB rồi tính lại bảng timeline còn lại.
                    try {
                        const del = await window.TimelineEngine.deleteTasksFromSupabase(parsed);
                        const viewParsed = { ...parsed, mode: "view", tasks: [] };
                        const viewPlan = await window.TimelineEngine.planTimeline(viewParsed, []);
                        if (viewPlan.ok) {
                            viewPlan.deletedSummary = del;
                            detectedPlan = viewPlan;
                            state.pendingTimelinePlan = viewPlan;
                            savePendingTimelinePlan();
                        } else {
                            result.reply += `\n\n✅ Đã xóa ${del.deletedCodes.join(", ")}${del.dependentsDeletedCodes.length ? ` (kèm các task phụ thuộc: ${del.dependentsDeletedCodes.join(", ")})` : ""}. Sự kiện hiện không còn công việc nào.`;
                        }
                    } catch (err) {
                        console.warn("[TimelineEngine] Lỗi xóa task:", err);
                        result.reply += `\n\n⚠️ Không xóa được task: ${err.message}`;
                    }
                } else if ((parsed.tasks && parsed.tasks.length >= 1) || parsed.mode === "view") {
                    parsed.tasks = parsed.tasks || [];
                    const planResult = await window.TimelineEngine.planTimeline(parsed, parsed.tasks);
                    if (planResult.ok) {
                        detectedPlan = planResult;
                        state.pendingTimelinePlan = planResult;
                        savePendingTimelinePlan();
                        if (planResult.filteredOut && planResult.filteredOut.length) {
                            const names = planResult.filteredOut.map(f => `"${f.name}" (${Number(f.score).toFixed(2)})`).join(", ");
                            result.reply += `\n\n⚠️ Đã lọc bỏ ${planResult.filteredOut.length} công việc không thuộc ban Multimedia (điểm < 0.1): ${names}.`;
                        }
                        if (planResult.membersLoadFailed) {
                            result.reply += `\n\n⚠️ Không tải được danh sách thành viên nên chưa gán người phụ trách cho task nào. Bạn kiểm tra lại rồi nhắn "lập lại timeline" để gán lại nhé.`;
                        }
                    } else {
                        console.warn("[TimelineEngine] Thuật toán báo lỗi:", planResult.error);
                        result.reply += `\n\n⚠️ Không dựng được bảng timeline: ${planResult.error}`;
                    }
                }
            } catch (err) {
                console.warn("[TimelineEngine] Lỗi phân tích timeline_data:", err);
            }
        } else if (extracted && extracted.truncated) {
            // AI trả về JSON timeline nhưng bị cắt giữa chừng (hết maxTokens)
            // nên không đọc được: không hiện JSON ra chat, chỉ báo nhắn lại.
            result.reply += `\n\n⚠️ Câu trả lời vừa rồi bị cắt giữa chừng nên mình chưa tạo được bảng timeline. Bạn nhắn "lập lại timeline" giúp mình nhé.`;
        }

        // Nhận phản hồi AI
        const aiMessage = {
            role: "assistant",
            content: result.reply,
            planData: detectedPlan
        };

        state.messages.push(aiMessage);
        renderMessage(aiMessage);

        // Lưu cuộc trò chuyện vào bộ nhớ và đồng bộ theo tài khoản.
        const firstUserMsg = stripAttachmentBlocks(
            state.messages.find(m => m.role === "user")?.content || "Cuộc trò chuyện"
        ) || "Cuộc trò chuyện";
        const title = firstUserMsg.length > 28 ? firstUserMsg.slice(0, 28) + "…" : firstUserMsg;
        const conversation = {
            id: state.conversationId,
            title: title,
            updatedAt: new Date().toISOString(),
            activeEventId: state.activeEvent?.event_id || null,
            messages: state.messages.map(messageForSave)
        };
        window.GeminiService.saveConversation(conversation);

        try {
            if (!state.currentUser?.id) {
                throw new Error("Không xác định được tài khoản đang đăng nhập.");
            }
            await window.AIConversationStore.save(state.currentUser.id, conversation);
            await loadDashboardChatHistory();
            if (DOM.chatSyncStatus.dataset.state === "error") {
                throw new Error(DOM.chatSyncStatus.textContent);
            }
            DOM.chatSyncStatus.textContent = "Lịch sử đã được đồng bộ với tài khoản.";
            DOM.chatSyncStatus.dataset.state = "success";
            DOM.chatSyncStatus.hidden = false;
        } catch (saveError) {
            console.error("Không thể đồng bộ lịch sử trò chuyện:", saveError);
            DOM.chatSyncStatus.textContent = `Không thể đồng bộ lịch sử: ${saveError.message || "Lỗi Supabase."}`;
            DOM.chatSyncStatus.dataset.state = "error";
            DOM.chatSyncStatus.hidden = false;
            window.renderChatHistory?.(window.GeminiService.getSavedConversations());
        }

    } catch (error) {
        document.getElementById("typingIndicator")?.remove();
        console.error("Gemini Flash error:", error);

        const errorMessage = {
            role: "assistant",
            content: `⚠️ ${error.message || "Không thể kết nối đến Gemini Flash. Vui lòng kiểm tra lại API Key hoặc mạng."}`
        };

        state.messages.push(errorMessage);
        renderMessage(errorMessage);
    } finally {
        state.isSending = false;
        DOM.sendButton.disabled = false;
        DOM.messageInput.focus();
    }
}


/* =========================================
   9. TYPING INDICATOR
========================================= */

function showTyping() {
    const row = document.createElement("div");
    row.className = "message-row assistant";
    row.id = "typingIndicator";

    row.innerHTML = `
        <div class="message-avatar">
            <i data-lucide="sparkles"></i>
        </div>
        <div class="message-bubble">
            <div class="typing-indicator">
                <span></span>
                <span></span>
                <span></span>
            </div>
        </div>
    `;

    DOM.chatMessages.appendChild(row);
    initializeIcons();
}


/* =========================================
   10. CHAT EVENTS
========================================= */

function initializeChatEvents() {
    DOM.chatForm.addEventListener("submit", event => {
        event.preventDefault();
        sendMessage(DOM.messageInput.value);
        DOM.messageInput.value = "";
        DOM.messageInput.style.height = "";
        clearDashboardChatDraft();
    });

    DOM.messageInput.addEventListener("keydown", event => {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            DOM.chatForm.requestSubmit();
        }
    });
    DOM.messageInput.addEventListener("input", () => {
        DOM.messageInput.style.height = "auto";
        DOM.messageInput.style.height = `${Math.min(DOM.messageInput.scrollHeight, 120)}px`;
        saveDashboardChatDraft();
    });

    DOM.newChatButton?.addEventListener("click", () => {
        if (state.isSending) return;
        state.conversationId = null;
        clearOpenDashboardConversation();
        state.messages = [];
        state.pendingTimelinePlan = null;
        clearPendingTimelinePlan();
        DOM.chatMessages.innerHTML = INITIAL_DASHBOARD_CHAT_HTML;
        DOM.messageInput.value = "";
        DOM.messageInput.style.height = "";
        clearDashboardChatDraft();
        setChatSyncStatus("");
    });
}


/* =========================================
   11. QUICK ACTIONS
========================================= */

function initializeQuickActions() {
    DOM.quickActions?.addEventListener("click", event => {
        const card = event.target.closest(".quick-card");
        if (!card) return;

        if (card.classList.contains("no-event-card")) {
            if (!canCreateEvent()) return;
            openCreateEventModal();
            return;
        }

        const prompt = card.dataset.prompt;
        if (prompt) {
            sendMessage(prompt);
        }
    });
}

function canCreateEvent() {
    const userRole = String(state.currentUser?.role || "").toLowerCase();
    return userRole === "leader" || userRole.includes("trưởng nhóm");
}

function updateEventCreationAccess() {
    const allowed = canCreateEvent();
    if (DOM.noEventCard) {
        DOM.noEventCard.disabled = !allowed;
        DOM.noEventCard.setAttribute("aria-disabled", String(!allowed));
    }
    if (DOM.createEventAction) {
        DOM.createEventAction.hidden = !allowed;
    }
    if (DOM.createAnotherEventButton) {
        DOM.createAnotherEventButton.hidden = !allowed;
    }
}

// Kiểm tra số lượng tối thiểu của gói sau khi lưu timeline (đa sự kiện bước 4):
// thiếu thì cảnh báo nhưng vẫn giữ nguyên bản đã lưu.
async function checkPackageMinimums(eventId) {
    const warnings = [];
    try {
        const client = window.supabaseClient;
        if (!client || !eventId) return warnings;
        const { data: eventRow } = await client
            .from("events").select("package").eq("event_id", eventId).maybeSingle();
        const pkg = eventRow?.package;
        if (!pkg) return warnings;
        const { data: mins } = await client
            .from("package_minimums").select("*").eq("package", pkg).maybeSingle();
        if (!mins) return warnings;
        const pkgLabel = { standard: "Tiêu chuẩn", advanced: "Nâng cao", vip: "VIP" }[pkg] || pkg;
        const fnLabel = { content: "Nội dung", design: "Thiết kế", photo: "Chụp hình", edit: "Dựng phim" };

        if (mins.min_tasks != null) {
            const { count } = await client.from("tasks")
                .select("task_id", { count: "exact", head: true })
                .eq("event_id", eventId).neq("is_cancelled", true);
            if ((count || 0) < mins.min_tasks) {
                warnings.push(`Gói ${pkgLabel} yêu cầu tối thiểu ${mins.min_tasks} task, sự kiện hiện có ${count || 0} task.`);
            }
        }
        if (mins.min_members_per_function) {
            const { data: rows } = await client.from("event_members")
                .select("function_group").eq("event_id", eventId);
            const byFn = {};
            (rows || []).forEach(r => { byFn[r.function_group] = (byFn[r.function_group] || 0) + 1; });
            Object.entries(mins.min_members_per_function).forEach(([fn, min]) => {
                if ((byFn[fn] || 0) < min) {
                    warnings.push(`Nhóm ${fnLabel[fn] || fn} cần tối thiểu ${min} thành viên, hiện có ${byFn[fn] || 0}.`);
                }
            });
        }
        if (mins.min_tasks_per_function) {
            const { data: taskRows } = await client.from("tasks")
                .select("task_id").eq("event_id", eventId).neq("is_cancelled", true);
            const ids = (taskRows || []).map(t => t.task_id);
            if (ids.length) {
                const { data: assigns } = await client.from("task_assignments")
                    .select("task_id, role").in("task_id", ids);
                const byFn = {};
                const seen = new Set();
                (assigns || []).forEach(a => {
                    const fn = String(a.role || "").toLowerCase();
                    const key = `${a.task_id}|${fn}`;
                    if (!seen.has(key)) { seen.add(key); byFn[fn] = (byFn[fn] || 0) + 1; }
                });
                Object.entries(mins.min_tasks_per_function).forEach(([fn, min]) => {
                    if ((byFn[fn] || 0) < min) {
                        warnings.push(`Nhóm ${fnLabel[fn] || fn} cần tối thiểu ${min} task, hiện có ${byFn[fn] || 0}.`);
                    }
                });
            }
        }
    } catch (err) {
        console.warn("[Dashboard] Không kiểm tra được số lượng tối thiểu của gói:", err);
    }
    return warnings;
}

function openCreateEventModal() {
    if (!canCreateEvent() || !DOM.createEventModal) return;
    DOM.createEventFeedback.textContent = "";
    DOM.createEventFeedback.classList.remove("is-error");
    DOM.createEventModal.hidden = false;
    // Gợi ý màu chưa dùng bởi sự kiện khác (đa sự kiện bước 4).
    if (DOM.newEventColor && window.EventColors && window.supabaseClient) {
        window.supabaseClient.from("events").select("color").then(({ data }) => {
            if (DOM.newEventColor) {
                DOM.newEventColor.value = window.EventColors.suggest((data || []).map(e => e.color));
            }
        }).catch(() => { /* giữ màu mặc định */ });
    }
    DOM.newEventName?.focus();
}

function resetCreateEventForm() {
    DOM.createEventForm?.reset();
    [DOM.newEventStartDate, DOM.newEventEndDate, DOM.newEventOnAirDate].forEach(input => {
        if (!input) return;
        delete input.dataset.autoDateMask;
        delete input.dataset.autoDateMaskValue;
    });
    if (DOM.newEventAttachmentName) {
        DOM.newEventAttachmentName.textContent = "Chưa chọn tệp";
    }
}

function closeCreateEventModal() {
    if (!DOM.createEventModal || DOM.submitCreateEvent?.disabled) return;
    DOM.createEventModal.hidden = true;
    resetCreateEventForm();
    DOM.createEventFeedback.textContent = "";
    DOM.createEventFeedback.classList.remove("is-error");
    DOM.noEventCard?.focus();
}

function initializeCreateEventModal() {
    [
        [DOM.newEventStartDate, DOM.newEventStartDatePicker],
        [DOM.newEventEndDate, DOM.newEventEndDatePicker],
        [DOM.newEventOnAirDate, DOM.newEventOnAirDatePicker]
    ].forEach(([textInput, datePicker]) => {
        if (!textInput || !datePicker) return;

        const pickerButton = DOM.createEventForm.querySelector(
            `[data-date-picker-for="${textInput.id}"]`
        );
        textInput.addEventListener("beforeinput", event => {
            const replacingValue =
                textInput.selectionStart === 0 &&
                textInput.selectionEnd === textInput.value.length;
            if (replacingValue || event.inputType === "insertFromPaste") {
                textInput.dataset.autoDateMask = "false";
            }
        });
        textInput.addEventListener("input", event => {
            autoFormatEventDateInput(textInput, event);
        });
        pickerButton?.addEventListener("click", () => {
            datePicker.value = parseEventDate(textInput.value) || "";
            if (typeof datePicker.showPicker === "function") {
                try {
                    datePicker.showPicker();
                    return;
                } catch (error) {
                    console.warn("Không thể mở bộ chọn ngày:", error);
                }
            }
            datePicker.click();
        });
        datePicker.addEventListener("change", () => {
            textInput.value = formatEventDateInput(datePicker.value);
        });
        textInput.addEventListener("blur", () => {
            const parsedDate = parseEventDate(textInput.value);
            if (parsedDate) {
                textInput.value = formatEventDateInput(parsedDate);
            }
        });
    });

    DOM.newEventAttachment?.addEventListener("change", () => {
        const file = DOM.newEventAttachment.files?.[0];
        if (DOM.newEventAttachmentName) {
            DOM.newEventAttachmentName.textContent =
                file?.name || "Chưa chọn tệp";
        }
    });

    DOM.createEventForm?.addEventListener("submit", async event => {
        event.preventDefault();
        if (!canCreateEvent()) {
            DOM.createEventFeedback.textContent = "Chỉ trưởng nhóm mới có thể tạo sự kiện.";
            DOM.createEventFeedback.classList.add("is-error");
            return;
        }
        const eventName = DOM.newEventName.value.trim();
        const description = DOM.newEventDescription.value.trim();
        const startDateInput = DOM.newEventStartDate.value.trim();
        const endDateInput = DOM.newEventEndDate.value.trim();
        const parsedStartDate = parseEventDate(startDateInput);
        const parsedEndDate = parseEventDate(endDateInput);
        const startDate = parsedStartDate || null;
        const endDate = parsedEndDate || null;
        const attachmentFile = DOM.newEventAttachment.files?.[0] || null;
        if (!eventName) {
            DOM.newEventName.focus();
            return;
        }
        if (startDateInput && !parsedStartDate) {
            DOM.createEventFeedback.textContent =
                "Ngày bắt đầu không hợp lệ. Hãy nhập ngày/tháng/năm, ví dụ 1/2/2026.";
            DOM.createEventFeedback.classList.add("is-error");
            DOM.newEventStartDate.focus();
            return;
        }
        if (endDateInput && !parsedEndDate) {
            DOM.createEventFeedback.textContent =
                "Ngày kết thúc không hợp lệ. Hãy nhập ngày/tháng/năm, ví dụ 1/2/2026.";
            DOM.createEventFeedback.classList.add("is-error");
            DOM.newEventEndDate.focus();
            return;
        }
        if (Boolean(startDate) !== Boolean(endDate)) {
            DOM.createEventFeedback.textContent = "Hãy chọn cả ngày bắt đầu và ngày kết thúc.";
            DOM.createEventFeedback.classList.add("is-error");
            return;
        }
        if (startDate && endDate && startDate > endDate) {
            DOM.createEventFeedback.textContent = "Ngày bắt đầu không thể sau ngày kết thúc.";
            DOM.createEventFeedback.classList.add("is-error");
            return;
        }
        // Ngày on-air (không bắt buộc): nếu nhập thì phải nằm trong khoảng ngày sự kiện.
        const onAirDateInput = DOM.newEventOnAirDate.value.trim();
        const parsedOnAirDate = parseEventDate(onAirDateInput);
        const onAirDate = parsedOnAirDate || null;
        if (onAirDateInput && !parsedOnAirDate) {
            DOM.createEventFeedback.textContent =
                "Ngày on-air không hợp lệ. Hãy nhập ngày/tháng/năm, ví dụ 1/2/2026.";
            DOM.createEventFeedback.classList.add("is-error");
            DOM.newEventOnAirDate.focus();
            return;
        }
        if (onAirDate && startDate && onAirDate < startDate) {
            DOM.createEventFeedback.textContent = "Ngày on-air không thể trước ngày bắt đầu sự kiện.";
            DOM.createEventFeedback.classList.add("is-error");
            DOM.newEventOnAirDate.focus();
            return;
        }
        if (onAirDate && endDate && onAirDate > endDate) {
            DOM.createEventFeedback.textContent = "Ngày on-air không thể sau ngày kết thúc sự kiện.";
            DOM.createEventFeedback.classList.add("is-error");
            DOM.newEventOnAirDate.focus();
            return;
        }
        if (attachmentFile) {
            const extension = attachmentFile.name.split(".").pop().toLowerCase();
            if (!EVENT_ATTACHMENT_EXTENSIONS.has(extension)) {
                DOM.createEventFeedback.textContent = "Chỉ hỗ trợ tệp PDF, Word, TXT hoặc MD.";
                DOM.createEventFeedback.classList.add("is-error");
                return;
            }
            if (attachmentFile.size === 0 || attachmentFile.size > MAX_EVENT_ATTACHMENT_SIZE) {
                DOM.createEventFeedback.textContent = "Tệp phải lớn hơn 0 byte và không được vượt quá 20 MB.";
                DOM.createEventFeedback.classList.add("is-error");
                return;
            }
        }

        const client = window.supabaseClient;
        if (!client) {
            DOM.createEventFeedback.textContent = "Chưa kết nối được Supabase. Vui lòng tải lại trang và thử lại.";
            DOM.createEventFeedback.classList.add("is-error");
            return;
        }
        if (!window.GeminiService) {
            DOM.createEventFeedback.textContent = "Trợ lý sự kiện chưa sẵn sàng. Vui lòng tải lại trang và thử lại.";
            DOM.createEventFeedback.classList.add("is-error");
            return;
        }

        DOM.submitCreateEvent.disabled = true;
        DOM.submitCreateEvent.textContent = "Đang tạo...";
        DOM.createEventFeedback.textContent = "";
        DOM.createEventFeedback.classList.remove("is-error");

        let uploadedFilePath = "";
        try {
            if (!state.workspaceId) {
                throw new Error("Không xác định được workspace hiện tại.");
            }

            const { data: existingEvents, error: listError } = await client
                .from("events")
                .select("event_id");
            if (listError) throw listError;

            const highestEventNumber = (existingEvents || []).reduce((highest, item) => {
                const match = String(item.event_id || "").match(/(\d+)$/);
                return match ? Math.max(highest, Number(match[1])) : highest;
            }, 0);
            const eventId = `EVT_${String(highestEventNumber + 1).padStart(2, "0")}`;
            const eventPackage = ["standard", "advanced", "vip"].includes(DOM.newEventPackage?.value)
                ? DOM.newEventPackage.value
                : "standard";
            const eventColor = window.EventColors?.isValidColor(DOM.newEventColor?.value)
                ? DOM.newEventColor.value.toLowerCase()
                : null;
            const eventPayload = {
                event_id: eventId,
                event_label: eventName,
                event_category: null,
                category_note: description || null,
                n_tasks: 0,
                first_on_air_date: startDate,
                last_on_air_date: endDate,
                is_completed: false,
                workspace_id: state.workspaceId,
                status: "draft",
                package: eventPackage,
                color: eventColor
            };
            let createdEvent;
            if (attachmentFile) {
                // Supabase Storage rejects object keys with diacritics/spaces
                // ("Invalid key"), so the storage path uses an ASCII-only
                // name; the original filename is still stored for display
                // via p_file_name below.
                const safeFileName = (() => {
                    const cleanPart = (s) => s
                        .normalize("NFD")
                        .replace(/[\u0300-\u036f]/g, "")
                        .replace(/\u0111/g, "d")
                        .replace(/\u0110/g, "D")
                        .replace(/[^a-zA-Z0-9._-]+/g, "-")
                        .replace(/-{2,}/g, "-")
                        .replace(/^[-.]+|[-.]+$/g, "");
                    const dot = attachmentFile.name.lastIndexOf(".");
                    const rawBase = dot > 0 ? attachmentFile.name.slice(0, dot) : attachmentFile.name;
                    const rawExt = dot > 0 ? attachmentFile.name.slice(dot + 1) : "";
                    const ext = cleanPart(rawExt).replace(/[^a-zA-Z0-9]/g, "");
                    let base = cleanPart(rawBase) || "file";
                    const suffix = ext ? `.${ext}` : "";
                    if (base.length + suffix.length > 160) {
                        base = base.slice(0, 160 - suffix.length).replace(/[-.]+$/g, "") || "file";
                    }
                    return base + suffix;
                })();
                const storagePath =
                    `${state.workspaceId}/${eventId}/${crypto.randomUUID()}-${safeFileName}`;
                const { error: uploadError } = await client
                    .storage
                    .from(EVENT_ATTACHMENT_BUCKET)
                    .upload(storagePath, attachmentFile, {
                        cacheControl: "3600",
                        contentType: attachmentFile.type || "application/octet-stream",
                        upsert: false
                    });
                if (uploadError) throw uploadError;
                uploadedFilePath = storagePath;

                const { data, error: createError } = await client.rpc(
                    "create_event_with_attachment",
                    {
                        p_event_id: eventId,
                        p_event_label: eventName,
                        p_category_note: description || null,
                        p_first_on_air_date: startDate,
                        p_last_on_air_date: endDate,
                        p_file_name: attachmentFile.name,
                        p_storage_path: storagePath,
                        p_file_type: attachmentFile.type || "application/octet-stream",
                        p_file_size: attachmentFile.size
                    }
                );
                if (createError) throw createError;
                createdEvent = data;
                uploadedFilePath = "";
            } else {
                const { data, error: insertError } = await client
                    .from("events")
                    .insert(eventPayload)
                    .select("event_id, event_label, event_category, category_note, n_tasks, first_on_air_date, last_on_air_date, is_completed, status")
                    .single();
                if (insertError) throw insertError;
                createdEvent = data;
            }

            window.GeminiService.eventsCache = null;
            // Gói + màu (đa sự kiện bước 4): đường RPC không nhận 2 trường này nên cập nhật sau;
            // đường insert trực tiếp đã gồm trong payload, cập nhật lại vô hại.
            createdEvent.package = eventPackage;
            createdEvent.color = eventColor;
            try {
                const { error: pkgErr } = await client
                    .from("events")
                    .update({ package: eventPackage, color: eventColor })
                    .eq("event_id", eventId);
                if (pkgErr) console.warn("[Dashboard] Chưa lưu được gói/màu sự kiện:", pkgErr.message);
            } catch (persistErr) {
                console.warn("[Dashboard] Chưa lưu được gói/màu sự kiện:", persistErr);
            }
            // Ngày on-air (không bắt buộc): lưu vào cột on_air_date nếu migration đã chạy;
            // nếu cột chưa có thì bỏ qua im lặng, ngày vẫn giữ trong phiên làm việc này
            // và task live (chụp hình...) vẫn neo đúng ngày đó khi tạo timeline.
            createdEvent.on_air_date = onAirDate;
            if (onAirDate) {
                try {
                    const { error: onAirErr } = await client
                        .from("events")
                        .update({ on_air_date: onAirDate })
                        .eq("event_id", eventId);
                    if (onAirErr) console.warn("[Dashboard] Chưa lưu được ngày on-air (cột on_air_date có thể chưa có):", onAirErr.message);
                } catch (persistErr) {
                    console.warn("[Dashboard] Chưa lưu được ngày on-air:", persistErr);
                }
            }
            window.GeminiService.setActiveEventId(createdEvent.event_id);
            state.activeEvent = createdEvent;
            state.conversationId = null;
            clearOpenDashboardConversation();
            state.messages = [];
            DOM.chatMessages.innerHTML = `
                <div class="assistant-intro">
                    <span>Trợ lý AI</span>
                    <p>Đã tạo sự kiện <strong>${escapeHTML(createdEvent.event_label)}</strong>. Hãy nhắn "lập timeline" để AI liệt kê 3 gói (Tiêu chuẩn / Nâng cao / VIP) cho bạn chọn, rồi AI sẽ tạo timeline theo gói bạn chọn.</p>
                </div>
            `;

            DOM.createEventModal.hidden = true;
            resetCreateEventForm();
            await initializeEventSelector();
            DOM.messageInput?.focus();
        } catch (error) {
            console.error("Không thể tạo sự kiện:", error);
            let message = `Không thể tạo sự kiện: ${error.message}`;
            if (uploadedFilePath) {
                try {
                    const { error: cleanupError } = await client
                        .storage
                        .from(EVENT_ATTACHMENT_BUCKET)
                        .remove([uploadedFilePath]);
                    if (cleanupError) {
                        message += ` Không thể dọn tệp tải lên tạm thời: ${cleanupError.message}`;
                    }
                } catch (cleanupError) {
                    message += ` Không thể dọn tệp tải lên tạm thời: ${cleanupError.message}`;
                }
            }
            DOM.createEventFeedback.textContent = message;
            DOM.createEventFeedback.classList.add("is-error");
        } finally {
            DOM.submitCreateEvent.disabled = false;
            DOM.submitCreateEvent.textContent = "Tạo sự kiện";
        }
    });

    DOM.closeCreateEventModal?.addEventListener("click", closeCreateEventModal);
    DOM.createAnotherEventButton?.addEventListener("click", openCreateEventModal);
    DOM.cancelCreateEvent?.addEventListener("click", closeCreateEventModal);
    DOM.createEventModal?.addEventListener("click", event => {
        if (event.target === DOM.createEventModal) closeCreateEventModal();
    });
    document.addEventListener("keydown", event => {
        if (event.key === "Escape" && DOM.createEventModal && !DOM.createEventModal.hidden) {
            closeCreateEventModal();
        }
    });
}


/* =========================================
   12. FILE UPLOAD
========================================= */

function initializeFileUpload() {
    if (!DOM.attachButton || !DOM.fileInput) return;

    DOM.attachButton.addEventListener("click", () => {
        DOM.fileInput.click();
    });

    DOM.fileInput.addEventListener("change", async () => {
        const files = [...(DOM.fileInput.files || [])];
        DOM.fileInput.value = "";
        if (!files.length) return;

        if (!window.FileParser || typeof window.FileParser.parseFile !== "function") {
            setChatStatus("Không đọc được tệp đính kèm, vui lòng thử lại.", "error");
            return;
        }

        const maxFiles = window.FileParser.MAX_FILES_PER_MESSAGE || MAX_CHAT_ATTACHMENTS;
        for (const file of files) {
            if (state.pendingAttachments.length >= maxFiles) {
                setChatStatus(`Chỉ gửi tối đa ${maxFiles} tệp trong một tin nhắn.`, "error");
                break;
            }
            try {
                const parsed = await window.FileParser.parseFile(file);
                state.pendingAttachments.push(parsed);
            } catch (error) {
                setChatStatus(error.message || `Không đọc được tệp ${file.name}.`, "error");
            }
        }
        renderPendingAttachments();
    });
}


/* =========================================
   13. GEMINI KEY CONFIGURATION BUTTON
========================================= */

function initializeKeyConfigButton() {
    const btn = DOM.keyConfigBtn;
    if (!btn) return;
    const statusText = DOM.keyStatusText;

    function updateLabel() {
        if (!statusText) return;
        const hasKey = window.GeminiService?.hasApiKey();
        statusText.textContent = hasKey ? "Đổi Gemini Key" : "Nhập Gemini Key";
    }

    updateLabel();

    btn?.addEventListener("click", async () => {
        const key = await window.GeminiService?.requestApiKey();
        if (key) {
            if (window.AppFeedback?.toast) window.AppFeedback.toast("Đã cập nhật Gemini API Key thành công!");
            else alert("Đã cập nhật Gemini API Key thành công!");
        }
        updateLabel();
    });
}


/* =========================================
   14. ACTIVE EVENT SELECTOR (ANTI-HALLUCINATION)
========================================= */

function updateEventCardUI(event) {
    if (!event || !DOM.activeEventCard) return;
    const isCompleted = event.is_completed === true ||
        String(event.status || "").toLowerCase() === "completed";
    const isCurrentEvent = !isCompleted && String(event.status || "").toLowerCase() === "active";
    DOM.activeEventCard.classList.toggle("is-not-current", !isCurrentEvent);
    const isLeader = canCreateEvent();

    if (DOM.activeEventName) {
        DOM.activeEventName.textContent = `${event.event_label} (${event.event_id})`;
    }

    if (DOM.activeEventDates) {
        const from = event.first_on_air_date ? event.first_on_air_date.split("-").reverse().join("/") : "Chưa rõ";
        const to = event.last_on_air_date ? event.last_on_air_date.split("-").reverse().join("/") : "Chưa rõ";
        DOM.activeEventDates.textContent = `${from} - ${to}`;
    }

    if (DOM.activeEventDesc) {
        DOM.activeEventDesc.textContent = event.category_note || event.event_category || "Không có ghi chú mô tả sự kiện.";
    }

    if (DOM.activeEventTasksCount) {
        const count = event.n_tasks || 0;
        DOM.activeEventTasksCount.innerHTML = `<i data-lucide="check-square" style="width: 13px; height: 13px;"></i> ${count} công việc`;
    }

    if (DOM.activeEventStatus) {
        DOM.activeEventStatus.textContent = isCompleted ? "Đã hoàn tất" : "Đang diễn ra";
        DOM.activeEventStatus.classList.toggle("is-completed", isCompleted);
    }

    if (DOM.completeEventButton) {
        DOM.completeEventButton.hidden = isCompleted || !isLeader;
        DOM.completeEventButton.disabled = false;
        DOM.completeEventButton.textContent = "Hoàn tất sự kiện";
    }

    // Đa sự kiện: luôn có lối tạo thêm sự kiện song song (bước 4).
    if (DOM.createAnotherEventButton) {
        DOM.createAnotherEventButton.hidden = !canCreateEvent();
    }

    DOM.activeEventCard.style.display = "flex";
    renderActiveEventAttachments(event);
    initializeIcons();
}

async function renderActiveEventAttachments(event) {
    const container = DOM.activeEventAttachments;
    if (!container) return;

    container.replaceChildren();
    container.hidden = true;
    if (!event?.event_id || !window.supabaseClient) return;

    try {
        const { data: attachments, error } = await window.supabaseClient
            .from("event_attachments")
            .select("file_name, storage_path")
            .eq("event_id", event.event_id)
            .order("created_at", { ascending: false });
        if (error) throw error;
        if (state.activeEvent?.event_id !== event.event_id) return;

        const links = await Promise.all((attachments || []).map(async attachment => {
            const { data, error: signedUrlError } = await window.supabaseClient
                .storage
                .from(EVENT_ATTACHMENT_BUCKET)
                .createSignedUrl(attachment.storage_path, 3600);
            if (signedUrlError) throw signedUrlError;
            if (!data?.signedUrl) {
                throw new Error(`Không tạo được liên kết cho tệp ${attachment.file_name}.`);
            }

            const link = document.createElement("a");
            link.className = "active-event-attachment";
            link.href = data.signedUrl;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.textContent = attachment.file_name;
            return link;
        }));

        if (state.activeEvent?.event_id !== event.event_id) return;
        container.replaceChildren(...links);
        container.hidden = links.length === 0;
    } catch (error) {
        console.error("Không thể tải tệp đính kèm sự kiện:", error);
    }
}

async function completeActiveEvent() {
    const event = state.activeEvent;
    const button = DOM.completeEventButton;
    if (!event || !button || event.is_completed || button.disabled) return;

    const confirmed = window.AppFeedback?.confirm
        ? await window.AppFeedback.confirm({
            title: "Hoàn tất sự kiện",
            message: `Xác nhận hoàn tất sự kiện "${event.event_label}"?`,
            confirmText: "Hoàn tất",
            cancelText: "Hủy"
        })
        : window.confirm(`Xác nhận hoàn tất sự kiện "${event.event_label}"?`);
    if (!confirmed) return;

    button.disabled = true;
    button.textContent = "Đang cập nhật...";

    try {
        const { data, error } = await window.supabaseClient
            .from("events")
            .update({ is_completed: true })
            .eq("event_id", event.event_id)
            .select("event_id, is_completed")
            .maybeSingle();

        if (error) throw error;
        if (!data) {
            throw new Error("Không cập nhật được sự kiện. Hãy kiểm tra quyền RLS hoặc trạng thái hiện tại.");
        }

        event.is_completed = true;
        const cachedEvents = await window.GeminiService.getEventsList();
        const cachedEvent = cachedEvents.find(item => item.event_id === event.event_id);
        if (cachedEvent) cachedEvent.is_completed = true;

        window.GeminiService.setActiveEventId(null);
        await initializeEventSelector();
    } catch (error) {
        console.error("Không thể hoàn tất sự kiện:", error);
        button.disabled = false;
        button.textContent = "Hoàn tất sự kiện";
        const msg = `Không thể hoàn tất sự kiện: ${error.message}`;
        if (window.AppFeedback?.toast) window.AppFeedback.toast(msg, "error");
        else window.alert(msg);
    }
}

async function initializeEventSelector() {
    if (!window.GeminiService) return;

    try {
        const activeEvent = await window.GeminiService.getOrDetectOngoingEvent();
        state.activeEvent = activeEvent;

        if (activeEvent) {
            updateEventCardUI(activeEvent);
        } else {
            if (DOM.activeEventCard) DOM.activeEventCard.style.display = "none";
            if (DOM.noEventCard) DOM.noEventCard.style.display = "";
        }

        if (DOM.activeEventSelect) {
            const events = (await window.GeminiService.getEventsList())
                .filter(event => event.is_completed !== true);
            if (!events.length) {
                DOM.activeEventSelect.innerHTML = '<option value="">Không có sự kiện nào</option>';
                return;
            }

            DOM.activeEventSelect.innerHTML = "";
            events.forEach(ev => {
                const opt = document.createElement("option");
                opt.value = ev.event_id;
                opt.textContent = `${ev.event_label} - ${ev.category_note ? ev.category_note.slice(0, 35) + "…" : (ev.event_category || ev.event_id)}`;
                if (activeEvent && ev.event_id === activeEvent.event_id) {
                    opt.selected = true;
                }
                DOM.activeEventSelect.appendChild(opt);
            });

            DOM.activeEventSelect.onchange = async (e) => {
                const chosenId = e.target.value;
                const chosenEvent = events.find(ev => ev.event_id === chosenId);
                if (!chosenEvent) return;

                state.activeEvent = chosenEvent;
                window.GeminiService.setActiveEventId(chosenId);
                updateEventCardUI(chosenEvent);

                // Thông báo trong khung chat về sự thay đổi sự kiện
                const notifyMessage = {
                    role: "assistant",
                    content: `🔄 **Đã chuyển sang sự kiện:** **${chosenEvent.event_label}** (*${chosenEvent.category_note || chosenEvent.event_category}*).\n\n` +
                             `📌 **Phạm vi bảo mật:** Gemini AI hiện **chỉ có quyền truy cập vào các công việc thuộc sự kiện này**.\n` +
                             `🛡️ **Chống bịa đặt (Anti-Hallucination):** Mọi câu hỏi ngoài phạm vi sự kiện này sẽ bị từ chối trả lời chính xác theo nguyên tắc.`
                };
                state.messages.push(notifyMessage);
                renderMessage(notifyMessage);
            };
        }
    } catch (err) {
        console.error("Lỗi khởi tạo sự kiện:", err);
    }
}


/* =========================================
   15. INITIALIZE
========================================= */

async function initializeDashboard() {
    // Nạp thông tin người dùng
    await loadUserInfo();

    // Khởi tạo sự kiện đang diễn ra cho AI (Khóa dữ liệu 1 sự kiện)
    await initializeEventSelector();

    // Nạp lịch sử trò chuyện đã lưu
    await loadDashboardChatHistory();
    // Việc 6: mở lại cuộc chat đang mở dở trước khi chuyển tab (ưu tiên
    // tham số ?conversation= trên URL; chỉ mở khi id còn trong danh sách
    // lịch sử đã tải, nếu không còn thì xóa dấu đã lưu).
    const conversationId = new URLSearchParams(location.search).get("conversation")
        || getStoredOpenDashboardConversationId();
    if (conversationId) {
        const known = (window.GeminiService?.getSavedConversations() || [])
            .some(conversation => conversation.id === conversationId);
        if (known) openConversation(conversationId);
        else clearOpenDashboardConversation();
    }
    // Không có cuộc nào để mở lại thì vẫn khôi phục tin đang gõ dở của
    // cuộc chat mới (khóa "new").
    restoreDashboardChatDraft();

    // Khởi tạo các sự kiện giao diện
    initializeChatEvents();
    initializeQuickActions();
    initializeCreateEventModal();
    initializeFileUpload();
    initializeKeyConfigButton();
    DOM.toggleActiveEventDetails?.addEventListener("click", () => {
        const isExpanded = DOM.toggleActiveEventDetails.getAttribute("aria-expanded") === "true";
        DOM.toggleActiveEventDetails.setAttribute("aria-expanded", String(!isExpanded));
        DOM.toggleActiveEventDetails.textContent = isExpanded ? "Mở rộng" : "Rút gọn";
        const details = document.getElementById("activeEventDetails");
        if (details) details.hidden = isExpanded;
    });
    DOM.completeEventButton?.addEventListener("click", completeActiveEvent);
    initializeIcons();
}

document.addEventListener(
    "DOMContentLoaded",
    initializeDashboard
);
