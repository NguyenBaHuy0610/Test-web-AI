/**
 * AECPT - TIMELINE PLANNING ENGINE
 * Tích hợp toàn bộ thuật toán từ folder algorithm/:
 *  - Dependency check & Cycle Detection (Kahn's Algorithm)
 *  - Backward On-Air & Deadline calculation (fixed_days & dynamic)
 *  - Greedy MRV (Minimum Remaining Values) Member Assignment
 *  - Critical Path Method (CPM: ES, EF, LS, LF, Slack, Critical Path)
 *  - Supabase Persistence (events, tasks, task_assignments)
 */

(() => {
    "use strict";

    const EPS = 1e-9;
    const ONAIR_GAP_HOURS = { 1: 8, 2: 9, 3: 10 };

    class TimelineEngine {
        constructor() {
            this.membersCache = null;
        }

        /**
         * Lấy danh sách thành viên kèm vai trò thực tế từ Supabase
         */
        async fetchMembersWithRoles(client) {
            if (!client) client = window.supabaseClient;
            if (!client) return [];

            try {
                const [membersRes, rolesRes] = await Promise.all([
                    client.from("members").select("member_id, member_label, n_tasks_assigned, is_active").eq("is_active", true),
                    client.from("member_roles").select("member_id, role, in_roster")
                ]);

                if (membersRes.error) throw membersRes.error;

                const members = membersRes.data || [];
                const rolesData = rolesRes.data || [];

                const roleMap = new Map();
                rolesData.forEach(r => {
                    const mid = String(r.member_id);
                    if (!roleMap.has(mid)) roleMap.set(mid, []);
                    if (r.role) roleMap.get(mid).push(r.role.toLowerCase());
                });

                return members.map(m => ({
                    id: String(m.member_id),
                    name: m.member_label || m.member_id,
                    roles: roleMap.get(String(m.member_id)) || [],
                    load: Number(m.n_tasks_assigned) || 0
                }));
            } catch (err) {
                console.warn("[TimelineEngine] Lỗi tải thành viên từ Supabase:", err);
                return [];
            }
        }

        normalizeTaskRole(rolesRequired) {
            const roleMap = {
                content: "Content", content_writer: "Content", writer: "Content",
                design: "Design", designer: "Design",
                photo: "Photo", photographer: "Photo",
                video: "Edit", edit: "Edit", editor: "Edit",
                tech: "Tech", technician: "Tech",
                all: "All"
            };
            let rawRoles = (rolesRequired || [])
                .map(r => String(r).trim())
                .filter(r => r && !/^(manager|quản lý|quan ly|leader|admin|marketing)$/i.test(r));
            if (!rawRoles.length) rawRoles = ["Content"];
            const rawRole = rawRoles[0] || "Content";
            return roleMap[String(rawRole).trim().toLowerCase()] || String(rawRole).trim();
        }

        /**
         * Kiểm tra phụ thuộc và tìm các tầng topo (Kahn's algorithm)
         */
        checkDependency(tasks) {
            const ids = new Set(tasks.map(t => t.id));
            const problems = [];

            tasks.forEach(t => {
                (t.depends_on || []).forEach(d => {
                    if (d === t.id) problems.push(`${t.id} phụ thuộc chính nó`);
                    else if (!ids.has(d)) problems.push(`${t.id} phụ thuộc id không tồn tại: ${d}`);
                });
            });

            const valid = {};
            tasks.forEach(t => {
                valid[t.id] = (t.depends_on || []).filter(d => ids.has(d) && d !== t.id);
            });

            const indeg = {};
            const children = {};
            tasks.forEach(t => {
                indeg[t.id] = valid[t.id].length;
                children[t.id] = [];
            });

            tasks.forEach(t => {
                valid[t.id].forEach(d => children[d].push(t.id));
            });

            let cur = tasks.map(t => t.id).filter(id => indeg[id] === 0).sort();
            const layers = [];
            const done = new Set();

            while (cur.length) {
                layers.push(cur);
                const nextQueue = [];
                cur.forEach(u => {
                    done.add(u);
                    children[u].forEach(v => {
                        indeg[v]--;
                        if (indeg[v] === 0) nextQueue.push(v);
                    });
                });
                cur = nextQueue.sort();
            }

            const remaining = tasks.map(t => t.id).filter(id => !done.has(id));
            let cycle = [];
            if (remaining.length) {
                let startNode = remaining.sort()[0];
                const seen = [];
                while (!seen.includes(startNode)) {
                    seen.push(startNode);
                    const nextNodes = valid[startNode].filter(d => remaining.includes(d));
                    startNode = nextNodes.length ? nextNodes.sort()[0] : seen[0];
                }
                cycle = [...seen.slice(seen.indexOf(startNode)), startNode];
                problems.push("Vòng phụ thuộc: " + cycle.join(" -> "));
            }

            return {
                ok: problems.length === 0,
                problems,
                cycle,
                layers
            };
        }

        /**
         * Tính toán Deadline và On-Air (ngược từ event_start)
         */
        computeDeadlinesAndOnAir(tasks, planStart, eventStart, eventEnd) {
            const PS = new Date(planStart).getTime();
            const ES = new Date(eventStart).getTime();
            const byId = new Map(tasks.map(t => [t.id, t]));
            const childrenMap = new Map();
            tasks.forEach(t => childrenMap.set(t.id, []));
            tasks.forEach(t => {
                (t.depends_on || []).forEach(d => {
                    if (byId.has(d)) childrenMap.get(d).push(t);
                });
            });

            const depRes = this.checkDependency(tasks);
            const topoOrder = depRes.layers.flat();

            // 1. Việc live (start == 'event') gán on_air = eventStart
            tasks.forEach(t => {
                t.flags = t.flags || [];
                if (t.start === "event" || t.is_live) {
                    t.is_live = true;
                    t.on_air = new Date(ES);
                    t.deadline = null;
                    t.feedback_due = null;
                    if (!t.flags.includes("LIVE")) t.flags.push("LIVE");
                }
            });

            // 2. Suy ngược on-air cho các việc trước sự kiện
            [...topoOrder].reverse().forEach(tid => {
                const t = byId.get(tid);
                if (t.is_live) return;

                let onAirTime = t.on_air ? new Date(t.on_air).getTime() : ES;
                if (!t.on_air) {
                    const children = childrenMap.get(tid) || [];
                    children.forEach(c => {
                        if (c.deadline) {
                            const cDurMs = (c.duration || 1) * 3600 * 1000;
                            onAirTime = Math.min(onAirTime, new Date(c.deadline).getTime() - cDurMs);
                        }
                    });
                    t.on_air = new Date(onAirTime);
                    if (!t.flags.includes("ON_AIR_AUTO")) t.flags.push("ON_AIR_AUTO");
                }

                // 3. Tính hạn nộp nháp (draft deadline) và feedback
                const complexity = Math.min(Math.max(Number(t.complexity) || 2, 1), 3);
                const draftDaysBefore = complexity >= 3 ? 2 : 1;
                const draftMs = onAirTime - draftDaysBefore * 24 * 3600 * 1000;
                t.deadline = new Date(draftMs);

                const gapHours = ONAIR_GAP_HOURS[complexity] || 9;
                t.feedback_due = new Date(onAirTime - gapHours * 3600 * 1000);

                if (draftMs <= PS) {
                    if (!t.flags.includes("INFEASIBLE")) t.flags.push("INFEASIBLE");
                } else if ((draftMs - PS) / 3600000 < (t.duration || 1)) {
                    if (!t.flags.includes("COMPRESSED")) t.flags.push("COMPRESSED");
                }
            });
        }

        /**
         * Phân công công việc (Greedy Heuristic: MRV - task hiếm xếp trước)
         */
        assignMembers(tasks, members) {
            const roleNormalization = {
                content: "Content",
                content_writer: "Content",
                writer: "Content",
                design: "Design",
                designer: "Design",
                photo: "Photo",
                photographer: "Photo",
                video: "Edit",
                edit: "Edit",
                editor: "Edit",
                tech: "Tech",
                technician: "Tech",
                general: "General"
            };

            const memberLoads = new Map(members.map(m => [m.id, m.load || 0]));

            const isEligible = (m, t) => {
                if (!t.roles_required || !t.roles_required.length) return true;
                const required = t.roles_required.map(r => roleNormalization[String(r).trim().toLowerCase()] || String(r).trim());
                const mRoles = (m.roles || []).map(r => roleNormalization[String(r).trim().toLowerCase()] || String(r).trim());
                return required.some(r => mRoles.includes(r));
            };

            const depRes = this.checkDependency(tasks);
            const layers = depRes.layers;

            layers.forEach(layer => {
                const pending = layer.map(id => tasks.find(t => t.id === id)).filter(Boolean);

                while (pending.length) {
                    // Sắp xếp: task ít ứng viên nhất xếp trước (MRV)
                    pending.sort((a, b) => {
                        const candsA = members.filter(m => isEligible(m, a)).length;
                        const candsB = members.filter(m => isEligible(m, b)).length;
                        if (candsA !== candsB) return candsA - candsB;
                        const dlA = a.deadline ? new Date(a.deadline).getTime() : Infinity;
                        const dlB = b.deadline ? new Date(b.deadline).getTime() : Infinity;
                        return dlA - dlB;
                    });

                    const t = pending.shift();
                    const candidates = members.filter(m => isEligible(m, t));

                    // Xếp theo tải công việc hiện tại (ít việc hơn được ưu tiên)
                    candidates.sort((a, b) => {
                        const loadA = memberLoads.get(a.id) || 0;
                        const loadB = memberLoads.get(b.id) || 0;
                        return loadA - loadB;
                    });

                    if (candidates.length > 0) {
                        t.assignee = candidates[0].id;
                        t.assignee_name = candidates[0].name;
                        memberLoads.set(t.assignee, (memberLoads.get(t.assignee) || 0) + 1);

                        if (candidates.length > 1) {
                            t.backup = candidates[1].id;
                            t.backup_name = candidates[1].name;
                        } else {
                            t.backup = null;
                            t.backup_name = null;
                        }
                    } else {
                        t.assignee = null;
                        t.assignee_name = "Chưa có ứng viên phù hợp";
                        t.backup = null;
                        t.backup_name = null;
                        t.flags = t.flags || [];
                        if (!t.flags.includes("NO_ROLE_MATCH")) t.flags.push("NO_ROLE_MATCH");
                    }
                }
            });
        }

        /**
         * Tính toán đường găng (Critical Path Method - CPM)
         */
        computeCPM(tasks, planStart, eventStart) {
            const PS = new Date(planStart).getTime();
            const ES_TIME = new Date(eventStart).getTime();
            const byId = new Map(tasks.map(t => [t.id, t]));
            const depRes = this.checkDependency(tasks);
            const order = depRes.layers.flat();

            const childrenMap = new Map();
            tasks.forEach(t => childrenMap.set(t.id, []));
            tasks.forEach(t => {
                (t.depends_on || []).forEach(d => {
                    if (byId.has(d)) childrenMap.get(d).push(t.id);
                });
            });

            // Forward pass: ES, EF
            const ES = {};
            const EF = {};
            order.forEach(id => {
                const t = byId.get(id);
                const deps = (t.depends_on || []).filter(d => d in EF);
                let es = deps.length ? Math.max(...deps.map(d => EF[d])) : 0.0;

                if (t.is_live) {
                    const eventOffsetHours = Math.max((ES_TIME - PS) / 3600000, 0);
                    es = Math.max(es, eventOffsetHours);
                }

                const dur = Number(t.duration) || 1.0;
                ES[id] = es;
                EF[id] = es + dur;
            });

            const totalHours = Math.max(0, ...Object.values(EF));

            // Backward pass: LF, LS
            const LF = {};
            const LS = {};
            [...order].reverse().forEach(id => {
                const t = byId.get(id);
                const dur = Number(t.duration) || 1.0;
                const children = childrenMap.get(id) || [];
                let lf = children.length ? Math.min(...children.map(c => LS[c])) : totalHours;

                if (t.deadline) {
                    const dlHours = (new Date(t.deadline).getTime() - PS) / 3600000;
                    lf = Math.min(lf, dlHours);
                }

                LF[id] = lf;
                LS[id] = lf - dur;
            });

            const schedule = {};
            const criticalPath = [];
            order.forEach(id => {
                const slack = LS[id] - ES[id];
                const isCritical = slack <= 0.05;
                schedule[id] = {
                    ES: ES[id],
                    EF: EF[id],
                    LS: LS[id],
                    LF: LF[id],
                    slack: Math.round(slack * 10) / 10,
                    isCritical
                };
                if (isCritical) criticalPath.push(id);
            });

            return {
                schedule,
                totalHours: Math.round(totalHours * 10) / 10,
                criticalPath
            };
        }

        /**
         * Chạy trọn vẹn thuật toán lập kế hoạch
         */
        async planTimeline(eventData, rawTasks) {
            if (!rawTasks || rawTasks.length < 1) {
                throw new Error("Cần có ít nhất 1 công việc (task) để bắt đầu tạo timeline.");
            }

            const client = window.supabaseClient;
            const members = await this.fetchMembersWithRoles(client);

            const planStart = eventData.plan_start || new Date();
            const eventStart = new Date(eventData.event_start || (Date.now() + 7 * 86400000));
            const eventEnd = new Date(eventData.event_end || (eventStart.getTime() + 12 * 3600000));

            // 0. Chuẩn hóa và tự động đánh số lại ID theo thứ tự nguyên liên tục 1, 2, 3, 4 (T1, T2, T3...)
            // Loại bỏ hoàn toàn số thập phân như 1.1, 1.2, T1.1, T1.2...
            // Tịnh tiến các ID cũ và đồng bộ lại các tham chiếu trong mảng depends_on.
            const idTranslationMap = new Map();
            const normalizedTasks = rawTasks.map((t, idx) => {
                const targetId = `T${idx + 1}`;
                const rawId = t.id != null ? String(t.id).trim() : "";
                if (rawId) {
                    idTranslationMap.set(rawId, targetId);
                    idTranslationMap.set(rawId.toLowerCase(), targetId);
                    const strippedT = rawId.replace(/^[Tt]/, "");
                    if (strippedT) {
                        idTranslationMap.set(strippedT, targetId);
                    }
                    const strippedTask = rawId.replace(/^[Tt]ask\s*/i, "");
                    if (strippedTask) {
                        idTranslationMap.set(strippedTask, targetId);
                        idTranslationMap.set(`T${strippedTask}`, targetId);
                    }
                }
                return {
                    rawTask: t,
                    targetId
                };
            });

            // Chuẩn hóa danh sách task và cập nhật depends_on
            const tasks = normalizedTasks.map(({ rawTask: t, targetId }, idx) => {
                const rawDeps = Array.isArray(t.depends_on)
                    ? t.depends_on
                    : (t.depends_on ? String(t.depends_on).split(/[;,]/).map(s => s.trim()) : []);

                // Chuyển đổi các ID trong depends_on sang ID số nguyên mới đã tịnh tiến
                const translatedDeps = rawDeps
                    .map(dep => {
                        const s = String(dep).trim();
                        if (!s) return null;
                        if (idTranslationMap.has(s)) return idTranslationMap.get(s);
                        if (idTranslationMap.has(s.toLowerCase())) return idTranslationMap.get(s.toLowerCase());
                        const stripped = s.replace(/^[Tt]ask\s*/i, "").replace(/^[Tt]/, "");
                        if (idTranslationMap.has(stripped)) return idTranslationMap.get(stripped);
                        if (idTranslationMap.has(`T${stripped}`)) return idTranslationMap.get(`T${stripped}`);
                        return s;
                    })
                    .filter(dep => dep && dep !== targetId);

                const uniqueDeps = Array.from(new Set(translatedDeps));

                // Chuẩn hóa tên task: loại bỏ số thập phân như 1.1, Task 1.1 và tịnh tiến số thứ tự nếu tên task có gắn số
                let rawName = String(t.name || t.task_title || `Công việc ${idx + 1}`).trim();
                let cleanName = rawName;
                const taskPrefixMatch = rawName.match(/^task\s*(?:\d+(?:\.\d+)?)(.*)$/i);
                if (taskPrefixMatch) {
                    const remainder = (taskPrefixMatch[1] || "").trim();
                    if (!remainder) {
                        cleanName = `Task ${idx + 1}`;
                    } else if (remainder.startsWith("(") && remainder.endsWith(")")) {
                        cleanName = `Task ${idx + 1} ${remainder}`;
                    } else if (/^[:\.\-]\s*/.test(remainder)) {
                        const stripped = remainder.replace(/^[:\.\-]\s*/, "").trim();
                        cleanName = stripped || `Task ${idx + 1}`;
                    } else {
                        cleanName = `Task ${idx + 1} ${remainder}`;
                    }
                } else {
                    const strippedDecimal = rawName.replace(/^\d+\.\d+[:\.\-]?\s*/, "").trim();
                    cleanName = strippedDecimal || rawName;
                }

                const rawRoles = Array.isArray(t.roles) ? t.roles : (t.roles ? String(t.roles).split(/[;,]/).map(s => s.trim()) : []);
                let cleanRoles = rawRoles
                    .map(r => String(r).trim())
                    .filter(r => r && !/^(manager|quản lý|quan ly|leader|admin|marketing)$/i.test(r));
                if (!cleanRoles.length) {
                    cleanRoles = ["content"];
                }

                return {
                    id: targetId,
                    task_seq: idx + 1,
                    name: cleanName,
                    duration: Number(t.duration) || (t.duration?.endsWith?.("d") ? parseFloat(t.duration) * 24 : 4),
                    effort: t.effort ? Number(t.effort) : null,
                    roles_required: cleanRoles,
                    depends_on: uniqueDeps,
                    complexity: Number(t.complexity) || 2,
                    start: t.start || (t.is_live ? "event" : ""),
                    is_live: Boolean(t.is_live || t.start === "event"),
                    on_air: t.on_air ? new Date(t.on_air) : null,
                    flags: []
                };
            });

            // 1. Kiểm tra vòng lặp
            const depCheck = this.checkDependency(tasks);
            if (!depCheck.ok) {
                return {
                    ok: false,
                    error: `Lỗi phụ thuộc trong các công việc: ${depCheck.problems.join("; ")}`
                };
            }

            // 2. Tính On-Air & Deadlines
            this.computeDeadlinesAndOnAir(tasks, planStart, eventStart, eventEnd);

            // 3. Phân công Greedy
            this.assignMembers(tasks, members);

            // 4. Tính toán CPM Timeline
            const cpm = this.computeCPM(tasks, planStart, eventStart);

            return {
                ok: true,
                event: {
                    ...eventData,
                    plan_start: planStart,
                    event_start: eventStart,
                    event_end: eventEnd
                },
                tasks,
                cpm,
                members
            };
        }

        /**
         * Lưu toàn bộ kế hoạch vào cơ sở dữ liệu Supabase
         */
        async savePlanToSupabase(plan) {
            const client = window.supabaseClient;
            if (!client) {
                throw new Error("Không tìm thấy kết nối Supabase. Vui lòng kiểm tra lại cấu hình.");
            }

            const { event, tasks } = plan;
            const { data: { user }, error: userError } = await client.auth.getUser();
            if (userError) throw userError;
            if (!user) throw new Error("Vui lòng đăng nhập để lưu sự kiện.");
            const workspace = await window.ensurePersonalWorkspace(user);

            // 1. Xác định hoặc tạo sự kiện trên Supabase
            let targetEventId = event.event_id || null;
            const onAirDates = tasks.map(t => t.on_air ? t.on_air.toISOString().split("T")[0] : null).filter(Boolean);
            const firstOnAir = onAirDates.length ? onAirDates.sort()[0] : new Date(event.event_start).toISOString().split("T")[0];
            const lastOnAir = onAirDates.length ? onAirDates.sort().slice(-1)[0] : new Date(event.event_end).toISOString().split("T")[0];

            const eventPayload = {
                event_label: event.event_label || "Sự kiện mới",
                event_category: event.event_category || "event",
                category_note: event.category_note || event.description || "Lập kế hoạch tự động bởi AI Assistant",
                n_tasks: tasks.length,
                first_on_air_date: firstOnAir,
                last_on_air_date: lastOnAir,
                workspace_id: workspace.workspace_id,
                status: event.status || "draft"
            };

            if (!targetEventId) {
                // Tạo sự kiện mới: không dùng .select() khi INSERT vì trigger sinh EVT_ và RLS RETURNING
                const { error: createEventError } = await client
                    .from("events")
                    .insert({ ...eventPayload, is_completed: false });
                if (createEventError) {
                    throw new Error(`Không thể tạo sự kiện mới trên Supabase: ${createEventError.message}`);
                }
                const { data: createdEvents, error: fetchEventError } = await client
                    .from("events")
                    .select("event_id")
                    .eq("workspace_id", workspace.workspace_id)
                    .eq("event_label", eventPayload.event_label)
                    .order("event_id", { ascending: false })
                    .limit(1);
                if (fetchEventError || !createdEvents?.length) {
                    throw new Error("Đã tạo sự kiện nhưng không lấy được mã sự kiện mới.");
                }
                targetEventId = createdEvents[0].event_id;
            } else {
                const { error: eventError } = await client
                    .from("events")
                    .update({
                        event_label: eventPayload.event_label,
                        category_note: eventPayload.category_note,
                        n_tasks: eventPayload.n_tasks,
                        first_on_air_date: firstOnAir,
                        last_on_air_date: lastOnAir
                    })
                    .eq("event_id", targetEventId);

                if (eventError) {
                    console.warn("[TimelineEngine] Không thể cập nhật thông tin sự kiện (có thể do quyền RLS):", eventError);
                }
            }

            // 3. Tìm số task_no cao nhất hiện có
            const { data: latestTask } = await client
                .from("tasks")
                .select("task_no")
                .order("task_no", { ascending: false })
                .limit(1);

            let nextTaskNo = 154;
            if (latestTask && latestTask.length && latestTask[0].task_no) {
                nextTaskNo = latestTask[0].task_no + 1;
            }

            // 4. Lưu từng task vào bảng tasks
            const taskInserts = [];
            const taskIdByReference = new Map(tasks.map((task, index) => [
                String(task.id),
                `T${String(nextTaskNo + index).padStart(3, "0")}`
            ]));

            tasks.forEach((t, i) => {
                const currentNo = nextTaskNo + i;
                const taskId = `T${String(currentNo).padStart(3, "0")}`;
                t.db_task_id = taskId;
                t.db_task_no = currentNo;

                const onAirIso = t.on_air ? t.on_air.toISOString() : null;
                const deadlineIso = t.deadline ? t.deadline.toISOString() : null;

                const onAirDate = onAirIso ? onAirIso.split("T")[0] : null;
                const onAirTime = onAirIso ? onAirIso.split("T")[1].slice(0, 8) : null;
                const deadlineDate = deadlineIso ? deadlineIso.split("T")[0] : onAirDate;
                const deadlineTime = deadlineIso ? deadlineIso.split("T")[1].slice(0, 8) : onAirTime;

                const roleName = this.normalizeTaskRole(t.roles_required);
                let taskType = "Product";
                const lowerRole = roleName.toLowerCase();
                if (lowerRole.includes("content")) taskType = "OnPage";
                else if (lowerRole.includes("photo") || lowerRole.includes("video") || lowerRole.includes("edit")) taskType = "Media";

                taskInserts.push({
                    task_id: taskId,
                    task_no: currentNo,
                    event_id: targetEventId,
                    task_title: t.name,
                    task_type: taskType,
                    submission_label: `${i + 1}. ${t.name}`,
                    description: `Độ phức tạp: ${t.complexity || 2}/3. Thời lượng: ${t.duration}h. Phụ thuộc: ${(t.depends_on || []).map(id => taskIdByReference.get(String(id)) || id).join(", ") || "Không"}.`,
                    on_air_date: onAirDate,
                    on_air_time: onAirTime,
                    on_air_at: onAirIso,
                    package_deadline_date: deadlineDate,
                    package_deadline_time: deadlineTime,
                    package_deadline_at: deadlineIso,
                    is_cancelled: false,
                    post_done: false,
                    status: "not_started",
                    progress: 0
                });
            });

            // 5. Lưu tasks vào Supabase và lấy về các bản ghi thực tế (chứa mã task_id được trigger database sinh)
            const { data: insertedTasks, error: tasksError } = await client
                .from("tasks")
                .insert(taskInserts)
                .select("task_id, task_no, task_title");

            if (tasksError) {
                console.error("[TimelineEngine] Lỗi lưu tasks vào Supabase:", tasksError);
                throw new Error(`Lỗi khi lưu danh sách công việc vào Supabase: ${tasksError.message}`);
            }

            let dbTasks = insertedTasks;
            if (!dbTasks || !dbTasks.length) {
                const { data: fetchedTasks } = await client
                    .from("tasks")
                    .select("task_id, task_no, task_title")
                    .eq("event_id", targetEventId)
                    .gte("task_no", nextTaskNo)
                    .order("task_no", { ascending: true });
                dbTasks = fetchedTasks || [];
            }

            // 6. Xây dựng danh sách phân công với task_id chuẩn xác từ database
            const assignmentInserts = [];
            (dbTasks || []).forEach((dbTask, i) => {
                const t = tasks.find(item => item.db_task_no === dbTask.task_no) || tasks[i];
                if (!t) return;
                t.db_task_id = dbTask.task_id;

                const roleName = this.normalizeTaskRole(t.roles_required);

                assignmentInserts.push({
                    task_id: dbTask.task_id,
                    role: roleName,
                    member_id: t.assignee || null,
                    assignment_state: t.assignee ? "assigned" : "unassigned",
                    is_done: false
                });
            });

            if (assignmentInserts.length) {
                const { error: assignError } = await client.from("task_assignments").insert(assignmentInserts);
                if (assignError) {
                    console.error("[TimelineEngine] Lỗi lưu phân công vào Supabase:", assignError);
                    throw new Error(`Lỗi khi lưu phân công người phụ trách vào Supabase: ${assignError.message}`);
                }
            }

            return {
                ok: true,
                event_id: targetEventId,
                event_label: eventPayload.event_label,
                task_count: tasks.length,
                tasks: dbTasks?.length ? dbTasks : taskInserts
            };
        }

        /**
         * Trích xuất và giải mã khối timeline_data từ phản hồi của AI
         */
        async parseTimelineFromAI(messageContent) {
            if (!messageContent || typeof messageContent !== "string") return null;
            const match = messageContent.match(/```timeline_data\s*([\s\S]*?)\s*```/);
            if (!match) return null;
            try {
                const parsed = JSON.parse(match[1]);
                if (parsed.tasks && parsed.tasks.length >= 1) {
                    const planResult = await this.planTimeline(parsed, parsed.tasks);
                    if (planResult.ok) return planResult;
                }
            } catch (err) {
                console.warn("[TimelineEngine] Lỗi phân tích timeline_data:", err);
            }
            return null;
        }
    }

    window.TimelineEngine = new TimelineEngine();
})();
