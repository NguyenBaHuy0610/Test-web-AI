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
    const VN_TZ = "Asia/Ho_Chi_Minh";
    const HOUR_MS = 3600000;
    const HORIZON_DAYS = 400;             // tìm giờ rảnh tối đa chừng này ngày
    const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

    /** Đẩy hạn SỚM HƠN vào khung giờ làm việc 07:00-22:00 (giờ VN), giống to_work_window() bên Python.
     * Trước 07:00 -> 22:00 hôm trước, sau 22:00 -> 22:00 hôm đó. */
    function toWorkWindow(ms) {
        const vnMidnight = Math.floor((ms + 7 * HOUR_MS) / 86400000) * 86400000 - 7 * HOUR_MS;
        const endToday = vnMidnight + 22 * HOUR_MS;
        if (ms < vnMidnight + 7 * HOUR_MS) return endToday - 86400000;
        if (ms > endToday) return endToday;
        return ms;
    }

    /** Các khoảng rảnh [a, b) (ms) theo thứ tự thời gian từ t0; schedule = {Monday: [[8,12],...]} theo giờ VN. */
    function* freeWindows(schedule, t0) {
        if (!schedule) { yield [t0, t0 + HORIZON_DAYS * 86400000]; return; }
        const day0 = Math.floor((t0 + 7 * HOUR_MS) / 86400000) * 86400000 - 7 * HOUR_MS;   // 00:00 VN của ngày chứa t0
        for (let i = 0; i < HORIZON_DAYS; i++) {
            const d = day0 + i * 86400000;
            const wins = (schedule[WEEKDAYS[new Date(d + 7 * HOUR_MS).getUTCDay()]] || []).slice().sort((x, y) => x[0] - y[0]);
            for (const [s0, e0] of wins) {
                const a = Math.max(d + s0 * HOUR_MS, t0), b = d + e0 * HOUR_MS;
                if (b > a) yield [a, b];
            }
        }
    }

    /** Phần của [a, b) chưa bị chiếm bởi các đoạn trong used (đã sắp theo thời gian, không chồng nhau). */
    function freeParts(a, b, used) {
        const out = [];
        let cur = a;
        for (const [x, y] of used) {
            if (y <= cur) continue;
            if (x >= b) break;
            if (x > cur) out.push([cur, x]);
            cur = Math.max(cur, y);
        }
        if (cur < b) out.push([cur, b]);
        return out;
    }

    /** Rót `hours` giờ công vào giờ rảnh còn trống kể từ t0. Trả về mảng đoạn đã dùng, hoặc null nếu không đủ. */
    function allocateHours(schedule, used, t0, hours) {
        if (hours <= EPS) return [];
        let remaining = hours;
        const segs = [];
        for (const [a, b] of freeWindows(schedule, t0)) {
            for (const [fa, fb] of freeParts(a, b, used)) {
                const take = Math.min(remaining, (fb - fa) / HOUR_MS);
                segs.push([fa, fa + take * HOUR_MS]);
                remaining -= take;
                if (remaining <= EPS) return segs;
            }
        }
        return null;
    }

    /** Chuỗi không có múi giờ ("2026-12-15 09:00:00") được hiểu là giờ Việt Nam, không phụ thuộc máy người dùng. */
    function parseVN(value) {
        if (value instanceof Date) return value;
        if (typeof value === "string") {
            const m = value.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::(\d{2}))?)?$/);
            if (m) return new Date(`${m[1]}T${m[2] || "00:00"}:${m[3] || "00"}+07:00`);
        }
        return new Date(value);
    }

    /** Tách ngày (YYYY-MM-DD) và giờ (HH:MM:SS) theo giờ Việt Nam, dùng khi lưu vào các cột date/time. */
    function vnParts(date) {
        const parts = Object.fromEntries(
            new Intl.DateTimeFormat("en-CA", {
                timeZone: VN_TZ, hourCycle: "h23",
                year: "numeric", month: "2-digit", day: "2-digit",
                hour: "2-digit", minute: "2-digit", second: "2-digit"
            }).formatToParts(date).map(x => [x.type, x.value])
        );
        return {
            date: `${parts.year}-${parts.month}-${parts.day}`,
            time: `${parts.hour}:${parts.minute}:${parts.second}`
        };
    }

    /** 00:00 giờ VN của ngày chứa ms. */
    function vnMidnight(ms) {
        return Math.floor((ms + 7 * HOUR_MS) / 86400000) * 86400000 - 7 * HOUR_MS;
    }

    /**
     * Khoảng thời gian cho phép của kế hoạch: từ 07:00 ngày bắt đầu đến 22:00 ngày kết thúc (giờ VN).
     * Mọi on-air / deadline / feedback của task bắt buộc nằm trong khoảng này.
     */
    function buildWindow(startMs, endMs) {
        const lo = vnMidnight(startMs) + 7 * HOUR_MS;
        let hi = vnMidnight(endMs) + 22 * HOUR_MS;
        if (hi < lo) hi = lo;
        return { lo, hi };
    }

    const clampMs = (ms, lo, hi) => Math.min(Math.max(ms, lo), hi);

    /**
     * AI hay bịa năm cũ (vd 2024) khi người dùng chỉ nói "1/12". Nếu sự kiện kết thúc cách đây > 180 ngày
     * thì dời toàn bộ mốc thời gian lên đúng năm hiện tại (giữ nguyên ngày/tháng/giờ).
     */
    function yearShiftFor(eventEnd) {
        const nowYear = Number(vnParts(new Date()).date.slice(0, 4));
        const endYear = Number(vnParts(eventEnd).date.slice(0, 4));
        const stale = eventEnd.getTime() < Date.now() - 180 * 86400000;
        return stale && endYear < nowYear ? nowYear - endYear : 0;
    }

    function shiftYears(date, years) {
        if (!date || !years) return date;
        const { date: d, time } = vnParts(date);
        const [y, mo, da] = d.split("-");
        return parseVN(`${Number(y) + years}-${mo}-${da} ${time}`);
    }

    class TimelineEngine {
        constructor() {
            this.membersCache = null;
        }

        /**
         * Lấy danh sách thành viên kèm vai trò thực tế từ Supabase
         */
        async fetchMembersWithRoles(client, eventId) {
            if (!client) client = window.supabaseClient;
            this.membersLoadError = null;
            this.rosterLoadWarning = null;
            this.rosterApplied = false;
            if (!client) {
                this.membersLoadError = new Error("Chưa kết nối Supabase");
                return [];
            }

            try {
                // Chỉ lấy thành viên thuộc workspace hiện tại: policy RLS của
                // task_assignments yêu cầu member_workspace(member_id) =
                // my_workspace_id(), mà member_workspace() đọc
                // members.workspace_id (không đọc team_members). Workspace
                // hiện tại lấy từ dòng team_members của chính tài khoản
                // đang đăng nhập. Gán người ngoài workspace sẽ làm cả lệnh
                // lưu phân công lỗi (sự kiện EVT_6fdb951fd3, 11 task).
                // Tải kèm phân công thật để đếm tải công việc: cột
                // members.n_tasks_assigned không được duy trì (luôn 0) nên
                // trước đây planner cân tải như thể ai cũng đang rảnh.
                const [membersRes, rolesRes, teamRes, userRes, assignmentsRes] = await Promise.all([
                    client.from("members").select("member_id, member_label, n_tasks_assigned, is_active, workspace_id").eq("is_active", true),
                    client.from("member_roles").select("member_id, role, in_roster"),
                    client.from("team_members").select("user_id, workspace_id"),
                    client.auth.getUser(),
                    // Bọc riêng truy vấn đếm tải: nó chỉ là phần tăng
                    // cường, lỗi ở đây không được chặn việc tải thành viên.
                    Promise.resolve()
                        .then(() => client.from("task_assignments").select("member_id, is_done"))
                        .catch(error => ({ data: null, error }))
                ]);

                if (membersRes.error) throw membersRes.error;
                if (rolesRes.error) throw rolesRes.error;
                if (teamRes.error) throw teamRes.error;
                if (userRes.error) throw userRes.error;
                // Đếm tải lỗi thì quay về cột n_tasks_assigned như cũ,
                // không chặn việc lập timeline.
                const openLoads = assignmentsRes.error
                    ? null
                    : this.countOpenAssignments(assignmentsRes.data || []);

                const myUid = userRes.data && userRes.data.user ? String(userRes.data.user.id) : null;
                const myTeamRow = (teamRes.data || []).find(r => String(r.user_id) === myUid);
                const myWorkspace = myTeamRow ? String(myTeamRow.workspace_id) : null;
                if (!myWorkspace) throw new Error("Không xác định được workspace hiện tại");
                const members = (membersRes.data || []).filter(m => String(m.workspace_id) === myWorkspace);
                const rolesData = rolesRes.data || [];

                const roleMap = new Map();
                rolesData.forEach(r => {
                    const mid = String(r.member_id);
                    if (!roleMap.has(mid)) roleMap.set(mid, []);
                    if (r.role) roleMap.get(mid).push(r.role.toLowerCase());
                });

                const workspaceMembers = members.map(m => ({
                    id: String(m.member_id),
                    name: m.member_label || m.member_id,
                    roles: roleMap.get(String(m.member_id)) || [],
                    load: openLoads
                        ? (openLoads.get(String(m.member_id)) || 0)
                        : (Number(m.n_tasks_assigned) || 0)
                }));

                // Đa sự kiện bước 5 (đặc tả 3.5): sự kiện có roster
                // (event_members) thì ứng viên chỉ gồm thành viên của
                // đúng sự kiện đó, chức năng lấy từ function_group
                // (1 chức năng/sự kiện); tải vẫn đếm xuyên sự kiện từ
                // task_assignments như trên. Sự kiện cũ không có dòng
                // event_members nào giữ nguyên nguồn workspace (cầu nối
                // mục 1 đặc tả). Lỗi đọc roster không chặn lập timeline:
                // quay về nguồn workspace và ghi cảnh báo để dashboard
                // báo cho Leader biết đang chia việc theo danh sách cũ.
                if (!eventId) return workspaceMembers;
                let rosterRes;
                try {
                    rosterRes = await client
                        .from("event_members")
                        .select("member_id, function_group")
                        .eq("event_id", eventId);
                } catch (rosterErr) {
                    rosterRes = { data: null, error: rosterErr };
                }
                if (rosterRes.error) {
                    console.warn("[TimelineEngine] Không đọc được roster sự kiện, dùng danh sách workspace:", rosterRes.error);
                    this.rosterLoadWarning = "Không đọc được danh sách thành viên của sự kiện — đang chia việc theo danh sách workspace như trước.";
                    return workspaceMembers;
                }
                const rosterRows = rosterRes.data || [];
                if (!rosterRows.length) return workspaceMembers;
                const functionByMember = new Map(
                    rosterRows.map(r => [String(r.member_id), String(r.function_group || "").toLowerCase()])
                );
                this.rosterApplied = true;
                // Chỉ giữ thành viên có trong workspaceMembers (đang hoạt
                // động, cùng workspace): dòng roster trỏ tới người ngoài
                // danh sách này sẽ bị RLS chặn khi lưu phân công.
                return workspaceMembers
                    .filter(m => functionByMember.has(m.id))
                    .map(m => ({ ...m, roles: [functionByMember.get(m.id)] }));
            } catch (err) {
                // KHÔNG dùng danh sách thành viên mẫu giả: ID MEM_01... không tồn
                // tại trong bảng members nên lệnh chèn phân công sẽ lỗi khóa ngoại
                // trong im lặng (task 202-209, xem ASSIGNMENTS-MISSING-20261130).
                // Trả về rỗng để task hiện "Chưa có ứng viên phù hợp" và báo rõ
                // cho user thay vì gán tên giả.
                console.warn("[TimelineEngine] Lỗi tải thành viên từ Supabase, không gán người phụ trách:", err);
                this.membersLoadError = err;
                return [];
            }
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
        computeDeadlinesAndOnAir(tasks, planStart, eventStart, eventEnd, win, liveAnchorMs) {
            const PS = new Date(planStart).getTime();
            const EE0 = eventEnd ? new Date(eventEnd).getTime() : new Date(eventStart).getTime();
            // Khung bắt buộc: từ ngày bắt đầu sự kiện đến ngày kết thúc sự kiện
            const { lo: WLO, hi: WHI } = win || buildWindow(new Date(eventStart).getTime(), EE0);
            const ES = clampMs(new Date(eventStart).getTime(), WLO, WHI);
            const EE = clampMs(EE0, WLO, WHI);
            // Mốc on-air cho task live: ngày on-air chính của sự kiện (người dùng nhập khi tạo
            // sự kiện); không có thì lấy event_start như trước. Ép vào trong khung kế hoạch.
            const LIVE = liveAnchorMs ? clampMs(liveAnchorMs, WLO, WHI) : ES;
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

            // Task "sau sự kiện": phụ thuộc (trực tiếp hoặc gián tiếp) vào một việc live.
            // Chúng chỉ làm được sau khi việc live đó diễn ra, nên on-air = ngày kết thúc sự kiện.
            const afterEvent = new Set();
            const liveEnd = new Map();            // id việc live -> thời điểm kết thúc (ms)
            tasks.forEach(t => {
                if (t.start === "event" || t.is_live) liveEnd.set(t.id, (t.is_existing && t.on_air ? new Date(t.on_air).getTime() : LIVE) + (Number(t.duration) || 1) * 3600000);
            });
            const latestLiveEnd = new Map();      // id -> mốc việc live muộn nhất mà nó phụ thuộc
            topoOrder.forEach(id => {
                const t = byId.get(id);
                let latest = 0;
                (t.depends_on || []).forEach(d => {
                    if (!byId.has(d)) return;
                    if (liveEnd.has(d)) latest = Math.max(latest, liveEnd.get(d));
                    if (afterEvent.has(d)) latest = Math.max(latest, latestLiveEnd.get(d) || 0);
                });
                if (latest > 0 && !liveEnd.has(id)) {
                    afterEvent.add(id);
                    latestLiveEnd.set(id, latest);
                }
            });

            // 1. Việc live (start == 'event') gán on_air = ngày on-air chính của sự kiện (LIVE)
            tasks.forEach(t => {
                t.flags = t.flags || [];
                if (t.is_existing) return;      // task đã có: giữ nguyên on-air / deadline trong DB
                if (t.start === "event" || t.is_live) {
                    t.is_live = true;
                    t.on_air = new Date(LIVE);
                    t.deadline = null;
                    t.feedback_due = null;
                    if (!t.flags.includes("LIVE")) t.flags.push("LIVE");
                }
            });

            // 2. Suy ngược on-air cho các việc trước sự kiện
            [...topoOrder].reverse().forEach(tid => {
                const t = byId.get(tid);
                if (t.is_live || t.is_existing) return;

                let onAirTime = t.on_air ? new Date(t.on_air).getTime() : ES;
                if (!t.on_air) {
                    if (afterEvent.has(tid)) onAirTime = Math.max(EE, latestLiveEnd.get(tid));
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

                // Ép on-air nằm trong khung sự kiện (AI có thể sinh on_air trước ngày bắt đầu / sau ngày kết thúc)
                const onAirClamped = clampMs(onAirTime, WLO, WHI);
                if (onAirClamped !== onAirTime) {
                    onAirTime = onAirClamped;
                    t.on_air = new Date(onAirTime);
                    if (!t.flags.includes("WINDOW_CLAMPED")) t.flags.push("WINDOW_CLAMPED");
                }

                // 3. Tính hạn nộp nháp (draft deadline) và feedback
                const complexity = Math.min(Math.max(Number(t.complexity) || 2, 1), 3);
                const draftDaysBefore = complexity >= 3 ? 2 : 1;
                const rawDraftMs = toWorkWindow(onAirTime - draftDaysBefore * 24 * 3600 * 1000);
                // Deadline không được trước ngày bắt đầu và không được sau on-air
                const draftMs = clampMs(rawDraftMs, WLO, onAirTime);
                if (draftMs !== rawDraftMs && !t.flags.includes("WINDOW_CLAMPED")) t.flags.push("WINDOW_CLAMPED");
                t.deadline = new Date(draftMs);

                const gapHours = ONAIR_GAP_HOURS[complexity] || 9;
                t.feedback_due = new Date(clampMs(toWorkWindow(onAirTime - gapHours * 3600 * 1000), WLO, onAirTime));

                if (rawDraftMs <= Math.max(PS, WLO)) {
                    if (!t.flags.includes("INFEASIBLE")) t.flags.push("INFEASIBLE");
                } else if ((draftMs - PS) / 3600000 < (t.duration || 1)) {
                    if (!t.flags.includes("COMPRESSED")) t.flags.push("COMPRESSED");
                }

                // Task sau sự kiện mà hạn nộp rơi trước lúc việc live kết thúc + thời lượng: không thể kịp
                if (afterEvent.has(tid) && draftMs < latestLiveEnd.get(tid) + (t.duration || 1) * 3600000) {
                    if (!t.flags.includes("BEFORE_PARENT")) t.flags.push("BEFORE_PARENT");
                }
            });
        }

        /**
         * Timeline theo giờ rảnh của người làm (list scheduling): mỗi người chỉ làm trong khung giờ rảnh
         * (member.schedule, tùy chọn) và không làm hai việc cùng lúc. Task xong khi đủ thời lượng VÀ người được giao
         * đã làm hết giờ công (effort, mặc định = duration). Giống compute_resource_timeline bên Python.
         * Đơn vị trả về: giờ tính từ planStart.
         */
        computeResourceTimeline(tasks, members, planStart, cpm) {
            const PS = new Date(planStart).getTime();
            const byId = new Map(tasks.map(t => [t.id, t]));
            const mem = new Map(members.map(m => [m.id, m]));
            const used = new Map();
            const usedOf = id => { if (!used.has(id)) used.set(id, []); return used.get(id); };
            const insertSeg = (arr, seg) => {
                let i = 0;
                while (i < arr.length && arr[i][0] < seg[0]) i++;
                arr.splice(i, 0, seg);
            };
            const hoursFromStart = ms => (ms - PS) / HOUR_MS;
            const peopleOf = t => (t.assignee ? [t.assignee] : []);
            const sched = {};
            const warnings = [];

            const record = (id, ready, start, finish, segments) => {
                const t = byId.get(id), cf = cpm.schedule[id].EF, dur = Number(t.duration) || 0;
                sched[id] = {
                    ready, start, finish, cpmFinish: cf, delay: finish - cf,
                    resourceBound: finish > ready + dur + EPS, segments: segments || {}
                };
            };

            // 1) Việc giờ cố định (live): ghim vào lịch, người làm bị chiếm đúng khung giờ đó
            tasks.forEach(t => {
                if (t.is_live && t.on_air) {
                    const a = new Date(t.on_air).getTime(), dur = Number(t.duration) || 1;
                    const segs = {};
                    peopleOf(t).forEach(p => {
                        segs[p] = [[a, a + dur * HOUR_MS]];
                        insertSeg(usedOf(p), [a, a + dur * HOUR_MS]);
                    });
                    const s0 = hoursFromStart(a);
                    record(t.id, s0, s0, s0 + dur, segs);
                }
            });

            // 2) List scheduling: task đã sẵn sàng có LS nhỏ nhất (gấp nhất) được xếp trước
            let pending = tasks.filter(t => !sched[t.id]);
            while (pending.length) {
                const ready = pending.filter(t => (t.depends_on || []).every(d => !byId.has(d) || d === t.id || sched[d]));
                if (!ready.length) break;                              // vòng phụ thuộc: checkDependency đã chặn trước đó
                ready.sort((x, y) => (cpm.schedule[x.id].LS - cpm.schedule[y.id].LS) || (x.id < y.id ? -1 : 1));
                const t = ready[0];
                pending = pending.filter(x => x !== t);
                const readyH = Math.max(0, ...(t.depends_on || []).filter(d => sched[d] && d !== t.id).map(d => sched[d].finish));
                const dur = Number(t.duration) || 0;
                const work = t.effort != null ? Number(t.effort) : dur;
                let finish = readyH + dur;
                const picks = [];
                peopleOf(t).forEach(p => {
                    const m = mem.get(p);
                    const segs = allocateHours(m ? m.schedule : null, usedOf(p), PS + readyH * HOUR_MS, work);
                    if (segs === null) {
                        warnings.push(`${t.id}: ${p} không đủ giờ rảnh trong ${HORIZON_DAYS} ngày để làm ${work}h`);
                        return;
                    }
                    picks.push([p, segs]);
                    if (segs.length) finish = Math.max(finish, hoursFromStart(segs[segs.length - 1][1]));
                });
                const segments = {};
                picks.forEach(([p, segs]) => { segs.forEach(sg => insertSeg(usedOf(p), sg)); segments[p] = segs; });
                const starts = picks.filter(([, sg]) => sg.length).map(([, sg]) => hoursFromStart(sg[0][0]));
                record(t.id, readyH, starts.length ? Math.min(...starts) : readyH, finish, segments);
            }

            // 3) Trễ hạn nộp / chuẩn bị chưa xong khi sự kiện bắt đầu
            const late = [], hiddenLate = [];
            tasks.forEach(t => {
                const sc = sched[t.id];
                if (!sc) return;
                if (t.deadline && !t.is_live) {
                    const dl = hoursFromStart(new Date(t.deadline).getTime());
                    if (sc.finish > dl + EPS) {
                        late.push(t.id);
                        if (sc.cpmFinish <= dl + EPS) {
                            hiddenLate.push(t.id);
                            warnings.push(`Trễ hạn ${t.id} dù CPM báo kịp: người làm không đủ giờ rảnh, xong lúc ${sc.finish.toFixed(1)}h, hạn nộp lúc ${dl.toFixed(1)}h`);
                        } else {
                            warnings.push(`Trễ hạn ${t.id}: xong lúc ${sc.finish.toFixed(1)}h, hạn nộp lúc ${dl.toFixed(1)}h`);
                        }
                    }
                }
                if (t.is_live) {
                    (t.depends_on || []).forEach(d => {
                        if (sched[d] && sched[d].finish > sc.start + EPS) {
                            warnings.push(`Không kịp ${t.id}: việc chuẩn bị ${d} xong lúc ${sched[d].finish.toFixed(1)}h, sự kiện bắt đầu lúc ${sc.start.toFixed(1)}h`);
                        }
                    });
                }
            });
            const totalHours = Math.max(0, ...Object.values(sched).map(x => x.finish));
            return {
                schedule: sched, totalHours, cpmTotalHours: cpm.totalHours, delayHours: totalHours - cpm.totalHours,
                late: late.sort(), hiddenLate: hiddenLate.sort(), warnings
            };
        }

        /**
         * Gắn cờ ON_AIR_CONFLICT cho task cha có on-air muộn hơn lúc task con cần bắt đầu
         * (on-air do AI sinh có thể mâu thuẫn với thứ tự phụ thuộc). Giống check_on_air_consistency bên Python.
         */
        checkOnAirConsistency(tasks) {
            const byId = new Map(tasks.map(t => [t.id, t]));
            const problems = [];
            tasks.forEach(c => {
                if (c.is_live || !c.on_air) return;
                const complexity = Math.min(Math.max(Number(c.complexity) || 2, 1), 3);
                const need = new Date(c.on_air).getTime() - (complexity >= 3 ? 2 : 1) * 86400000 - (Number(c.duration) || 1) * 3600000;
                (c.depends_on || []).forEach(pid => {
                    const p = byId.get(pid);
                    if (!p || !p.on_air || p.is_live) return;
                    if (new Date(p.on_air).getTime() > need + 1000) {
                        if (!p.flags.includes("ON_AIR_CONFLICT")) p.flags.push("ON_AIR_CONFLICT");
                        problems.push(`${pid}: on-air muộn hơn lúc ${c.id} cần bắt đầu`);
                    }
                });
            });
            return problems;
        }

        /**
         * Phân công công việc (Greedy Heuristic: MRV - task hiếm xếp trước)
         */
        /**
         * Đếm số phân công đang mở của từng thành viên từ task_assignments
         * (chỉ người phụ trách chính, chưa hoàn thành). Người dự phòng
         * không tính vào tải. Trả về Map member_id -> số việc đang mở.
         */
        countOpenAssignments(rows) {
            const counts = new Map();
            (rows || []).forEach(row => {
                if (!row || row.member_id == null) return;
                if (row.is_done === true) return;
                const id = String(row.member_id);
                counts.set(id, (counts.get(id) || 0) + 1);
            });
            return counts;
        }

        assignMembers(tasks, members) {
            const roleNormalization = {
                content: "content_writer",
                content_writer: "content_writer",
                design: "designer",
                designer: "designer",
                photo: "photographer",
                photographer: "photographer",
                video: "editor",
                editor: "editor",
                edit: "editor"
            };

            const memberLoads = new Map(members.map(m => [m.id, m.load || 0]));

            const isEligible = (m, t) => {
                if (!t.roles_required || !t.roles_required.length) return true;
                const required = t.roles_required.map(r => roleNormalization[r.toLowerCase()] || r.toLowerCase());
                const mRoles = (m.roles || []).map(r => roleNormalization[r.toLowerCase()] || r.toLowerCase());
                return required.some(r => mRoles.includes(r));
            };

            const depRes = this.checkDependency(tasks);
            const layers = depRes.layers;

            layers.forEach(layer => {
                const pending = layer.map(id => tasks.find(t => t.id === id)).filter(t => t && !t.is_existing);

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
                    const eventOffsetHours = Math.max(((t.is_existing && t.on_air ? new Date(t.on_air).getTime() : ES_TIME) - PS) / 3600000, 0);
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
        async planTimeline(eventData, rawTasks) {  // rawTasks được gán lại khi sửa năm
            if ((!rawTasks || rawTasks.length < 1) && eventData.mode !== "view") {
                throw new Error("Cần có ít nhất 1 công việc (task) để bắt đầu tạo timeline.");
            }
            rawTasks = rawTasks || [];

            const client = window.supabaseClient;
            const members = await this.fetchMembersWithRoles(client, eventData.event_id || null);

            let planStart = eventData.plan_start ? parseVN(eventData.plan_start) : new Date();
            let eventStart = eventData.event_start ? parseVN(eventData.event_start) : new Date(Date.now() + 7 * 86400000);
            let eventEnd = eventData.event_end ? parseVN(eventData.event_end) : new Date(eventStart.getTime() + 12 * 3600000);

            // Sửa năm cũ do AI bịa (vd 2024 thay vì năm hiện tại) cho mọi mốc thời gian
            const yShift = yearShiftFor(eventEnd);
            if (yShift) {
                planStart = shiftYears(planStart, yShift);
                eventStart = shiftYears(eventStart, yShift);
                eventEnd = shiftYears(eventEnd, yShift);
                rawTasks = rawTasks.map(t => t.on_air ? { ...t, on_air: shiftYears(parseVN(t.on_air), yShift) } : t);
            }
            // Kế hoạch chỉ chạy trong khung [ngày bắt đầu, ngày kết thúc] của sự kiện
            // Khung kế hoạch = khoảng ngày của sự kiện đã đặt trong hệ thống (vd 09/11 - 03/12).
            // Ngày diễn ra thật (event_start/event_end, vd tập huấn 28-29/11) chỉ là một phần nằm trong khung đó.
            // Nếu sự kiện chưa có khoảng ngày thì mới lấy theo event_start/event_end của AI.
            const dbStart = eventData.window_start ? parseVN(`${eventData.window_start} 00:00:00`) : null;
            const dbEnd = eventData.window_end ? parseVN(`${eventData.window_end} 00:00:00`) : null;
            const hasDbWindow = dbStart && dbEnd && !isNaN(dbStart) && !isNaN(dbEnd) && dbEnd >= dbStart;
            const win = hasDbWindow
                ? buildWindow(dbStart.getTime(), dbEnd.getTime())
                : buildWindow(eventStart.getTime(), eventEnd.getTime());
            if (planStart.getTime() < win.lo) planStart = new Date(win.lo);

            // Chế độ THÊM TASK / XEM LẠI: gộp task đã có trong DB + task mới thành MỘT timeline hoàn chỉnh
            const isView = eventData.mode === "view";
            const isAdd = (eventData.mode === "add" || isView) && Boolean(eventData.event_id);
            let existing = [];
            let assignRows = [];
            const addWarnings = [];
            if (isAdd && client) {
                const { data: exData, error: exErr } = await client
                    .from("tasks")
                    .select("task_id, task_no, task_title, on_air_at, on_air_date, package_deadline_at, description")
                    .eq("event_id", eventData.event_id)
                    .neq("is_cancelled", true);
                if (exErr) console.warn("[TimelineEngine] Không tải được task hiện có:", exErr);
                existing = exData || [];
                if (existing.length) {
                    const { data: asData } = await client
                        .from("task_assignments")
                        .select("task_id, member_id, assignment_state")
                        .in("task_id", existing.map(x => x.task_id));
                    assignRows = asData || [];
                }
            }
            const existingById = new Map(existing.map(x => [String(x.task_id), x]));

            // Mã T1..Tn mà AI nhìn thấy trong dữ liệu (xếp theo on-air hiện có) -> mã hệ thống trong DB
            const onAirOf = x => (x.on_air_at ? new Date(x.on_air_at).getTime() : Infinity);
            const existingSorted = [...existing].sort((x, y) =>
                onAirOf(x) === onAirOf(y) ? (x.task_no || 0) - (y.task_no || 0) : (onAirOf(x) < onAirOf(y) ? -1 : 1));
            const codeToDbId = new Map(existingSorted.map((x, i) => [`T${i + 1}`, String(x.task_id)]));

            // Task đã có: giữ nguyên on-air, deadline, người phụ trách từ DB
            const memberNameById = new Map(members.map(m => [String(m.id), m.name]));
            const existingTasks = existing.map(x => {
                const desc = x.description || "";
                const dur = Number((desc.match(/Thời lượng:\s*([\d.]+)h/) || [])[1]) || 4;
                const cx = Number((desc.match(/Độ phức tạp:\s*(\d)/) || [])[1]) || 2;
                const depText = (desc.match(/Phụ thuộc:\s*([^.]*)\./) || [])[1] || "";
                const deps = depText.split(",").map(v => v.trim()).filter(v => existingById.has(v));
                const onAir = x.on_air_at ? new Date(x.on_air_at) : null;
                const dl = x.package_deadline_at ? new Date(x.package_deadline_at) : null;
                const live = Boolean(onAir && dl && onAir.getTime() === dl.getTime());   // việc live lưu deadline = on-air
                const as = assignRows.find(a => a.task_id === x.task_id && a.assignment_state === "assigned" && a.member_id);
                return {
                    id: String(x.task_id), name: x.task_title || String(x.task_id), duration: dur, effort: null,
                    roles_required: [], depends_on: deps, complexity: cx,
                    start: live ? "event" : "creation", is_live: live,
                    on_air: onAir, deadline: live ? null : dl, feedback_due: null,
                    flags: live ? ["LIVE"] : [], is_existing: true,
                    assignee: as ? String(as.member_id) : null,
                    assignee_name: as ? (memberNameById.get(String(as.member_id)) || String(as.member_id)) : null,
                    backup: null, backup_name: null
                };
            });

            // Chuẩn hóa danh sách task mới
            let newTasks = rawTasks.map((t, idx) => ({
                id: t.id || `N${idx + 1}`,
                name: t.name || t.task_title || `Công việc ${idx + 1}`,
                duration: Number(t.duration) || (t.duration?.endsWith?.("d") ? parseFloat(t.duration) * 24 : 4),
                effort: t.effort ? Number(t.effort) : null,
                roles_required: Array.isArray(t.roles) ? t.roles : (t.roles ? String(t.roles).split(/[;,]/).map(s => s.trim()) : []),
                depends_on: Array.isArray(t.depends_on) ? t.depends_on : (t.depends_on ? String(t.depends_on).split(/[;,]/).map(s => s.trim()) : []),
                complexity: Number(t.complexity) || 2,
                start: t.start || (t.is_live ? "event" : ""),
                is_live: Boolean(t.is_live || t.start === "event"),
                on_air: t.on_air ? parseVN(t.on_air) : null,
                flags: [],
                is_existing: false
            }));

            // Lọc task không thuộc ban Multimedia (TaskFilter: TF-IDF + LR).
            // Chỉ lọc task MỚI (task đã có trong DB giữ nguyên); bỏ task có
            // P(Multimedia) < 0.1 và báo cho người dùng danh sách đã bỏ.
            // Nếu bộ lọc chưa sẵn sàng (thiếu file model) thì giữ lại toàn bộ.
            let filteredOut = [];
            if (window.TaskFilter && typeof window.TaskFilter.filterTasks === "function") {
                if (window.TaskFilter.isReady()) {
                    const res = window.TaskFilter.filterTasks(newTasks);
                    if (res.removed.length) {
                        filteredOut = res.removed.map(r => ({ name: r.task.name, score: r.score }));
                        newTasks = res.kept;
                    }
                } else {
                    console.warn("[TimelineEngine] TaskFilter chưa sẵn sàng (thiếu file task-filter-model.js), bỏ qua bước lọc.");
                }
            }

            if (isAdd) {
                newTasks.forEach(t => { if (existingById.has(String(t.id))) t.id = `${t.id}_new`; });
                const newIds = new Set(newTasks.map(t => String(t.id)));
                newTasks.forEach(t => {
                    // phụ thuộc: mã hệ thống (T012), mã T trong danh sách (T3) hoặc id task mới; không tồn tại thì bỏ + cảnh báo
                    t.depends_on = (t.depends_on || []).map(d => String(d).trim()).filter(Boolean).map(d => {
                        if (existingById.has(d) || newIds.has(d)) return d;
                        if (codeToDbId.has(d.toUpperCase())) return codeToDbId.get(d.toUpperCase());
                        addWarnings.push(`${t.name}: bỏ phụ thuộc "${d}" vì không tồn tại trong sự kiện`);
                        return null;
                    }).filter(Boolean);
                    // on-air phải muộn hơn task cha đã có ít nhất 1 ngày (2 ngày nếu complexity = 3) + thời lượng
                    const gapMs = (t.complexity >= 3 ? 2 : 1) * 86400000 + (Number(t.duration) || 1) * HOUR_MS;
                    const lb = Math.max(0, ...t.depends_on
                        .filter(d => existingById.has(d))
                        .map(d => { const x = existingById.get(d); return x.on_air_at ? new Date(x.on_air_at).getTime() + gapMs : 0; }));
                    if (lb > 0 && !t.is_live && (!t.on_air || t.on_air.getTime() < lb)) t.on_air = new Date(lb);
                });
            }
            const tasks = isAdd ? [...existingTasks, ...newTasks] : newTasks;
            if (!tasks.length) {
                const names = filteredOut.map(f => `"${f.name}"`).join(", ");
                return {
                    ok: false,
                    error: filteredOut.length
                        ? `Đã lọc bỏ toàn bộ ${filteredOut.length} công việc vì không thuộc ban Multimedia (điểm < 0.1): ${names}. Không còn công việc nào để lập timeline.`
                        : "Sự kiện này chưa có công việc nào để hiển thị."
                };
            }
            // Thêm task mà tất cả task mới đều bị lọc: chỉ còn task đã có -> hiển thị
            // dạng xem (không có nút Lưu vì không có gì mới để lưu).
            const allNewFiltered = Boolean(isAdd && rawTasks.length > 0 && newTasks.length === 0 && existing.length > 0);

            // 1. Kiểm tra vòng lặp
            const depCheck = this.checkDependency(tasks);
            if (!depCheck.ok) {
                return {
                    ok: false,
                    error: `Lỗi phụ thuộc trong các công việc: ${depCheck.problems.join("; ")}`
                };
            }

            // 2. Tính On-Air & Deadlines
            // Ngày on-air chính của sự kiện (người dùng nhập khi tạo sự kiện, dạng YYYY-MM-DD):
            // task live (chụp hình...) neo theo ngày này lúc 09:00; không có thì lấy event_start.
            let liveAnchorMs = null;
            if (eventData.event_on_air_date) {
                const anchor = parseVN(`${eventData.event_on_air_date} 09:00:00`);
                if (anchor && !isNaN(anchor)) liveAnchorMs = anchor.getTime();
            }
            this.computeDeadlinesAndOnAir(tasks, planStart, eventStart, eventEnd, win, liveAnchorMs);
            const onAirProblems = this.checkOnAirConsistency(tasks);

            // Hạn feedback của task đã có (DB không lưu cột này nên tính lại)
            tasks.filter(t => t.is_existing && !t.is_live && t.on_air).forEach(t => {
                const gap = ONAIR_GAP_HOURS[Math.min(Math.max(Number(t.complexity) || 2, 1), 3)] || 9;
                t.feedback_due = new Date(toWorkWindow(new Date(t.on_air).getTime() - gap * HOUR_MS));
            });

            // 3. Phân công Greedy (task đã có giữ nguyên người phụ trách)
            this.assignMembers(tasks, members);

            // Mốc 0 của CPM phải không muộn hơn mọi mốc của task đã có
            let cpmStart = planStart;
            if (isAdd) {
                const times = tasks.filter(t => t.is_existing).flatMap(t => [t.on_air, t.deadline])
                    .filter(Boolean).map(d => new Date(d).getTime());
                if (times.length) cpmStart = new Date(Math.min(planStart.getTime(), ...times));
            }

            // 4. Tính toán CPM Timeline
            const cpm = this.computeCPM(tasks, cpmStart, eventStart);

            // 5. Timeline theo giờ rảnh người làm (member.schedule tùy chọn)
            const resource = this.computeResourceTimeline(tasks, members, cpmStart, cpm);

            // Xếp toàn bộ task theo thứ tự thời gian (on-air, rồi tầng phụ thuộc, task cũ trước task mới) và đánh mã T1..Tn
            const layerOf = new Map();
            depCheck.layers.forEach((layer, i) => layer.forEach(id => layerOf.set(id, i)));
            const atOf = t => (t.on_air ? new Date(t.on_air).getTime() : Infinity);
            const sortedTasks = tasks.map((t, i) => ({ t, i })).sort((x, y) => {
                const ax = atOf(x.t), ay = atOf(y.t);
                if (ax !== ay) return ax < ay ? -1 : 1;
                const lx = layerOf.get(x.t.id) || 0, ly = layerOf.get(y.t.id) || 0;
                if (lx !== ly) return lx - ly;
                if (Boolean(x.t.is_existing) !== Boolean(y.t.is_existing)) return x.t.is_existing ? -1 : 1;
                return x.i - y.i;
            }).map(x => x.t);
            const codeById = {};
            sortedTasks.forEach((t, i) => { t.code = `T${i + 1}`; codeById[t.id] = t.code; });
            cpm.criticalPath.sort((x, y) => parseInt(codeById[x].slice(1), 10) - parseInt(codeById[y].slice(1), 10));

            const filterWarnings = filteredOut.length
                ? [`Đã lọc bỏ ${filteredOut.length} công việc không thuộc ban Multimedia (điểm < 0.1): ${filteredOut.map(f => `"${f.name}" (${Number(f.score).toFixed(2)})`).join(", ")}.`]
                : [];
            return {
                ok: true,
                mode: (isView || allNewFiltered) ? "view" : (isAdd ? "add" : "full"),
                codeById,
                window: { start: win.lo, end: win.hi },
                existing: existing.map(x => ({ task_id: x.task_id, on_air_date: x.on_air_date })),
                event: {
                    ...eventData,
                    plan_start: planStart,
                    event_start: eventStart,
                    event_end: eventEnd
                },
                tasks: sortedTasks,
                cpm,
                members,
                resource,
                filteredOut,
                // Tải thành viên lỗi thì không gán được ai: dashboard báo rõ cho
                // user thay vì để bảng timeline hiện tên giả / trống không rõ lý do.
                membersLoadFailed: Boolean(this.membersLoadError),
                warnings: [...filterWarnings, ...addWarnings, ...onAirProblems, ...resource.warnings,
                    ...(this.rosterLoadWarning ? [this.rosterLoadWarning] : [])]
            };
        }

        /**
         * Lưu toàn bộ kế hoạch vào cơ sở dữ liệu Supabase
         */
        /**
         * Xóa task theo chế độ "delete" của AI (mode:"delete", delete:[mã T...]).
         * Mã T là mã AI nhìn thấy trong danh sách (xếp theo on-air rồi task_no), giống
         * hệt cách đánh mã trong planTimeline. Xóa mềm bằng is_cancelled = true.
         * Nếu delete_dependents = true thì xóa luôn các task phụ thuộc (lan truyền);
         * nếu false thì chỉ xóa task được chọn, các task phụ thuộc được giữ lại và
         * hệ thống tự bỏ liên kết phụ thuộc khi tính lại timeline.
         * Trả về { deletedCodes, dependentsDeletedCodes, remaining }.
         */
        async deleteTasksFromSupabase(eventData) {
            const client = window.supabaseClient;
            if (!client) {
                throw new Error("Không tìm thấy kết nối Supabase. Vui lòng kiểm tra lại cấu hình.");
            }
            if (!eventData.event_id) throw new Error("Thiếu mã sự kiện để xóa task.");
            const codes = (eventData.delete || []).map(c => String(c).trim().toUpperCase()).filter(Boolean);
            if (!codes.length) throw new Error("AI chưa chỉ rõ mã task cần xóa.");
            const deleteDependents = eventData.delete_dependents === true;
            try { await client.rpc("begin_change_context", { p_source: "planner" }); } catch { /* bỏ qua nếu lỗi */ }
            try {

            const { data: exData, error: exErr } = await client
                .from("tasks")
                .select("task_id, task_no, task_title, on_air_at, on_air_date, package_deadline_at, description")
                .eq("event_id", eventData.event_id)
                .neq("is_cancelled", true);
            if (exErr) throw exErr;
            const existing = exData || [];

            // Cùng cách đánh mã T1..Tn như planTimeline: xếp theo on-air rồi task_no.
            const onAirOf = x => (x.on_air_at ? new Date(x.on_air_at).getTime() : Infinity);
            const existingSorted = [...existing].sort((x, y) =>
                onAirOf(x) === onAirOf(y) ? (x.task_no || 0) - (y.task_no || 0) : (onAirOf(x) < onAirOf(y) ? -1 : 1));
            const codeById = new Map(existingSorted.map((x, i) => [`T${i + 1}`, String(x.task_id)]));
            const idByCode = new Map(existingSorted.map((x, i) => [String(x.task_id), `T${i + 1}`]));
            const targets = codes.map(c => codeById.get(c)).filter(Boolean);
            if (!targets.length) throw new Error(`Không tìm thấy task cần xóa (mã ${codes.join(", ")} không khớp với timeline hiện tại).`);

            // Phụ thuộc được lưu trong mô tả dạng "Phụ thuộc: T012, T015." (mã hệ thống trong DB).
            const depsOf = x => {
                const depText = ((x.description || "").match(/Phụ thuộc:\s*([^.]*)\./) || [])[1] || "";
                return depText.split(",").map(v => v.trim()).filter(Boolean);
            };
            const toDelete = new Set(targets.map(id => String(id)));
            if (deleteDependents) {
                // Lan truyền: task phụ thuộc vào task đã xóa cũng bị xóa theo.
                let grew = true;
                while (grew) {
                    grew = false;
                    existing.forEach(x => {
                        if (!toDelete.has(String(x.task_id)) && depsOf(x).some(d => toDelete.has(d))) {
                            toDelete.add(String(x.task_id));
                            grew = true;
                        }
                    });
                }
            }
            const deletedIds = [...toDelete];
            const { error: updErr } = await client
                .from("tasks")
                .update({ is_cancelled: true })
                .in("task_id", deletedIds);
            if (updErr) throw updErr;

            const deletedCodes = targets.map(id => idByCode.get(String(id))).filter(Boolean);
            const dependentsDeletedCodes = deletedIds
                .filter(id => !targets.includes(id))
                .map(id => idByCode.get(String(id)))
                .filter(Boolean);
            return {
                deletedCodes,
                dependentsDeletedCodes,
                remaining: existing.length - deletedIds.length
            };
            } finally {
                try { await client.rpc("begin_change_context", { p_source: "manual" }); } catch { /* bỏ qua nếu lỗi */ }
            }
        }

        async savePlanToSupabase(plan) {
            const client = window.supabaseClient;
            if (!client) {
                throw new Error("Không tìm thấy kết nối Supabase. Vui lòng kiểm tra lại cấu hình.");
            }

            if (plan.mode === "view") throw new Error("Đây chỉ là bản xem timeline hiện tại, không có gì để lưu.");
            // Đánh dấu nguồn thay đổi cho nhật ký: lưu kế hoạch mang nguồn "planner"
            try { await client.rpc("begin_change_context", { p_source: "planner" }); } catch { /* bỏ qua nếu lỗi */ }
            try {
            const { event } = plan;
            const isAdd = plan.mode === "add";
            // Thêm task: chỉ lưu task MỚI; task đã có giữ nguyên trong DB
            const tasks = isAdd ? plan.tasks.filter(t => !t.is_existing) : plan.tasks;
            if (!tasks.length) throw new Error("Không có task mới để lưu.");
            const { data: { user }, error: userError } = await client.auth.getUser();
            if (userError) throw userError;
            if (!user) throw new Error("Vui lòng đăng nhập để lưu sự kiện.");
            const workspace = await window.ensurePersonalWorkspace(user);

            // 1. Tìm mã Event ID kế tiếp
            let targetEventId = event.event_id;
            if (!targetEventId) {
                const { data: latestEvents } = await client
                    .from("events")
                    .select("event_id")
                    .order("event_id", { ascending: false })
                    .limit(1);

                let nextNum = 12;
                if (latestEvents && latestEvents.length) {
                    const match = latestEvents[0].event_id.match(/\d+/);
                    if (match) nextNum = parseInt(match[0], 10) + 1;
                }
                targetEventId = `EVT_${String(nextNum).padStart(2, "0")}`;
            }

            const existingCount = isAdd ? (plan.existing || []).length : 0;
            const existingDates = isAdd ? (plan.existing || []).map(x => x.on_air_date).filter(Boolean) : [];
            const onAirDates = [...existingDates, ...tasks.map(t => t.on_air ? vnParts(t.on_air).date : null).filter(Boolean)].sort();
            // Khoảng ngày sự kiện: ưu tiên khung kế hoạch; không lấy min/max on-air của task (làm lệch ngày người dùng đặt)
            const firstOnAir = plan.window ? vnParts(new Date(plan.window.start)).date : (onAirDates[0] || vnParts(new Date(event.event_start)).date);
            const lastOnAir = plan.window ? vnParts(new Date(plan.window.end)).date : (onAirDates.slice(-1)[0] || vnParts(new Date(event.event_end)).date);

            // 2. Chèn / cập nhật bảng events
            const planPackage = ["standard", "advanced", "vip"].includes(event.package)
                ? event.package
                : null;
            const eventPayload = {
                event_id: targetEventId,
                event_label: event.event_label || `Sự kiện ${targetEventId}`,
                event_category: event.event_category || "event",
                category_note: event.category_note || event.description || "Lập kế hoạch tự động bởi AI Assistant",
                n_tasks: existingCount + tasks.length,
                first_on_air_date: firstOnAir,
                last_on_air_date: lastOnAir,
                workspace_id: workspace.workspace_id,
                status: event.status || "draft",
                ...(planPackage ? { package: planPackage } : {})
            };

            // Sự kiện ĐÃ TỒN TẠI (thêm task, hoặc lập timeline cho sự kiện người dùng đã tạo): chỉ cập nhật số task,
            // giữ nguyên tên / mô tả / trạng thái / khoảng ngày người dùng đã đặt (chỉ điền ngày nếu đang trống).
            const { data: existingEvent } = await client
                .from("events")
                .select("event_id, first_on_air_date, last_on_air_date, package, color")
                .eq("event_id", targetEventId)
                .maybeSingle();

            let eventError = null;
            if (existingEvent) {
                let currentCount = existingCount;
                if (!isAdd) {
                    const { count } = await client
                        .from("tasks")
                        .select("task_id", { count: "exact", head: true })
                        .eq("event_id", targetEventId)
                        .neq("is_cancelled", true);
                    currentCount = count || 0;
                }
                const { error } = await client.from("events").update({
                    n_tasks: currentCount + tasks.length,
                    first_on_air_date: existingEvent.first_on_air_date || firstOnAir,
                    last_on_air_date: existingEvent.last_on_air_date || lastOnAir,
                    ...(planPackage ? { package: planPackage } : {})
                }).eq("event_id", targetEventId);
                eventError = error;
            } else {
                // Sự kiện mới do AI tạo: gán màu chưa dùng để phân biệt trên lịch.
                if (window.EventColors) {
                    const { data: colorRows } = await client.from("events").select("color");
                    eventPayload.color = window.EventColors.suggest((colorRows || []).map(r => r.color));
                }
                const { error } = await client.from("events").upsert(eventPayload, { onConflict: "event_id" });
                eventError = error;
            }

            if (eventError) {
                console.warn("[TimelineEngine] Không thể lưu bảng events (có thể do quyền RLS):", eventError);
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
            const assignmentInserts = [];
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

                // Cột date/time lưu theo giờ Việt Nam (cột *_at vẫn là thời điểm tuyệt đối ISO/UTC)
                const onAirParts = t.on_air ? vnParts(t.on_air) : null;
                const deadlineParts = t.deadline ? vnParts(t.deadline) : null;
                const onAirDate = onAirParts ? onAirParts.date : null;
                const onAirTime = onAirParts ? onAirParts.time : null;
                const deadlineDate = deadlineParts ? deadlineParts.date : onAirDate;
                const deadlineTime = deadlineParts ? deadlineParts.time : onAirTime;

                const roleName = (t.roles_required && t.roles_required[0]) || "general";
                let taskType = "Product";
                if (roleName.includes("content")) taskType = "OnPage";
                else if (roleName.includes("photo") || roleName.includes("video") || roleName.includes("editor")) taskType = "Media";

                taskInserts.push({
                    task_id: taskId,
                    task_no: currentNo,
                    event_id: targetEventId,
                    task_title: t.name,
                    task_type: taskType,
                    submission_label: `${existingCount + i + 1}. ${t.name}`,
                    description: `Độ phức tạp: ${t.complexity || 2}/3. Thời lượng: ${t.duration}h. Phụ thuộc: ${[...(t.external_deps || []), ...(t.depends_on || [])].map(id => taskIdByReference.get(String(id)) || id).join(", ") || "Không"}.`,
                    on_air_date: onAirDate,
                    on_air_time: onAirTime,
                    on_air_at: onAirIso,
                    package_deadline_date: deadlineDate,
                    package_deadline_time: deadlineTime,
                    package_deadline_at: deadlineIso,
                    is_cancelled: false,
                    post_done: false,
                    // Trạng thái hợp lệ trong DB (tasks_status_check) là
                    // not_started / in_progress / pending_review / completed;
                    // "todo" không nằm trong danh sách nên bị lỗi khi lưu.
                    status: "not_started",
                    progress: 0
                });

                if (t.assignee) {
                    assignmentInserts.push({
                        task_id: taskId,
                        role: roleName,
                        member_id: t.assignee,
                        // Người dự phòng (ứng viên thứ 2 do planner chọn) lưu
                        // cùng dòng để load lại vẫn còn; NULL khi không có.
                        backup_member_id: t.backup || null,
                        assignment_state: "assigned",
                        is_done: false
                    });
                }
            });

            // Trigger guard phía DB (aecpt_tasks_guard) LUÔN sinh lại
            // task_id dạng T_... khi INSERT, bỏ qua mã T### phía client.
            // Phải lấy mã thật từ dòng trả về rồi mới ghi phân công, nếu
            // không phân công sẽ trỏ tới mã không tồn tại và bị RLS chặn
            // (task_event_id không tìm thấy sự kiện) — lỗi 2026-12-11.
            const { data: insertedTasks, error: tasksError } = await client
                .from("tasks")
                .insert(taskInserts)
                .select("task_id, task_no");
            if (tasksError) {
                console.error("[TimelineEngine] Lỗi lưu tasks vào Supabase:", tasksError);
                throw new Error(`Lỗi khi lưu danh sách công việc vào Supabase: ${tasksError.message}`);
            }
            const realIdByNo = new Map((insertedTasks || []).map(r => [r.task_no, r.task_id]));
            if (realIdByNo.size) {
                taskInserts.forEach(row => {
                    const real = realIdByNo.get(row.task_no);
                    if (real) row.task_id = real;
                });
                tasks.forEach(t => {
                    const real = realIdByNo.get(t.db_task_no);
                    if (real) t.db_task_id = real;
                });
                assignmentInserts.forEach(a => {
                    const no = Number(String(a.task_id).replace(/^T/, ""));
                    const real = realIdByNo.get(no);
                    if (real) a.task_id = real;
                });
            }

            // Lỗi chèn phân công KHÔNG được chỉ warn: trước đây nó khiến app báo
            // "Đã lưu thành công!" trong khi phân công chưa vào Supabase (task
            // 202-209). Trả về assignmentError để dashboard báo rõ; KHÔNG throw
            // vì bấm lưu lại sẽ chèn trùng task (task_id sinh lại từ max(task_no)).
            let assignmentError = null;
            if (assignmentInserts.length) {
                const { error: assignError } = await client.from("task_assignments").insert(assignmentInserts);
                if (assignError) {
                    console.error("[TimelineEngine] Lỗi lưu phân công vào Supabase:", assignError);
                    assignmentError = assignError.message;
                }
            }

            return {
                ok: true,
                event_id: targetEventId,
                event_label: eventPayload.event_label,
                task_count: tasks.length,
                assigned_count: assignmentError ? 0 : assignmentInserts.length,
                unassigned_count: tasks.length - (assignmentError ? 0 : assignmentInserts.length),
                assignmentError,
                tasks: taskInserts
            };
            } finally {
                try { await client.rpc("begin_change_context", { p_source: "manual" }); } catch { /* bỏ qua nếu lỗi */ }
            }
        }
    }

    window.TimelineEngine = new TimelineEngine();
})();
