// Đề xuất sửa xung đột / cân tải lại của planner (giai đoạn 4).
// Nguyên tắc: thuật toán chỉ ĐỀ XUẤT, Leader xác nhận từng đề xuất mới ghi.
// - Kế hoạch nháp (chưa lưu): áp dụng chỉ sửa bản nháp trong bộ nhớ,
//   DB chỉ ghi khi Leader bấm "Xác nhận & Lưu" như cũ.
// - Kế hoạch xem lại sự kiện đã có: áp dụng ghi thẳng qua đúng đường ghi
//   hiện có (task_assignments / tasks), một lệnh ghi duy nhất cho mỗi đề
//   xuất, lỗi hiện rõ và không ghi một phần.
// - Member chỉ xem: nút áp dụng bị ẩn ở giao diện và tầng ghi ở đây chặn
//   lại (kiểm tra vai Leader của sự kiện trước mọi lệnh ghi).
// - Bỏ qua một đề xuất không ghi gì cả.
(function () {
    "use strict";

    const HOUR_MS = 3600000;

    function isLeaderAccount(role) {
        const r = String(role || "").trim().toLowerCase();
        return r === "leader" || r.includes("trưởng nhóm") || r.includes("truong nhom");
    }

    // Được áp dụng khi là Leader tài khoản (team leader) hoặc Leader của
    // đúng sự kiện (event_members.event_role = 'leader'), khớp cách
    // members.js tính canManage.
    function canApplyProposals({ accountRole, eventRole } = {}) {
        return isLeaderAccount(accountRole) ||
            String(eventRole || "").trim().toLowerCase() === "leader";
    }

    function vnParts(date) {
        const d = new Date(new Date(date).getTime() + 7 * HOUR_MS);
        const p = n => String(n).padStart(2, "0");
        return {
            date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`,
            time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00`
        };
    }

    // Snap hạn nộp về 22:00 giờ VN của ngày chứa mốc đó (quyết định đã chốt).
    function snapDeadline2200(date) {
        const vn = new Date(new Date(date).getTime() + 7 * HOUR_MS);
        return new Date(Date.UTC(
            vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate(), 22 - 7, 0, 0
        ));
    }

    function memberName(members, id) {
        if (!id) return null;
        const m = (members || []).find(x => String(x.id) === String(id));
        return m ? m.name : String(id);
    }

    // Người hỗ trợ khả thi cho ADD_HELPER: cùng chức năng yêu cầu của task,
    // không phải người chính/dự phòng hiện tại, tải mở thấp nhất.
    // Không có ứng viên (thiếu function trong roster) thì đề xuất chỉ là
    // tư vấn xử lý tay, không tự gán người sai chức năng.
    function pickHelper(task, members) {
        const required = String(
            (task.roles_required && task.roles_required[0]) || task.assigned_role || ""
        ).toLowerCase();
        const candidates = (members || []).filter(m => {
            if (String(m.id) === String(task.assignee || "")) return false;
            if (String(m.id) === String(task.backup || "")) return false;
            if (!required) return true;
            const roles = (m.roles || []).map(r => String(r).toLowerCase());
            return roles.some(r => r === required ||
                r.startsWith(required) || required.startsWith(r));
        });
        candidates.sort((a, b) => (a.load || 0) - (b.load || 0));
        return candidates[0] || null;
    }

    /**
     * Dựng danh sách đề xuất từ một plan của TimelineEngine.
     * options.rebalance = true: chạy rebalanceAssignments trên các task
     * nháp (task doing/locked/đã có giữ nguyên theo engine) và biến mỗi
     * thay đổi thành một đề xuất riêng.
     * Mỗi đề xuất: { id, kind, task_id, task_code, task_name, detail,
     * actionable, change } — change mô tả đúng thay đổi sẽ ghi.
     */
    function buildProposals(plan, engine, options = {}) {
        if (!plan || !Array.isArray(plan.tasks)) return [];
        const members = plan.members || [];
        const byId = new Map(plan.tasks.map(t => [String(t.id), t]));
        const codeOf = id => (plan.codeById && plan.codeById[id]) || id;
        const proposals = [];
        const seen = new Set();
        const push = p => {
            const key = `${p.kind}|${p.task_id}`;
            if (seen.has(key)) return;
            seen.add(key);
            p.id = `prop-${proposals.length + 1}-${p.kind}-${p.task_id}`;
            proposals.push(p);
        };
        const base = (kind, task, detail) => ({
            kind,
            task_id: String(task.id),
            task_code: codeOf(task.id),
            task_name: task.name || String(task.id),
            detail: detail || "",
            actionable: false,
            change: null
        });

        const suggestions = Array.isArray(plan.suggestions) && plan.suggestions.length
            ? plan.suggestions
            : (engine && typeof engine.suggestRepairs === "function"
                ? engine.suggestRepairs(plan.tasks, members, plan.conflicts || [])
                : []);

        (suggestions || []).forEach(s => {
            const task = byId.get(String(s.task_id));
            if (!task) return;
            if (s.type === "SWAP_PERSON" && task.assignee && task.backup) {
                const p = base("SWAP_PERSON", task, s.detail);
                p.actionable = true;
                p.change = {
                    from: String(task.assignee),
                    from_name: task.assignee_name || memberName(members, task.assignee),
                    to: String(task.backup),
                    to_name: task.backup_name || memberName(members, task.backup),
                    role: task.assigned_role || (task.roles_required || [])[0] || null,
                    assignment_exists: true
                };
                push(p);
            } else if (s.type === "ADD_HELPER") {
                const p = base("ADD_HELPER", task, s.detail);
                const helper = task.assignee && !task.backup
                    ? pickHelper(task, members) : null;
                if (helper) {
                    p.actionable = true;
                    p.change = {
                        from: String(task.assignee),
                        from_name: task.assignee_name || memberName(members, task.assignee),
                        helper: String(helper.id),
                        helper_name: helper.name || String(helper.id),
                        role: task.assigned_role || (task.roles_required || [])[0] || null,
                        assignment_exists: true
                    };
                }
                push(p);
            } else if (s.type === "SHIFT_ON_AIR" && task.on_air) {
                const p = base("SHIFT_ON_AIR", task, s.detail);
                const nextOnAir = new Date(new Date(task.on_air).getTime() + 24 * HOUR_MS);
                p.actionable = true;
                p.change = {
                    from_on_air: new Date(task.on_air).toISOString(),
                    to_on_air: nextOnAir.toISOString(),
                    // Task live: hạn = giờ on-air. Task thường: hạn dời
                    // theo 1 ngày rồi snap 22:00 như quyết định đã chốt.
                    to_deadline: task.is_live
                        ? nextOnAir.toISOString()
                        : (task.deadline
                            ? snapDeadline2200(new Date(task.deadline).getTime() + 24 * HOUR_MS).toISOString()
                            : null)
                };
                push(p);
            } else {
                // FREE_UP_PERSON / RELAX_DEP / ADD_HELPER không có ứng viên /
                // SWAP thiếu dự phòng: chỉ tư vấn, Leader xử lý tay.
                push(base(s.type || "ADVISORY", task, s.detail));
            }
        });

        if (options.rebalance && engine &&
            typeof engine.rebalanceAssignments === "function" && members.length) {
            const res = engine.rebalanceAssignments(plan.tasks, members, {
                planStart: plan.event && plan.event.plan_start
                    ? new Date(plan.event.plan_start) : undefined,
                eventStarts: plan.event && plan.event.event_id
                    ? { [plan.event.event_id]: new Date(plan.event.plan_start || Date.now()) }
                    : undefined
            });
            (res.changes || []).forEach(c => {
                const task = byId.get(String(c.task_id));
                if (!task || !c.to) return;
                const p = base("REBALANCE", task, "");
                p.actionable = true;
                p.change = {
                    from: c.from ? String(c.from) : null,
                    from_name: c.from
                        ? (task.assignee_name || memberName(members, c.from)) : null,
                    to: String(c.to),
                    to_name: c.to_name || memberName(members, c.to),
                    from_backup: task.backup ? String(task.backup) : null,
                    role: task.assigned_role || (task.roles_required || [])[0] || null,
                    assignment_exists: Boolean(task.assignee)
                };
                push(p);
            });
        }
        return proposals;
    }

    function staleError() {
        const err = new Error("Đề xuất đã cũ vì phân công hiện tại đã thay đổi. Hãy lập lại kế hoạch để nhận đề xuất mới.");
        err.code = "PROPOSAL_STALE";
        return err;
    }

    /**
     * Áp dụng một đề xuất vào bản nháp (chưa lưu DB). Chỉ sửa đối tượng
     * task trong plan; Leader vẫn phải bấm "Xác nhận & Lưu" mới ghi DB.
     */
    function applyToDraft(plan, proposal) {
        if (!proposal || !proposal.actionable || !proposal.change) {
            throw new Error("Đề xuất này chỉ để tham khảo, cần xử lý tay.");
        }
        const task = (plan.tasks || []).find(t => String(t.id) === String(proposal.task_id));
        if (!task) throw staleError();
        const c = proposal.change;
        if (proposal.kind === "SWAP_PERSON") {
            if (String(task.assignee || "") !== c.from ||
                String(task.backup || "") !== c.to) throw staleError();
            task.assignee = c.to; task.assignee_name = c.to_name;
            task.backup = c.from; task.backup_name = c.from_name;
        } else if (proposal.kind === "REBALANCE") {
            if (String(task.assignee || "") !== String(c.from || "")) throw staleError();
            task.assignee = c.to; task.assignee_name = c.to_name;
            if (String(task.backup || "") === c.to) {
                task.backup = null; task.backup_name = null;
            }
        } else if (proposal.kind === "ADD_HELPER") {
            if (String(task.assignee || "") !== c.from || task.backup) throw staleError();
            task.backup = c.helper; task.backup_name = c.helper_name;
        } else if (proposal.kind === "SHIFT_ON_AIR") {
            if (!task.on_air ||
                new Date(task.on_air).toISOString() !== c.from_on_air) throw staleError();
            task.on_air = new Date(c.to_on_air);
            if (c.to_deadline) task.deadline = new Date(c.to_deadline);
        } else {
            throw new Error("Đề xuất này chỉ để tham khảo, cần xử lý tay.");
        }
        return { ok: true, task_id: proposal.task_id, kind: proposal.kind };
    }

    async function resolveEventRole(client, eventId, memberId) {
        if (!client || !eventId || !memberId) return null;
        const { data, error } = await client
            .from("event_members")
            .select("event_role")
            .eq("event_id", eventId)
            .eq("member_id", memberId)
            .maybeSingle();
        if (error) throw error;
        return data ? data.event_role : null;
    }

    /**
     * Áp dụng một đề xuất lên dữ liệu đã có trong DB (kế hoạch xem lại).
     * Chặn ở tầng ghi: không phải Leader (tài khoản hoặc của sự kiện) thì
     * ném lỗi trước mọi lệnh ghi. Mỗi đề xuất = một lệnh ghi duy nhất;
     * lỗi (kể cả RLS chặn, 0 dòng được cập nhật) ném ra rõ ràng và không
     * có ghi một phần. Lịch sử thay đổi mang nguồn Planner qua
     * begin_change_context như đường lưu kế hoạch hiện có.
     */
    async function applyToDb(client, proposal, context = {}) {
        if (!client) throw new Error("Chưa kết nối được dữ liệu.");
        if (!proposal || !proposal.actionable || !proposal.change) {
            throw new Error("Đề xuất này chỉ để tham khảo, cần xử lý tay.");
        }
        let eventRole = context.eventRole;
        if (eventRole === undefined) {
            eventRole = await resolveEventRole(client, context.eventId, context.memberId);
        }
        if (!canApplyProposals({ accountRole: context.accountRole, eventRole })) {
            const err = new Error("Chỉ Leader mới áp dụng được đề xuất. Thành viên chỉ xem.");
            err.code = "PROPOSAL_FORBIDDEN";
            throw err;
        }
        const c = proposal.change;
        const taskId = proposal.task_id;

        try { await client.rpc("begin_change_context", { p_source: "planner" }); }
        catch { /* cơ chế lịch sử không có thì vẫn ghi như đường cũ */ }
        try {
            if (proposal.kind === "SHIFT_ON_AIR") {
                const onAir = vnParts(c.to_on_air);
                const patch = {
                    on_air_at: c.to_on_air,
                    on_air_date: onAir.date,
                    on_air_time: onAir.time
                };
                if (c.to_deadline) {
                    const dl = vnParts(c.to_deadline);
                    patch.package_deadline_at = c.to_deadline;
                    patch.package_deadline_date = dl.date;
                    patch.package_deadline_time = dl.time;
                }
                const { data, error } = await client.from("tasks")
                    .update(patch).eq("task_id", taskId).select("task_id");
                if (error) throw error;
                if (!data || !data.length) {
                    throw new Error("Không cập nhật được giờ on-air (có thể bị chặn quyền). Chưa có thay đổi nào được ghi.");
                }
                return { ok: true, task_id: taskId, kind: proposal.kind };
            }

            // Các loại còn lại đều ghi task_assignments.
            // Đọc dòng hiện tại trước để phát hiện đề xuất đã cũ trước khi ghi.
            let query = client.from("task_assignments")
                .select("task_id, role, member_id, backup_member_id, assignment_state")
                .eq("task_id", taskId);
            if (c.role) query = query.eq("role", c.role);
            const { data: rows, error: readError } = await query;
            if (readError) throw readError;
            const row = (rows || [])[0] || null;

            if (!row) {
                if (proposal.kind !== "REBALANCE" || c.from) throw staleError();
                const { error } = await client.from("task_assignments").insert({
                    task_id: taskId,
                    role: c.role || "general",
                    member_id: c.to,
                    backup_member_id: null,
                    assignment_state: "assigned",
                    is_done: false
                });
                if (error) throw error;
                return { ok: true, task_id: taskId, kind: proposal.kind };
            }
            if (String(row.member_id || "") !== String(c.from || "")) throw staleError();

            let patch;
            if (proposal.kind === "SWAP_PERSON") {
                if (String(row.backup_member_id || "") !== c.to) throw staleError();
                patch = { member_id: c.to, backup_member_id: c.from };
            } else if (proposal.kind === "REBALANCE") {
                patch = { member_id: c.to };
                if (String(row.backup_member_id || "") === c.to) {
                    patch.backup_member_id = null;
                }
            } else if (proposal.kind === "ADD_HELPER") {
                if (row.backup_member_id) throw staleError();
                patch = { backup_member_id: c.helper };
            } else {
                throw new Error("Đề xuất này chỉ để tham khảo, cần xử lý tay.");
            }
            let update = client.from("task_assignments").update(patch).eq("task_id", taskId);
            if (row.role) update = update.eq("role", row.role);
            const { data, error } = await update.select("task_id");
            if (error) throw error;
            if (!data || !data.length) {
                throw new Error("Không cập nhật được phân công (có thể bị chặn quyền RLS). Chưa có thay đổi nào được ghi.");
            }
            return { ok: true, task_id: taskId, kind: proposal.kind };
        } finally {
            try { await client.rpc("begin_change_context", { p_source: "manual" }); }
            catch { /* bỏ qua */ }
        }
    }

    // Bỏ qua: chỉ đổi trạng thái hiển thị, tuyệt đối không ghi dữ liệu.
    function dismissProposal(proposal) {
        if (proposal) proposal.dismissed = true;
        return proposal;
    }

    const api = {
        isLeaderAccount, canApplyProposals, buildProposals, applyToDraft,
        applyToDb, resolveEventRole, dismissProposal, snapDeadline2200, pickHelper
    };
    if (typeof window !== "undefined") window.PlannerProposals = api;
    if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
