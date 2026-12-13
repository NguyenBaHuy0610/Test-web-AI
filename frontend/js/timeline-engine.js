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
    function* freeWindows(schedule, t0, endLimit = null) {
        const hardStop = endLimit != null ? Math.min(endLimit, t0 + HORIZON_DAYS * 86400000) : (t0 + HORIZON_DAYS * 86400000);
        if (hardStop <= t0) return;
        if (!schedule) { yield [t0, hardStop]; return; }
        const day0 = Math.floor((t0 + 7 * HOUR_MS) / 86400000) * 86400000 - 7 * HOUR_MS;   // 00:00 VN của ngày chứa t0
        for (let i = 0; i < HORIZON_DAYS; i++) {
            const d = day0 + i * 86400000;
            if (d >= hardStop) break;
            const wins = (schedule[WEEKDAYS[new Date(d + 7 * HOUR_MS).getUTCDay()]] || []).slice().sort((x, y) => x[0] - y[0]);
            for (const [s0, e0] of wins) {
                const a = Math.max(d + s0 * HOUR_MS, t0), b = Math.min(d + e0 * HOUR_MS, hardStop);
                if (b > a) yield [a, b];
            }
        }
    }

    /** Gộp các đoạn [a, b) chồng nhau hoặc liền kề. */
    function mergeIntervals(intervals) {
        if (!intervals || !intervals.length) return [];
        const pts = intervals.filter(([a, b]) => b > a).slice().sort((x, y) => (x[0] - y[0]) || (x[1] - y[1]));
        if (!pts.length) return [];
        const out = [[pts[0][0], pts[0][1]]];
        for (let i = 1; i < pts.length; i++) {
            const [a, b] = pts[i];
            if (a <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
            else out.push([a, b]);
        }
        return out;
    }

    /** Nới rộng mỗi đoạn đã bận thêm minGapHours về hai phía. */
    function padIntervals(used, minGapHours = 0) {
        if (!used || !used.length) return [];
        if (!(minGapHours > EPS)) return mergeIntervals(used);
        const gapMs = minGapHours * HOUR_MS;
        return mergeIntervals(used.map(([a, b]) => [a - gapMs, b + gapMs]));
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

    /** Tổng giờ rảnh của 1 tuần. */
    function weeklyFreeHours(schedule) {
        if (!schedule) return 0;
        let sum = 0;
        for (const wins of Object.values(schedule)) {
            for (const [s, e] of (wins || [])) sum += Math.max(0, e - s);
        }
        return sum;
    }

    /** Chuyển mốc ms sang ngày YYYY-MM-DD và mã tuần ISO YYYY-Www theo giờ VN (UTC+7). */
    function vnDateKey(ms) {
        const d = new Date(ms + 7 * HOUR_MS);
        const y = d.getUTCFullYear();
        const m = String(d.getUTCMonth() + 1).padStart(2, "0");
        const day = String(d.getUTCDate()).padStart(2, "0");
        return `${y}-${m}-${day}`;
    }

    function vnIsoWeekKey(ms) {
        const d = new Date(ms + 7 * HOUR_MS);
        const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
        const dayNum = target.getUTCDay() || 7;
        target.setUTCDate(target.getUTCDate() + 4 - dayNum);
        const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
        const weekNo = Math.ceil((((target - yearStart) / 86400000) + 1) / 7);
        return `${target.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
    }

    /** Tách đoạn [a, b) theo ranh giới 00:00 giờ VN để kiểm tra giới hạn ngày/tuần chính xác. */
    function splitByDay(a, b) {
        const out = [];
        let cur = a;
        while (cur < b) {
            const nextMid = (Math.floor((cur + 7 * HOUR_MS) / 86400000) + 1) * 86400000 - 7 * HOUR_MS;
            const pieceEnd = Math.min(b, nextMid);
            if (pieceEnd > cur) out.push([cur, pieceEnd]);
            cur = pieceEnd;
        }
        return out;
    }

    /** Gộp blackout_dates (cả ngày) và unavailable_windows (khung bận đột xuất) của thành viên thành đoạn [ms, ms). */
    function memberBlockedIntervals(member) {
        if (!member) return [];
        const raw = [];
        (member.blackout_dates || []).forEach(d => {
            if (!d) return;
            const ds = d instanceof Date ? vnParts(d).date : String(d).trim().slice(0, 10);
            if (/^\d{4}-\d{2}-\d{2}$/.test(ds)) {
                const a = parseVN(`${ds} 00:00:00`).getTime();
                raw.push([a, a + 86400000]);
            }
        });
        (member.unavailable_windows || []).forEach(win => {
            if (!Array.isArray(win) || win.length < 2) return;
            const a = parseVN(win[0]).getTime(), b = parseVN(win[1]).getTime();
            if (Number.isFinite(a) && Number.isFinite(b) && b > a) raw.push([a, b]);
        });
        return mergeIntervals(raw);
    }

    /** Thống kê giờ theo ngày, giờ theo tuần và số task mỗi ngày từ danh sách đoạn bận. */
    function usageStats(used, taskSegments = null) {
        const dayHours = new Map();
        const weekHours = new Map();
        const dayTaskCounts = new Map();
        (used || []).forEach(([a, b]) => {
            splitByDay(a, b).forEach(([pa, pb]) => {
                const h = (pb - pa) / HOUR_MS;
                const d = vnDateKey(pa), wk = vnIsoWeekKey(pa);
                dayHours.set(d, (dayHours.get(d) || 0) + h);
                weekHours.set(wk, (weekHours.get(wk) || 0) + h);
            });
        });
        if (taskSegments) {
            taskSegments.forEach(tSegs => {
                const touched = new Set();
                (tSegs || []).forEach(([a, b]) => {
                    splitByDay(a, b).forEach(([pa]) => touched.add(vnDateKey(pa)));
                });
                touched.forEach(d => dayTaskCounts.set(d, (dayTaskCounts.get(d) || 0) + 1));
            });
        } else {
            (used || []).forEach(([a, b]) => {
                const pieces = splitByDay(a, b);
                if (pieces.length) {
                    const d = vnDateKey(pieces[0][0]);
                    dayTaskCounts.set(d, (dayTaskCounts.get(d) || 0) + 1);
                }
            });
        }
        return { dayHours, weekHours, dayTaskCounts };
    }

    /** Giờ rảnh thực sự nằm trong [startMs, endMs), trừ các khung bận đột xuất nếu có. */
    function freeHoursBetween(schedule, startMs, endMs, blockedWindows = null) {
        if (endMs <= startMs) return 0;
        const blk = blockedWindows && blockedWindows.length ? mergeIntervals(blockedWindows) : null;
        if (!schedule) {
            if (!blk) return Math.max(0, (endMs - startMs) / HOUR_MS);
            return freeParts(startMs, endMs, blk).reduce((s, [fa, fb]) => s + (fb - fa) / HOUR_MS, 0);
        }
        let total = 0;
        for (const [a, b] of freeWindows(schedule, startMs, endMs)) {
            if (!blk) total += (b - a) / HOUR_MS;
            else freeParts(a, b, blk).forEach(([fa, fb]) => { total += (fb - fa) / HOUR_MS; });
        }
        return total;
    }

    /** Rót `hours` giờ công vào giờ rảnh còn trống kể từ t0, cách các đoạn trong used ít nhất minGapHours,
     *  né blockedWindows (ngày nghỉ/bận đột xuất) và tôn trọng giới hạn giờ/task theo ngày/tuần. */
    function allocateHours(schedule, used, t0, hours, minGapHours = 0, endLimit = null, capOpts = {}) {
        if (hours <= EPS) return [];
        let blocked = padIntervals(used, minGapHours);
        const blockedWindows = capOpts.blockedWindows || null;
        if (blockedWindows && blockedWindows.length) {
            blocked = mergeIntervals([...blocked, ...blockedWindows]);
        }
        const maxHoursPerDay = capOpts.maxHoursPerDay ?? null;
        const maxTasksPerDay = capOpts.maxTasksPerDay ?? null;
        const maxHoursPerWeek = capOpts.maxHoursPerWeek ?? null;
        const hasCaps = (maxHoursPerDay != null || maxTasksPerDay != null || maxHoursPerWeek != null);
        let dayHours, weekHours, dayTaskCounts;
        const curDayH = new Map(), curWeekH = new Map(), curDays = new Set();
        if (hasCaps) {
            ({ dayHours, weekHours, dayTaskCounts } = usageStats(used, capOpts.taskSegments || null));
        }

        let remaining = hours;
        const segs = [];
        for (const [a, b] of freeWindows(schedule, t0, endLimit)) {
            for (const [fa, fb] of freeParts(a, b, blocked)) {
                if (!hasCaps) {
                    const take = Math.min(remaining, (fb - fa) / HOUR_MS);
                    if (take > EPS) {
                        segs.push([fa, fa + take * HOUR_MS]);
                        remaining -= take;
                        if (remaining <= EPS) return segs;
                    }
                    continue;
                }
                for (const [pa, pb] of splitByDay(fa, fb)) {
                    const d = vnDateKey(pa), wk = vnIsoWeekKey(pa);
                    if (maxTasksPerDay != null && !curDays.has(d) && (dayTaskCounts.get(d) || 0) >= maxTasksPerDay) {
                        continue;
                    }
                    let cap = remaining;
                    if (maxHoursPerDay != null) {
                        cap = Math.min(cap, maxHoursPerDay - ((dayHours.get(d) || 0) + (curDayH.get(d) || 0)));
                    }
                    if (maxHoursPerWeek != null) {
                        cap = Math.min(cap, maxHoursPerWeek - ((weekHours.get(wk) || 0) + (curWeekH.get(wk) || 0)));
                    }
                    if (cap <= EPS) continue;
                    const take = Math.min(cap, (pb - pa) / HOUR_MS);
                    if (take > EPS) {
                        segs.push([pa, pa + take * HOUR_MS]);
                        remaining -= take;
                        curDays.add(d);
                        curDayH.set(d, (curDayH.get(d) || 0) + take);
                        curWeekH.set(wk, (curWeekH.get(wk) || 0) + take);
                        if (remaining <= EPS) return segs;
                    }
                }
            }
        }
        return null;
    }

    function vnDayKey(ms) {
        return Math.floor((ms + 7 * HOUR_MS) / 86400000);
    }

    function intervalGapHours(segs, used) {
        if (!segs || !segs.length || !used || !used.length) return Infinity;
        const s0 = segs[0][0], e0 = segs[segs.length - 1][1];
        let best = Infinity;
        for (const [x, y] of used) {
            if (e0 <= x) best = Math.min(best, (x - e0) / HOUR_MS);
            else if (y <= s0) best = Math.min(best, (s0 - y) / HOUR_MS);
            else return 0;
        }
        return best;
    }

    function sameDayHits(segs, used) {
        if (!segs || !segs.length || !used || !used.length) return 0;
        const segDays = new Set();
        for (const [a, b] of segs) {
            const d0 = vnDayKey(a), d1 = b > a ? vnDayKey(b - 1000) : d0;
            for (let d = d0; d <= d1; d++) segDays.add(d);
        }
        let hits = 0;
        for (const [x, y] of used) {
            const d0 = vnDayKey(x), d1 = y > x ? vnDayKey(y - 1000) : d0;
            for (let d = d0; d <= d1; d++) {
                if (segDays.has(d)) { hits++; break; }
            }
        }
        return hits;
    }

    /** Đặt giờ làm vào các ngày/khung ít dồn task nhất, vẫn giữ hạn chót endLimit và giới hạn ngày/tuần. */
    function allocateHoursSpread(schedule, used, t0, hours, minGapHours = 0, preferredGapHours = 24, endLimit = null, capOpts = {}) {
        const earliest = allocateHours(schedule, used, t0, hours, minGapHours, endLimit, capOpts);
        if (!earliest || !used || !used.length || preferredGapHours <= minGapHours + EPS || hours <= EPS) {
            return earliest;
        }
        const scanEnd = endLimit != null ? endLimit : (t0 + 30 * 86400000);
        const candidates = new Set([t0]);
        const gapMs = minGapHours * HOUR_MS, prefMs = preferredGapHours * HOUR_MS;
        for (const [, y] of used) {
            if (y + gapMs >= t0 && y + gapMs < scanEnd) candidates.add(y + gapMs);
            if (y + prefMs >= t0 && y + prefMs < scanEnd) candidates.add(y + prefMs);
        }
        for (const [a] of freeWindows(schedule, t0, scanEnd)) candidates.add(a);

        let bestSegs = earliest, bestScore = null;
        for (const candT0 of Array.from(candidates).sort((a, b) => a - b)) {
            const segs = allocateHours(schedule, used, candT0, hours, minGapHours, endLimit, capOpts);
            if (!segs) continue;
            const hits = sameDayHits(segs, used);
            const gapH = Math.min(intervalGapHours(segs, used), preferredGapHours);
            const fin = segs[segs.length - 1][1];
            const score = [hits, -Math.round(gapH * 1000), fin];
            if (!bestScore || score[0] < bestScore[0] ||
                (score[0] === bestScore[0] && (score[1] < bestScore[1] || (score[1] === bestScore[1] && score[2] < bestScore[2])))) {
                bestScore = score;
                bestSegs = segs;
                if (hits === 0 && gapH >= preferredGapHours - EPS) break;
            }
        }
        return bestSegs;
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

                // Lich ranh + gioi han gio/ngay nghi (giai doan 2+3): doc
                // rieng va bo qua neu bang/cot chua co, khong chan timeline.
                // Ban nguon updates_algorithm select thieu cac cot nay nen
                // cap/blackout khong bao gio co tac dung; o day doc du.
                const availByMember = new Map();
                try {
                    const availRes = await client.from("member_availability")
                        .select("member_id, schedule, max_hours_per_day, max_tasks_per_day, max_hours_per_week, blackout_dates, unavailable_windows");
                    if (!availRes.error) {
                        (availRes.data || []).forEach(r => availByMember.set(String(r.member_id), r));
                    }
                } catch (availErr) { /* bang chua co: bo qua */ }

                const workspaceMembers = members.map(m => {
                    const av = availByMember.get(String(m.member_id)) || {};
                    return {
                        id: String(m.member_id),
                        name: m.member_label || m.member_id,
                        roles: roleMap.get(String(m.member_id)) || [],
                        load: openLoads
                            ? (openLoads.get(String(m.member_id)) || 0)
                            : (Number(m.n_tasks_assigned) || 0),
                        schedule: av.schedule || m.schedule || null,
                        max_hours_per_day: av.max_hours_per_day ?? m.max_hours_per_day ?? null,
                        max_tasks_per_day: av.max_tasks_per_day ?? m.max_tasks_per_day ?? null,
                        max_hours_per_week: av.max_hours_per_week ?? m.max_hours_per_week ?? null,
                        blackout_dates: av.blackout_dates || [],
                        unavailable_windows: av.unavailable_windows || []
                    };
                });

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
         * (member.schedule, tùy chọn), không làm hai việc cùng lúc, giữ khoảng cách tối thiểu minGapHours
         * và hỗ trợ rải lịch (spreadTasks) để tránh dồn nhiều task vào một thời điểm.
         * Đơn vị trả về: giờ tính từ planStart.
         */
        computeResourceTimeline(tasks, members, planStart, cpm, options = {}) {
            const minGapHours = Number(options.minGapHours || 0);
            const preferredGapHours = Number(options.preferredGapHours ?? 24);
            const spreadTasks = Boolean(options.spreadTasks);
            const eventStarts = options.eventStarts || {};
            const existingTasks = options.existingTasks || [];
            const paceFactors = options.paceFactors || {};

            const PS = new Date(planStart).getTime();
            const byId = new Map(tasks.map(t => [t.id, t]));
            const mem = new Map(members.map(m => [m.id, m]));
            const blockedByMember = new Map(members.map(m => [m.id, memberBlockedIntervals(m)]));
            const used = new Map();
            const taskSegsByMember = new Map();
            const usedOf = id => { if (!used.has(id)) used.set(id, []); return used.get(id); };
            const taskSegsOf = id => { if (!taskSegsByMember.has(id)) taskSegsByMember.set(id, []); return taskSegsByMember.get(id); };
            const insertSeg = (arr, seg) => {
                let i = 0;
                while (i < arr.length && arr[i][0] < seg[0]) i++;
                arr.splice(i, 0, seg);
            };
            const hoursFromStart = ms => (ms - PS) / HOUR_MS;
            const peopleOf = t => (t.assignee ? [t.assignee] : []);
            const workHoursOf = (t, pid) => {
                const base = t.is_live ? (Number(t.duration) || 1) : (t.effort != null ? Number(t.effort) : (Number(t.duration) || 1));
                if (!t.is_live && pid && paceFactors[pid] != null) return base * Number(paceFactors[pid]);
                return base;
            };
            const capOptsFor = pid => {
                const m = mem.get(pid);
                return {
                    blockedWindows: blockedByMember.get(pid) || [],
                    maxHoursPerDay: m && m.max_hours_per_day != null ? Number(m.max_hours_per_day) : null,
                    maxTasksPerDay: m && m.max_tasks_per_day != null ? Number(m.max_tasks_per_day) : null,
                    maxHoursPerWeek: m && m.max_hours_per_week != null ? Number(m.max_hours_per_week) : null,
                    taskSegments: taskSegsOf(pid)
                };
            };
            const sched = {};
            const warnings = [];

            // Khóa sẵn lịch của các sự kiện đang chạy trước đó (nếu có)
            existingTasks.forEach(et => {
                const evStartMs = eventStarts[et.event_id] != null ? new Date(eventStarts[et.event_id]).getTime() : PS;
                const dur = Number(et.duration) || 1;
                peopleOf(et).forEach(p => {
                    const m = mem.get(p);
                    const work = workHoursOf(et, p);
                    if (et.is_live && et.on_air) {
                        const a = new Date(et.on_air).getTime();
                        const segs = [[a, a + dur * HOUR_MS]];
                        insertSeg(usedOf(p), segs[0]);
                        taskSegsOf(p).push(segs);
                    } else {
                        const segs = allocateHours(m ? m.schedule : null, usedOf(p), evStartMs, work, 0, null, capOptsFor(p));
                        if (segs && segs.length) {
                            segs.forEach(sg => insertSeg(usedOf(p), sg));
                            taskSegsOf(p).push(segs);
                        }
                    }
                });
            });

            const record = (id, ready, start, finish, segments) => {
                const t = byId.get(id), cf = cpm.schedule[id].EF, dur = Number(t.duration) || 0;
                sched[id] = {
                    ready, start, finish, cpmFinish: cf, delay: finish - cf,
                    resourceBound: finish > ready + dur + EPS, segments: segments || {},
                    event_id: t.event_id || ""
                };
            };

            // 1) Việc giờ cố định (live / fixed_hour): ghim vào lịch.
            // Bug 1: live thiếu on_air neo vào giờ cố định hoặc đầu sự
            // kiện, không rơi xuống allocate với cửa sổ 400 ngày.
            tasks.forEach(t => {
                const pinMs = t.fixed_hour ? new Date(t.fixed_hour).getTime()
                    : (t.is_live ? (t.on_air ? new Date(t.on_air).getTime()
                        : (eventStarts[t.event_id] != null ? new Date(eventStarts[t.event_id]).getTime() : PS)) : null);
                if (pinMs != null && Number.isFinite(pinMs)) {
                    if (t.is_live && !t.on_air) t.on_air = new Date(pinMs);
                    const a = pinMs, dur = Number(t.duration) || 1;
                    const segs = {};
                    peopleOf(t).forEach(p => {
                        segs[p] = [[a, a + dur * HOUR_MS]];
                        insertSeg(usedOf(p), [a, a + dur * HOUR_MS]);
                        taskSegsOf(p).push(segs[p]);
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
                let readyH = Math.max(0, ...(t.depends_on || []).filter(d => sched[d] && d !== t.id).map(d => sched[d].finish));
                if (t.event_id && eventStarts[t.event_id] != null) {
                    readyH = Math.max(readyH, Math.max(0, hoursFromStart(new Date(eventStarts[t.event_id]).getTime())));
                }
                const dur = Number(t.duration) || 0;
                let finish = readyH + dur;
                const picks = [];

                let safeEndMs = null;
                if (spreadTasks) {
                    let lfH = cpm.schedule[t.id].LF;
                    if (t.deadline) lfH = Math.min(lfH, hoursFromStart(new Date(t.deadline).getTime()));
                    if (lfH > readyH + dur - EPS) safeEndMs = PS + lfH * HOUR_MS;
                }

                peopleOf(t).forEach(p => {
                    const m = mem.get(p);
                    const sch = m ? m.schedule : null;
                    const work = workHoursOf(t, p);
                    const capOpts = capOptsFor(p);
                    let segs = spreadTasks
                        ? allocateHoursSpread(sch, usedOf(p), PS + readyH * HOUR_MS, work, minGapHours, preferredGapHours, safeEndMs, capOpts)
                        : allocateHours(sch, usedOf(p), PS + readyH * HOUR_MS, work, minGapHours, safeEndMs, capOpts);
                    if (segs === null && safeEndMs !== null) {
                        segs = allocateHours(sch, usedOf(p), PS + readyH * HOUR_MS, work, minGapHours, null, capOpts);
                    }
                    if (segs === null && minGapHours > EPS) {
                        segs = allocateHours(sch, usedOf(p), PS + readyH * HOUR_MS, work, 0, null, capOpts);
                    }
                    if (segs === null && (capOpts.maxHoursPerDay != null || capOpts.maxTasksPerDay != null || capOpts.maxHoursPerWeek != null)) {
                        segs = allocateHours(sch, usedOf(p), PS + readyH * HOUR_MS, work, 0, null, { blockedWindows: capOpts.blockedWindows });
                    }
                    if (segs === null) {
                        warnings.push(`${t.id}: ${p} không đủ giờ rảnh trong ${HORIZON_DAYS} ngày để làm ${work.toFixed(1)}h`);
                        return;
                    }
                    picks.push([p, segs]);
                    if (segs.length) finish = Math.max(finish, hoursFromStart(segs[segs.length - 1][1]));
                });
                const segments = {};
                picks.forEach(([p, segs]) => {
                    segs.forEach(sg => insertSeg(usedOf(p), sg));
                    taskSegsOf(p).push(segs);
                    segments[p] = segs;
                });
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
            // Xung đột hai việc live chồng giờ cùng một người
            const liveSegsByMember = new Map();
            tasks.filter(t => t.is_live && t.on_air && t.assignee).forEach(t => {
                const a = new Date(t.on_air).getTime();
                if (!liveSegsByMember.has(t.assignee)) liveSegsByMember.set(t.assignee, []);
                liveSegsByMember.get(t.assignee).push([a, a + (Number(t.duration) || 1) * HOUR_MS, t.id]);
            });
            liveSegsByMember.forEach((segs, mid) => {
                segs.sort((x, y) => x[0] - y[0]);
                for (let i = 1; i < segs.length; i++) {
                    if (segs[i][0] < segs[i - 1][1]) {
                        warnings.push(`Chồng giờ live: ${segs[i - 1][2]} và ${segs[i][2]} cùng người ${mid}`);
                    }
                }
            });
            const totalHours = Math.max(0, ...Object.values(sched).map(x => x.finish));
            return {
                schedule: sched, totalHours, cpmTotalHours: cpm.totalHours, delayHours: totalHours - cpm.totalHours,
                late: late.sort(), hiddenLate: hiddenLate.sort(), warnings
            };
        }
        /**
         * Hiệu chỉnh hệ số Monte Carlo (theo độ phức tạp) và hệ số tốc độ riêng từng thành viên từ lịch sử nộp thật.
         */
        calibrateFromHistory(history = [], options = {}) {
            const prior = options.prior || { 1: [0.9, 1.0, 1.3], 2: [0.85, 1.0, 1.6], 3: [0.8, 1.0, 2.0] };
            const minSamples = options.minSamples ?? 5;
            const shrinkK = options.shrinkK ?? 10;
            const minMemberSamples = options.minMemberSamples ?? 3;
            const memberShrinkK = options.memberShrinkK ?? 5;

            const quantile = (sortedVals, q) => {
                if (sortedVals.length === 1) return sortedVals[0];
                const pos = q * (sortedVals.length - 1);
                const lo = Math.floor(pos), hi = Math.min(lo + 1, sortedVals.length - 1);
                return sortedVals[lo] + (sortedVals[hi] - sortedVals[lo]) * (pos - lo);
            };
            const triQuantile = (a, c, b, q) => {
                if (b - a < 1e-12) return c;   // Bug 4: lich su dong deu
                const fc = (c - a) / (b - a);
                return q < fc ? a + Math.sqrt(q * (b - a) * (c - a)) : b - Math.sqrt((1 - q) * (b - a) * (b - c));
            };
            const fitTriangular = (q05, q50, q95, iters = 400) => {
                if (q95 - q05 < 1e-12) return [q50, q50, q50];   // Bug 4
                let a = q05, c = q50, b = q95;
                for (let k = 0; k < iters; k++) {
                    a += 0.7 * (q05 - triQuantile(a, c, b, 0.05));
                    b += 0.7 * (q95 - triQuantile(a, c, b, 0.95));
                    c += 0.7 * (q50 - triQuantile(a, c, b, 0.5));
                    a = Math.min(a, q05 - 1e-6);
                    b = Math.max(b, q95 + 1e-6);
                    c = Math.min(Math.max(c, a + 1e-6), b - 1e-6);
                }
                return [a, c, b];
            };

            const ratios = { 1: [], 2: [], 3: [] };
            const byMember = new Map();
            const lateByComp = { 1: [], 2: [], 3: [] };

            (history || []).forEach(rec => {
                if (!rec) return;
                const c = Math.min(Math.max(Number(rec.complexity) || 2, 1), 3);
                const planned = Number(rec.planned_hours);
                let actual = rec.actual_hours != null ? Number(rec.actual_hours) : null;
                if (actual == null && rec.started_at && rec.submitted_at) {
                    actual = (parseVN(rec.submitted_at).getTime() - parseVN(rec.started_at).getTime()) / HOUR_MS;
                }
                if (planned > 0 && actual != null && actual > 0) {
                    const ratio = actual / planned;
                    ratios[c].push(ratio);
                    if (rec.member_id) {
                        const mid = String(rec.member_id);
                        if (!byMember.has(mid)) byMember.set(mid, []);
                        byMember.get(mid).push(ratio);
                    }
                }
                let lateH = rec.lateness_hours != null ? Number(rec.lateness_hours) : null;
                if (lateH == null && rec.submitted_at && rec.deadline_at) {
                    lateH = (parseVN(rec.submitted_at).getTime() - parseVN(rec.deadline_at).getTime()) / HOUR_MS;
                }
                if (lateH != null && Number.isFinite(lateH)) lateByComp[c].push(lateH);
            });

            const spread = {}, samples = {}, notes = [];
            [1, 2, 3].forEach(c => {
                const vals = ratios[c].slice().sort((a, b) => a - b);
                samples[c] = vals.length;
                if (vals.length < minSamples) {
                    spread[c] = [...prior[c]];
                    notes.push(`Độ phức tạp ${c}: chỉ ${vals.length} mẫu (< ${minSamples}), giữ hệ số mặc định`);
                } else {
                    const est = fitTriangular(quantile(vals, 0.05), quantile(vals, 0.5), quantile(vals, 0.95));
                    const w = vals.length / (vals.length + shrinkK);
                    let lo = w * est[0] + (1 - w) * prior[c][0];
                    let mode = w * est[1] + (1 - w) * prior[c][1];
                    let hi = w * est[2] + (1 - w) * prior[c][2];
                    lo = Math.max(lo, 0.3);
                    hi = Math.max(hi, lo + 0.05);
                    mode = Math.min(Math.max(mode, lo), hi);
                    spread[c] = [Math.round(lo * 1000) / 1000, Math.round(mode * 1000) / 1000, Math.round(hi * 1000) / 1000];
                    notes.push(`Độ phức tạp ${c}: ${vals.length} mẫu -> spread [${spread[c].join(", ")}]`);
                }
            });

            const memberPace = {}, memberSamples = {};
            Array.from(byMember.keys()).sort().forEach(mid => {
                const vals = byMember.get(mid).slice().sort((a, b) => a - b);
                memberSamples[mid] = vals.length;
                if (vals.length < minMemberSamples) {
                    memberPace[mid] = 1.0;
                    return;
                }
                const med = quantile(vals, 0.5);
                const w = vals.length / (vals.length + memberShrinkK);
                const factor = Math.min(Math.max(w * med + (1 - w) * 1.0, 0.6), 2.0);
                memberPace[mid] = Math.round(factor * 1000) / 1000;
                notes.push(`Thành viên ${mid}: ${vals.length} mẫu -> tốc độ ${memberPace[mid].toFixed(2)}x`);
            });

            const lateness = {};
            [1, 2, 3].forEach(c => {
                const vals = lateByComp[c].slice().sort((a, b) => a - b);
                if (!vals.length) return;
                const p90 = Math.max(quantile(vals, 0.9), 0);
                lateness[c] = {
                    n: vals.length,
                    lateRate: vals.filter(v => v > 0).length / vals.length,
                    p90LateHours: p90,
                    suggestedExtraBufferDays: Math.ceil(p90 / 24)
                };
            });

            return { spread, samples, memberPace, memberSamples, lateness, notes };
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
        /**
         * Phân công công việc đa sự kiện (Greedy MRV + 1 role/sự kiện + lịch rảnh + giãn cách minGapHours + cân tải/rải lịch)
         */
        assignMembers(tasks, members, options = {}) {
            const roleNormalization = {
                content: "content_writer",
                content_writer: "content_writer",
                design: "designer",
                designer: "designer",
                photo: "photographer",
                photographer: "photographer",
                video: "editor",
                edit: "editor",
                editor: "editor"
            };
            const normRole = r => roleNormalization[String(r || "").trim().toLowerCase()] || String(r || "").trim().toLowerCase();
            const normList = arr => [...new Set((arr || []).map(normRole).filter(Boolean))];

            const singleRolePerEvent = options.singleRolePerEvent !== undefined ? Boolean(options.singleRolePerEvent) : true;
            const minGapHours = options.minGapHours !== undefined ? Number(options.minGapHours) : 2;
            const preferredGapHours = options.preferredGapHours !== undefined ? Number(options.preferredGapHours) : 24;
            const spreadTasks = options.spreadTasks !== undefined ? Boolean(options.spreadTasks) : true;
            const planStartMs = options.planStart ? new Date(options.planStart).getTime() : Date.now();
            const eventStarts = options.eventStarts || {};
            const eventMemberRoles = options.eventMemberRoles || {};
            const frozenInTasks = tasks.filter(t => t.is_existing && t.assignee);
            const existingTasks = [...(options.existingTasks || []), ...frozenInTasks];
            tasks = tasks.filter(t => !frozenInTasks.includes(t));
            const paceFactors = options.paceFactors || {};

            const memMap = new Map(members.map(m => [m.id, m]));
            const memberNormRoles = new Map(members.map(m => [m.id, normList(m.roles)]));
            const blockedByMember = new Map(members.map(m => [m.id, memberBlockedIntervals(m)]));
            const memberCounts = new Map(members.map(m => [m.id, Number(m.load) || 0]));
            const memberHours = new Map(members.map(m => [m.id, 0]));
            const memberBusy = new Map(members.map(m => [m.id, []]));
            const memberTaskSegs = new Map(members.map(m => [m.id, []]));
            const eventCounts = new Map(members.map(m => [m.id, new Map()]));
            const eventHours = new Map(members.map(m => [m.id, new Map()]));
            const eventAllowedRoles = new Map(); // `${mid}::${evId}` -> Set<string>
            const pinnedRoles = new Map();       // `${mid}::${evId}` -> string

            const meKey = (mid, evId) => `${mid}::${evId || ""}`;
            const insertSeg = (arr, seg) => {
                let i = 0;
                while (i < arr.length && arr[i][0] < seg[0]) i++;
                arr.splice(i, 0, seg);
            };
            const hasMemberConstraints = m => Boolean(
                m && (
                    m.max_hours_per_day != null ||
                    m.max_tasks_per_day != null ||
                    m.max_hours_per_week != null ||
                    (m.blackout_dates && m.blackout_dates.length) ||
                    (m.unavailable_windows && m.unavailable_windows.length)
                )
            );
            const capOptsFor = m => ({
                blockedWindows: blockedByMember.get(m.id) || [],
                maxHoursPerDay: m.max_hours_per_day != null ? Number(m.max_hours_per_day) : null,
                maxTasksPerDay: m.max_tasks_per_day != null ? Number(m.max_tasks_per_day) : null,
                maxHoursPerWeek: m.max_hours_per_week != null ? Number(m.max_hours_per_week) : null,
                taskSegments: memberTaskSegs.get(m.id) || []
            });
            const liveConstraintsOk = (m, a, b, usedSegs, tSegs, blk) => {
                for (const [x, y] of blk) {
                    if (x < b && a < y) return false;
                }
                if (m.max_hours_per_day == null && m.max_tasks_per_day == null && m.max_hours_per_week == null) return true;
                const { dayHours, weekHours, dayTaskCounts } = usageStats(usedSegs, tSegs);
                for (const [pa, pb] of splitByDay(a, b)) {
                    const d = vnDateKey(pa), wk = vnIsoWeekKey(pa), h = (pb - pa) / HOUR_MS;
                    if (m.max_tasks_per_day != null && (dayTaskCounts.get(d) || 0) + 1 > Number(m.max_tasks_per_day)) return false;
                    if (m.max_hours_per_day != null && (dayHours.get(d) || 0) + h > Number(m.max_hours_per_day) + EPS) return false;
                    if (m.max_hours_per_week != null && (weekHours.get(wk) || 0) + h > Number(m.max_hours_per_week) + EPS) return false;
                }
                return true;
            };

            Object.entries(eventMemberRoles).forEach(([evId, roleDict]) => {
                if (!roleDict || typeof roleDict !== "object") return;
                Object.entries(roleDict).forEach(([mid, rawRole]) => {
                    const r = normRole(rawRole);
                    if (!r || !memMap.has(mid)) return;
                    const k = meKey(mid, evId);
                    pinnedRoles.set(k, r);
                    const mSet = new Set(memberNormRoles.get(mid) || []);
                    eventAllowedRoles.set(k, mSet.has(r) ? new Set([r]) : new Set());
                });
            });

            // Horizon tham chiếu để chuẩn hóa tải
            let horizonEndMs = planStartMs + 14 * 86400000;
            [...tasks, ...existingTasks].forEach(t => {
                [t.deadline, t.on_air].forEach(dt => {
                    if (dt) {
                        const ms = new Date(dt).getTime();
                        if (Number.isFinite(ms) && ms > horizonEndMs) horizonEndMs = ms;
                    }
                });
            });
            const horizonFree = new Map();
            members.forEach(m => {
                if (!m.schedule) { horizonFree.set(m.id, 0); return; }
                const spanH = Math.max((horizonEndMs - planStartMs) / HOUR_MS, 168);
                horizonFree.set(m.id, Math.max(weeklyFreeHours(m.schedule) * (spanH / 168), 1));
            });

            const evStartMsOf = evId => (evId && eventStarts[evId] != null ? new Date(eventStarts[evId]).getTime() : planStartMs);
            const taskWorkHours = (t, pid = null) => {
                if (t.is_live) return Number(t.duration) || 1;
                const base = t.effort != null ? Number(t.effort) : (Number(t.duration) || 1);
                return (pid && paceFactors[pid] != null) ? base * Number(paceFactors[pid]) : base;
            };

            const placeTaskForMember = (m, t, usedSegs, readyMs) => {
                const dur = Number(t.duration) || 1;
                const work = taskWorkHours(t, m.id);
                const evMs = evStartMsOf(t.event_id);
                const blk = blockedByMember.get(m.id) || [];
                const tSegs = memberTaskSegs.get(m.id) || [];
                const pinMs = t.fixed_hour ? new Date(t.fixed_hour).getTime()
                    : (t.is_live ? (t.on_air ? new Date(t.on_air).getTime() : evMs) : null);
                if (pinMs != null && Number.isFinite(pinMs)) {
                    if (pinMs < readyMs - 1000) return null;   // Bug 2: tien le chua xong
                    const a = pinMs, b = a + dur * HOUR_MS;
                    if (m.schedule && freeHoursBetween(m.schedule, a, b, blk) < dur - EPS) return null;
                    if (!liveConstraintsOk(m, a, b, usedSegs, tSegs, blk)) return null;
                    const gapMs = minGapHours * HOUR_MS, tol = 1000;
                    for (const [x, y] of usedSegs) {
                        if (x < b + gapMs - tol && a - gapMs + tol < y) return null;
                    }
                    return [[a, b]];
                }
                if (t.start === "creation" && (m.schedule || blk.length)) {
                    if (freeHoursBetween(m.schedule, evMs, evMs + Math.min(dur, 24) * HOUR_MS, blk) <= 0) return null;
                }
                const dlMs = t.deadline ? new Date(t.deadline).getTime() : null;
                if (dlMs !== null && dlMs <= readyMs && (m.schedule || hasMemberConstraints(m))) return null;
                const endLimit = (dlMs !== null && dlMs > readyMs) ? dlMs : null;
                const capOpts = capOptsFor(m);
                return spreadTasks
                    ? allocateHoursSpread(m.schedule || null, usedSegs, readyMs, work, minGapHours, preferredGapHours, endLimit, capOpts)
                    : allocateHours(m.schedule || null, usedSegs, readyMs, work, minGapHours, endLimit, capOpts);
            };

            const commitTask = (m, t, reqRoles, segs, countDelta = 1) => {
                const evId = t.event_id || "";
                const work = taskWorkHours(t, m.id);
                memberCounts.set(m.id, (memberCounts.get(m.id) || 0) + countDelta);
                memberHours.set(m.id, (memberHours.get(m.id) || 0) + work);
                const ec = eventCounts.get(m.id); ec.set(evId, (ec.get(evId) || 0) + 1);
                const eh = eventHours.get(m.id); eh.set(evId, (eh.get(evId) || 0) + work);
                if (segs && segs.length) {
                    segs.forEach(sg => insertSeg(memberBusy.get(m.id), sg));
                    memberTaskSegs.get(m.id).push(segs);
                }
                if (singleRolePerEvent && reqRoles.length) {
                    const k = meKey(m.id, evId);
                    const cur = eventAllowedRoles.get(k) || new Set(memberNormRoles.get(m.id) || []);
                    const next = new Set([...cur].filter(r => reqRoles.includes(r)));
                    eventAllowedRoles.set(k, next);
                }
            };

            // Nạp sẵn các task của những sự kiện đang chạy khác (phần cố định/đang chạy)
            existingTasks.forEach(et => {
                const pid = et.assignee;
                if (!pid || !memMap.has(pid)) return;
                const m = memMap.get(pid);
                const evMs = evStartMsOf(et.event_id);
                const req = et.assigned_role ? [normRole(et.assigned_role)] : normList(et.roles_required);
                let segs = null;
                if (et.is_live && et.on_air) {
                    const a = new Date(et.on_air).getTime();
                    segs = [[a, a + (Number(et.duration) || 1) * HOUR_MS]];
                } else {
                    const dlMs = et.deadline ? new Date(et.deadline).getTime() : null;
                    segs = allocateHours(m.schedule || null, memberBusy.get(pid), evMs, taskWorkHours(et, pid), 0, dlMs && dlMs > evMs ? dlMs : null, capOptsFor(m));
                }
                commitTask(m, et, req, segs, 0);   // load da dem tu task_assignments
            });

            const canTakeRole = (m, reqRoles, evId) => {
                const mRoles = memberNormRoles.get(m.id) || [];
                if (!reqRoles.length) return true;
                if (!singleRolePerEvent) return reqRoles.some(r => mRoles.includes(r));
                const k = meKey(m.id, evId);
                const cur = eventAllowedRoles.get(k) || new Set(mRoles);
                return reqRoles.some(r => cur.has(r));
            };

            const estFinish = new Map();
            existingTasks.forEach(et => {
                const fin = et.on_air ? new Date(et.on_air).getTime() + (Number(et.duration) || 1) * HOUR_MS
                    : (et.deadline ? new Date(et.deadline).getTime() : null);
                if (fin != null && Number.isFinite(fin)) estFinish.set(et.id, fin);
            });
            const readyMsOf = t => {
                let r = evStartMsOf(t.event_id);
                (t.depends_on || []).forEach(d => {
                    if (estFinish.has(d)) r = Math.max(r, estFinish.get(d));
                });
                return r;
            };

            const scoreCandidate = (m, t, candSegs) => {
                const evId = t.event_id || "";
                const work = taskWorkHours(t, m.id);
                const hFree = horizonFree.get(m.id) || 0;
                const usedH = memberHours.get(m.id) || 0;
                const globalUtil = hFree > EPS
                    ? (usedH + work) / hFree
                    : (m.quota ? ((memberCounts.get(m.id) || 0) + 1) / m.quota : (usedH + work) / 20);

                let otherH = 0, otherCnt = 0;
                eventHours.get(m.id).forEach((h, e) => { if (e !== evId) otherH += h; });
                eventCounts.get(m.id).forEach((c, e) => { if (e !== evId) otherCnt += c; });
                const otherEventLoad = otherH / Math.max(hFree, 20) + 0.05 * otherCnt;

                const busy = memberBusy.get(m.id) || [];
                let sameDay = 0, localH = 0, proxPen = 0;
                if (candSegs && candSegs.length && busy.length) {
                    sameDay = sameDayHits(candSegs, busy);
                    const winA = candSegs[0][0] - 24 * HOUR_MS;
                    const winB = candSegs[candSegs.length - 1][1] + 24 * HOUR_MS;
                    busy.forEach(([x, y]) => {
                        const oa = Math.max(x, winA), ob = Math.min(y, winB);
                        if (ob > oa) localH += (ob - oa) / HOUR_MS;
                    });
                    if (preferredGapHours > EPS) {
                        const g = intervalGapHours(candSegs, busy);
                        if (g < preferredGapHours) proxPen = (preferredGapHours - g) / preferredGapHours;
                    }
                }
                return globalUtil + 0.45 * otherEventLoad + 0.35 * sameDay + 0.25 * (localH / 8) + 0.40 * proxPen;
            };

            const depRes = this.checkDependency(tasks);
            const layers = depRes.layers;
            const warnings = [];

            layers.forEach(layer => {
                const pending = layer.map(id => tasks.find(t => t.id === id)).filter(Boolean);

                while (pending.length) {
                    const eligibleFor = t => {
                        const req = normList(t.roles_required);
                        const readyMs = readyMsOf(t);
                        return members.filter(m => {
                            if (m.quota != null && (memberCounts.get(m.id) || 0) >= m.quota) return false;
                            if (!canTakeRole(m, req, t.event_id || "")) return false;
                            return placeTaskForMember(m, t, memberBusy.get(m.id), readyMs) !== null;
                        });
                    };

                    pending.sort((a, b) => {
                        const candsA = eligibleFor(a).length;
                        const candsB = eligibleFor(b).length;
                        if (candsA !== candsB) return candsA - candsB;
                        const dlA = a.deadline ? new Date(a.deadline).getTime() : Infinity;
                        const dlB = b.deadline ? new Date(b.deadline).getTime() : Infinity;
                        return dlA - dlB;
                    });

                    const t = pending.shift();
                    // Bug 2: tien le chua duoc gan/khong ro finish thi
                    // khong gan mu task con.
                    const knownIds = new Set([...tasks.map(x => x.id), ...existingTasks.map(x => x.id)]);
                    const missingPred = (t.depends_on || []).filter(d => knownIds.has(d) && !estFinish.has(d));
                    if (missingPred.length) {
                        t.assignee = null;
                        t.assignee_name = "Chưa có ứng viên phù hợp";
                        t.backup = null; t.backup_name = null;
                        t.flags = t.flags || [];
                        if (!t.flags.includes("PREDECESSOR_UNASSIGNED")) t.flags.push("PREDECESSOR_UNASSIGNED");
                        warnings.push(`${t.id}: chưa gán vì task tiền lệ ${missingPred.join(", ")} chưa có người/thời điểm xong`);
                        continue;
                    }
                    const req = normList(t.roles_required);
                    const readyMs = readyMsOf(t);
                    const segsByMember = new Map();
                    const candidates = [];
                    members.forEach(m => {
                        if (m.quota != null && (memberCounts.get(m.id) || 0) >= m.quota) return;
                        if (!canTakeRole(m, req, t.event_id || "")) return;
                        const segs = placeTaskForMember(m, t, memberBusy.get(m.id), readyMs);
                        if (segs !== null) {
                            segsByMember.set(m.id, segs);
                            candidates.push(m);
                        }
                    });

                    candidates.sort((a, b) => {
                        const sA = scoreCandidate(a, t, segsByMember.get(a.id));
                        const sB = scoreCandidate(b, t, segsByMember.get(b.id));
                        if (Math.abs(sA - sB) > 1e-6) return sA - sB;
                        return (memberCounts.get(a.id) || 0) - (memberCounts.get(b.id) || 0) || (a.id < b.id ? -1 : 1);
                    });

                    if (candidates.length > 0) {
                        const best = candidates[0];
                        const segs = segsByMember.get(best.id);
                        t.assignee = best.id;
                        t.assignee_name = best.name;
                        commitTask(best, t, req, segs);
                        const fin = Math.max(
                            readyMs + (Number(t.duration) || 1) * HOUR_MS,
                            segs && segs.length ? segs[segs.length - 1][1] : 0
                        );
                        estFinish.set(t.id, fin);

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
                        const roleMatched = members.filter(m => !req.length || req.some(r => (memberNormRoles.get(m.id) || []).includes(r)));
                        if (!roleMatched.length) {
                            if (!t.flags.includes("NO_ROLE_MATCH")) t.flags.push("NO_ROLE_MATCH");
                        } else if (singleRolePerEvent && !roleMatched.some(m => canTakeRole(m, req, t.event_id || ""))) {
                            if (!t.flags.includes("ROLE_CONFLICT_IN_EVENT")) t.flags.push("ROLE_CONFLICT_IN_EVENT");
                            warnings.push(`${t.id}: ứng viên phù hợp đã giữ role khác trong sự kiện ${t.event_id || ""}`);
                        } else {
                            if (!t.flags.includes("NO_FREE_TIME")) t.flags.push("NO_FREE_TIME");
                            warnings.push(`${t.id}: không đủ giờ rảnh hoặc bị trùng/quá sát lịch (${minGapHours}h)`);
                        }
                    }
                }
            });

            // Chốt 1 role cụ thể cho mỗi (member, event_id)
            const eventRoles = {};
            const meTasks = new Map();
            [...existingTasks, ...tasks].forEach(t => {
                if (!t.assignee || !memMap.has(t.assignee)) return;
                const k = meKey(t.assignee, t.event_id || "");
                if (!meTasks.has(k)) meTasks.set(k, []);
                meTasks.get(k).push(t);
            });
            meTasks.forEach((evTs, k) => {
                const [mid] = k.split("::");
                const mRoles = memberNormRoles.get(mid) || [];
                let allowed = new Set(mRoles);
                if (pinnedRoles.has(k)) allowed = new Set([...allowed].filter(r => r === pinnedRoles.get(k)));
                evTs.forEach(t => {
                    const req = t.assigned_role ? [normRole(t.assigned_role)] : normList(t.roles_required);
                    if (req.length) allowed = new Set([...allowed].filter(r => req.includes(r)));
                });
                const chosen = mRoles.find(r => allowed.has(r)) || [...allowed][0] || mRoles[0] || "";
                eventRoles[k] = chosen;
            });
            tasks.forEach(t => {
                if (!t.assignee) { t.assigned_role = ""; return; }
                const k = meKey(t.assignee, t.event_id || "");
                const req = normList(t.roles_required);
                const chosen = eventRoles[k] || "";
                t.assigned_role = (chosen && (!req.length || req.includes(chosen))) ? chosen : (req[0] || chosen);
            });

            return { eventRoles, warnings };
        }
        /**
         * Tính toán đường găng (Critical Path Method - CPM)
         */
        computeCPM(tasks, planStart, eventStart, eventStarts = {}, eventEnds = {}) {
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
                if (t.event_id && eventStarts[t.event_id] != null) {
                    const evOffset = Math.max((new Date(eventStarts[t.event_id]).getTime() - PS) / 3600000, 0);
                    es = Math.max(es, evOffset);
                }

                if (t.fixed_hour) {
                    const fixedOffset = Math.max((new Date(t.fixed_hour).getTime() - PS) / 3600000, 0);
                    es = Math.max(es, fixedOffset);
                }
                if (t.is_live) {
                    const liveBase = t.on_air ? new Date(t.on_air).getTime() : ES_TIME;
                    const eventOffsetHours = Math.max((liveBase - PS) / 3600000, 0);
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
                let lf;
                if (t.is_live || t.fixed_hour) {
                    lf = EF[id];   // Bug 3: ghim LF=EF, khong phinh/ghi de
                } else if (children.length) {
                    lf = Math.min(...children.map(c => LS[c]));
                    if (t.deadline) {
                        const dlHours = (new Date(t.deadline).getTime() - PS) / 3600000;
                        lf = Math.min(lf, dlHours);
                    }
                } else {
                    lf = totalHours;
                    if (t.event_id && eventEnds[t.event_id] != null) {
                        const endOffset = (new Date(eventEnds[t.event_id]).getTime() - PS) / 3600000;
                        lf = Math.min(lf, Math.max(endOffset, EF[id]));
                    }
                    if (t.deadline) {
                        const dlHours = (new Date(t.deadline).getTime() - PS) / 3600000;
                        lf = Math.min(lf, dlHours);
                    }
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
         * Phát hiện xung đột sau khi phân công + xếp lịch tài nguyên:
         * trễ hạn (kể cả hidden late), thiếu ứng viên, hai việc live
         * chồng giờ cùng một người, việc chuẩn bị xong sau giờ live.
         * Chỉ báo cáo, không tự sửa (giai đoạn 4 mới bật cho người dùng).
         */
        detectConflicts(tasks, members, resource, cpm) {
            const conflicts = [];
            const sched = (resource && resource.schedule) || {};
            const byId = new Map(tasks.map(t => [t.id, t]));
            (resource && resource.late || []).forEach(id => {
                conflicts.push({
                    type: (resource.hiddenLate || []).includes(id) ? "HIDDEN_LATE" : "LATE",
                    task_id: id,
                    detail: `${id} xong sau hạn nộp${(resource.hiddenLate || []).includes(id) ? " dù CPM báo kịp" : ""}`
                });
            });
            tasks.forEach(t => {
                if ((t.flags || []).includes("NO_ROLE_MATCH")) {
                    conflicts.push({ type: "NO_ROLE_MATCH", task_id: t.id, detail: `${t.id}: không thành viên nào có chức năng yêu cầu` });
                }
                if ((t.flags || []).includes("NO_FREE_TIME")) {
                    conflicts.push({ type: "NO_FREE_TIME", task_id: t.id, detail: `${t.id}: ứng viên không đủ giờ rảnh/trùng lịch` });
                }
                if ((t.flags || []).includes("PREDECESSOR_UNASSIGNED")) {
                    conflicts.push({ type: "PREDECESSOR_UNASSIGNED", task_id: t.id, detail: `${t.id}: task tiền lệ chưa có người nên chưa gán` });
                }
                if (t.is_live && sched[t.id]) {
                    (t.depends_on || []).forEach(d => {
                        if (sched[d] && sched[d].finish > sched[t.id].start + EPS) {
                            conflicts.push({ type: "PREP_NOT_READY", task_id: t.id, detail: `${d} xong sau khi ${t.id} bắt đầu` });
                        }
                    });
                }
            });
            // Hai việc live chồng giờ cùng một người
            const liveByMember = new Map();
            tasks.filter(t => t.is_live && t.on_air && t.assignee).forEach(t => {
                const a = new Date(t.on_air).getTime();
                const seg = [a, a + (Number(t.duration) || 1) * HOUR_MS, t.id];
                if (!liveByMember.has(t.assignee)) liveByMember.set(t.assignee, []);
                liveByMember.get(t.assignee).push(seg);
            });
            liveByMember.forEach((segs, mid) => {
                segs.sort((x, y) => x[0] - y[0]);
                for (let i = 1; i < segs.length; i++) {
                    if (segs[i][0] < segs[i - 1][1]) {
                        conflicts.push({
                            type: "LIVE_OVERLAP", task_id: segs[i][2], member_id: mid,
                            detail: `${segs[i - 1][2]} và ${segs[i][2]} chồng giờ live, cùng người ${mid}`
                        });
                    }
                }
            });
            return conflicts;
        }

        /**
         * Gợi ý sửa cho từng xung đột (SWAP_PERSON / ADD_HELPER /
         * FREE_UP_PERSON / SHIFT_ON_AIR / RELAX_DEP). Chỉ đề xuất,
         * Leader xác nhận mới áp dụng (giai đoạn 4).
         */
        suggestRepairs(tasks, members, conflicts) {
            const byId = new Map(tasks.map(t => [t.id, t]));
            const suggestions = [];
            (conflicts || []).forEach(c => {
                const t = byId.get(c.task_id);
                if (!t) return;
                if ((c.type === "LATE" || c.type === "HIDDEN_LATE" || c.type === "NO_FREE_TIME") && t.backup) {
                    suggestions.push({ type: "SWAP_PERSON", task_id: t.id, from: t.assignee, to: t.backup, detail: `Chuyển ${t.id} sang người dự phòng ${t.backup_name || t.backup}` });
                }
                if (c.type === "LATE" || c.type === "HIDDEN_LATE") {
                    suggestions.push({ type: "ADD_HELPER", task_id: t.id, detail: `Thêm người hỗ trợ cho ${t.id} hoặc chia nhỏ task` });
                    suggestions.push({ type: "FREE_UP_PERSON", task_id: t.id, member_id: t.assignee, detail: `Giải phóng bớt việc khác của ${t.assignee_name || t.assignee} trước hạn ${t.id}` });
                }
                if (c.type === "PREP_NOT_READY" || c.type === "LIVE_OVERLAP") {
                    suggestions.push({ type: "SHIFT_ON_AIR", task_id: t.id, detail: `Dời giờ on-air của ${t.id} hoặc đổi người phụ trách` });
                }
                if (c.type === "PREDECESSOR_UNASSIGNED") {
                    suggestions.push({ type: "RELAX_DEP", task_id: t.id, detail: `Gán người cho task tiền lệ của ${t.id} trước, hoặc gỡ phụ thuộc nếu không bắt buộc` });
                }
                if (c.type === "NO_ROLE_MATCH") {
                    suggestions.push({ type: "ADD_HELPER", task_id: t.id, detail: `Bổ sung thành viên có chức năng yêu cầu cho ${t.id} vào roster sự kiện` });
                }
            });
            return suggestions;
        }

        /**
         * Cân tải lại: chạy lại phân công cho các task còn "todo",
         * chưa khóa, không phải milestone; task doing/locked giữ nguyên.
         * Trả về đề xuất thay đổi, KHÔNG tự ghi DB và không tự áp dụng
         * trừ khi options.apply = true (giai đoạn 4, Leader xác nhận).
         */
        rebalanceAssignments(tasks, members, options = {}) {
            const movable = tasks.filter(t =>
                !t.locked && (t.status == null || t.status === "todo" || t.status === "not_started") &&
                t.type !== "milestone" && !t.is_existing);
            const frozen = tasks.filter(t => !movable.includes(t));
            const before = new Map(movable.map(t => [t.id, t.assignee || null]));
            const copies = movable.map(t => ({ ...t, assignee: null, assignee_name: null, backup: null, backup_name: null, flags: [...(t.flags || [])] }));
            const res = this.assignMembers(copies, members, { ...options, existingTasks: frozen });
            const changes = [];
            copies.forEach(c => {
                if ((before.get(c.id) || null) !== (c.assignee || null)) {
                    changes.push({ task_id: c.id, from: before.get(c.id), to: c.assignee, to_name: c.assignee_name });
                }
                if (options.apply) {
                    const orig = tasks.find(t => t.id === c.id);
                    if (orig) {
                        orig.assignee = c.assignee; orig.assignee_name = c.assignee_name;
                        orig.backup = c.backup; orig.backup_name = c.backup_name;
                        orig.assigned_role = c.assigned_role; orig.flags = c.flags;
                    }
                }
            });
            return { changes, warnings: res.warnings, eventRoles: res.eventRoles };
        }

        /**
         * Lập kế hoạch nhiều sự kiện đồng thời (chỉ tính toán, không lưu):
         * ứng viên dùng chung, một người tối đa một chức năng trong mỗi
         * sự kiện, tải tính liên sự kiện. Chưa nối vào giao diện
         * (giai đoạn 4 mới bật sau khi Leader duyệt số liệu).
         */
        async planMultiEventTimeline(eventsData, options = {}) {
            if (!Array.isArray(eventsData) || !eventsData.length) {
                throw new Error("Cần ít nhất 1 sự kiện để lập kế hoạch đa sự kiện.");
            }
            const client = options.client || (typeof window !== "undefined" ? window.supabaseClient : null);
            const members = options.members || await this.fetchMembersWithRoles(client, null);
            const eventStarts = {};
            const eventEnds = {};
            const eventMemberRoles = { ...(options.eventMemberRoles || {}) };
            const perEvent = [];
            const allTasks = [];
            const seenIds = new Set();

            for (let i = 0; i < eventsData.length; i++) {
                const ev = eventsData[i];
                const evId = ev.event_id || ev.id || `EVT_${i + 1}`;
                const planStart = ev.plan_start ? parseVN(ev.plan_start) : new Date();
                const eventStart = ev.event_start ? parseVN(ev.event_start) : new Date(Date.now() + 7 * 86400000);
                const eventEnd = ev.event_end ? parseVN(ev.event_end) : new Date(eventStart.getTime() + 12 * HOUR_MS);
                eventStarts[evId] = planStart;
                eventEnds[evId] = eventEnd;
                if (ev.member_roles) eventMemberRoles[evId] = ev.member_roles;
                const win = buildWindow(planStart.getTime(), eventEnd.getTime());
                let liveAnchorMs = null;
                if (ev.event_on_air_date) {
                    const anchor = parseVN(`${ev.event_on_air_date} 09:00:00`);
                    if (anchor && !isNaN(anchor)) liveAnchorMs = anchor.getTime();
                }
                const tasks = (ev.tasks || []).map((t, idx) => {
                    let id = t.id || `${evId}_T${idx + 1}`;
                    if (seenIds.has(id)) id = `${evId}::${id}`;
                    seenIds.add(id);
                    return {
                        id, orig_id: t.id || id, event_id: evId,
                        name: t.name || t.task_title || `Công việc ${idx + 1}`,
                        duration: Number(t.duration) || 4,
                        effort: t.effort ? Number(t.effort) : null,
                        roles_required: Array.isArray(t.roles) ? t.roles : (t.roles ? String(t.roles).split(/[;,]/).map(s => s.trim()) : []),
                        depends_on: Array.isArray(t.depends_on) ? t.depends_on : (t.depends_on ? String(t.depends_on).split(/[;,]/).map(s => s.trim()) : []),
                        complexity: Number(t.complexity) || 2,
                        start: t.start || (t.is_live ? "event" : ""),
                        is_live: Boolean(t.is_live || t.start === "event"),
                        on_air: t.on_air ? parseVN(t.on_air) : null,
                        fixed_hour: t.fixed_hour ? parseVN(t.fixed_hour) : null,
                        flags: [], is_existing: false
                    };
                });
                const depCheck = this.checkDependency(tasks);
                if (!depCheck.ok) return { ok: false, error: `Sự kiện ${evId}: lỗi phụ thuộc: ${depCheck.problems.join("; ")}` };
                this.computeDeadlinesAndOnAir(tasks, planStart, eventStart, eventEnd, win, liveAnchorMs);
                const problems = this.checkOnAirConsistency(tasks);
                perEvent.push({ event_id: evId, event_label: ev.event_label || evId, plan_start: planStart, event_start: eventStart, event_end: eventEnd, tasks, warnings: problems });
                allTasks.push(...tasks);
            }

            const globalStart = new Date(Math.min(...perEvent.map(e => e.plan_start.getTime())));
            const assignOpts = {
                minGapHours: options.minGapHours ?? 2,
                preferredGapHours: options.preferredGapHours ?? 24,
                spreadTasks: options.spreadTasks !== false,
                singleRolePerEvent: true,
                planStart: globalStart,
                eventStarts, eventMemberRoles,
                existingTasks: options.existingTasks || []
            };
            const assignRes = this.assignMembers(allTasks, members, assignOpts);
            const cpm = this.computeCPM(allTasks, globalStart, globalStart, eventStarts, eventEnds);
            const resource = this.computeResourceTimeline(allTasks, members, globalStart, cpm, assignOpts);
            const conflicts = this.detectConflicts(allTasks, members, resource, cpm);
            return {
                ok: true,
                events: perEvent,
                tasks: allTasks,
                members,
                cpm,
                resource,
                conflicts,
                suggestions: this.suggestRepairs(allTasks, members, conflicts),
                eventRoles: assignRes.eventRoles,
                warnings: [...perEvent.flatMap(e => e.warnings), ...assignRes.warnings, ...resource.warnings]
            };
        }
        /**
         * Chạy trọn vẹn thuật toán lập kế hoạch
         */
        async planTimeline(eventData, rawTasks, options = {}) {  // rawTasks được gán lại khi sửa năm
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
                    .select("task_id, task_no, task_title, on_air_at, on_air_date, package_deadline_at, description, status")
                    .eq("event_id", eventData.event_id)
                    .neq("is_cancelled", true);
                if (exErr) console.warn("[TimelineEngine] Không tải được task hiện có:", exErr);
                existing = exData || [];
                if (existing.length) {
                    const { data: asData } = await client
                        .from("task_assignments")
                        .select("task_id, member_id, assignment_state, role, backup_member_id")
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
                    // Giai đoạn 4: giữ người dự phòng + chức năng + trạng thái
                    // thật để thẻ đề xuất sửa/cân tải áp dụng được lên DB và
                    // không đề xuất đổi người cho task đang làm/đã xong.
                    backup: as && as.backup_member_id ? String(as.backup_member_id) : null,
                    backup_name: as && as.backup_member_id
                        ? (memberNameById.get(String(as.backup_member_id)) || String(as.backup_member_id)) : null,
                    assigned_role: as ? (as.role || null) : null,
                    status: x.status || null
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
                fixed_hour: t.fixed_hour ? parseVN(t.fixed_hour) : null,
                event_id: eventData.event_id || null,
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

            // 3. Phân công Greedy MRV Primary+Backup (giai đoạn 2+3):
            // min_gap, rải lịch, một chức năng/người/sự kiện, tải liên
            // sự kiện; task đã có giữ nguyên người phụ trách.
            const assignRes = this.assignMembers(tasks, members, {
                minGapHours: options.minGapHours ?? 2,
                preferredGapHours: options.preferredGapHours ?? 24,
                spreadTasks: options.spreadTasks !== false,
                singleRolePerEvent: true,
                planStart,
                eventStarts: { [eventData.event_id || ""]: planStart }
            });

            // Mốc 0 của CPM phải không muộn hơn mọi mốc của task đã có
            let cpmStart = planStart;
            if (isAdd) {
                const times = tasks.filter(t => t.is_existing).flatMap(t => [t.on_air, t.deadline])
                    .filter(Boolean).map(d => new Date(d).getTime());
                if (times.length) cpmStart = new Date(Math.min(planStart.getTime(), ...times));
            }

            // 4. Tính toán CPM Timeline
            const cpm = this.computeCPM(tasks, cpmStart, eventStart, { [eventData.event_id || ""]: planStart }, { [eventData.event_id || ""]: eventEnd });

            // 5. Timeline theo giờ rảnh người làm (member.schedule tùy chọn)
            const resource = this.computeResourceTimeline(tasks, members, cpmStart, cpm, {
                minGapHours: options.minGapHours ?? 2,
                preferredGapHours: options.preferredGapHours ?? 24,
                spreadTasks: options.spreadTasks !== false,
                eventStarts: { [eventData.event_id || ""]: planStart }
            });
            const conflicts = this.detectConflicts(tasks, members, resource, cpm);
            const suggestions = this.suggestRepairs(tasks, members, conflicts);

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
                conflicts,
                suggestions,
                eventRoles: assignRes.eventRoles,
                warnings: [...filterWarnings, ...addWarnings, ...onAirProblems, ...assignRes.warnings, ...resource.warnings,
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

        // Payload cho RPC giao dịch aecpt_save_plan: hàng task đã chuẩn bị
        // (không task_id/task_no, DB tự sinh) + phân công gắn theo task.
        buildSavePlanPayload(eventPayload, taskInserts, assignmentInserts) {
            const assignmentByTaskId = new Map(
                (assignmentInserts || []).map(a => [a.task_id, a])
            );
            return {
                event: {
                    event_id: eventPayload.event_id,
                    event_label: eventPayload.event_label,
                    event_category: eventPayload.event_category,
                    category_note: eventPayload.category_note,
                    first_on_air_date: eventPayload.first_on_air_date,
                    last_on_air_date: eventPayload.last_on_air_date,
                    status: eventPayload.status,
                    package: eventPayload.package || null,
                    color: eventPayload.color || null
                },
                tasks: (taskInserts || []).map(row => {
                    const a = assignmentByTaskId.get(row.task_id);
                    return {
                        task_title: row.task_title,
                        task_type: row.task_type,
                        submission_label: row.submission_label,
                        description: row.description,
                        on_air_date: row.on_air_date,
                        on_air_time: row.on_air_time,
                        on_air_at: row.on_air_at,
                        package_deadline_date: row.package_deadline_date,
                        package_deadline_time: row.package_deadline_time,
                        package_deadline_at: row.package_deadline_at,
                        assignment: a ? {
                            member_id: a.member_id,
                            backup_member_id: a.backup_member_id || null,
                            role: a.role
                        } : null
                    };
                })
            };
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

            // Chưa ghi events ở đây: đường RPC giao dịch (aecpt_save_plan)
            // ghi cả events/tasks/assignments trong một giao dịch; chỉ khi
            // RPC chưa được áp lên DB mới quay về đường ghi từng bước ở dưới.
            let currentCount = existingCount;
            if (existingEvent && !isAdd) {
                const { count } = await client
                    .from("tasks")
                    .select("task_id", { count: "exact", head: true })
                    .eq("event_id", targetEventId)
                    .neq("is_cancelled", true);
                currentCount = count || 0;
            }
            if (!existingEvent && window.EventColors) {
                // Sự kiện mới do AI tạo: gán màu chưa dùng để phân biệt trên lịch.
                const { data: colorRows } = await client.from("events").select("color");
                eventPayload.color = window.EventColors.suggest((colorRows || []).map(r => r.color));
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

            // Đường ưu tiên: RPC giao dịch aecpt_save_plan (migration
            // 20261213210000). Lỗi bất kỳ trong RPC rollback toàn bộ, không
            // còn trạng thái lưu dở. RPC chưa tồn tại (chưa áp migration)
            // thì quay về đường ghi từng bước phía dưới.
            const rpcPayload = this.buildSavePlanPayload(eventPayload, taskInserts, assignmentInserts);
            const { data: rpcResult, error: rpcError } = await client
                .rpc("aecpt_save_plan", { p_payload: rpcPayload });
            if (!rpcError && rpcResult) {
                const realByNo = new Map((rpcResult.tasks || []).map(r => [r.task_no, r.task_id]));
                tasks.forEach(t => {
                    // task_no phía RPC tính lại từ max thật; khớp theo thứ tự
                    const idx = tasks.indexOf(t);
                    const row = (rpcResult.tasks || [])[idx];
                    if (row) { t.db_task_id = row.task_id; t.db_task_no = row.task_no; }
                });
                return {
                    ok: true,
                    event_id: rpcResult.event_id,
                    event_label: rpcResult.event_label,
                    task_count: rpcResult.task_count,
                    assigned_count: rpcResult.assigned_count,
                    unassigned_count: rpcResult.unassigned_count,
                    assignmentError: null,
                    tasks: rpcResult.tasks
                };
            }
            const rpcMissing = rpcError && (
                rpcError.code === "PGRST202" || rpcError.code === "42883" ||
                /could not find the function|function .* does not exist/i.test(rpcError.message || "")
            );
            if (rpcError && !rpcMissing) {
                throw new Error(`Lỗi khi lưu kế hoạch (đã rollback, chưa ghi gì): ${rpcError.message}`);
            }

            // Đường cũ (RPC chưa áp): ghi events trước, tasks/assignments sau.
            let eventError = null;
            if (existingEvent) {
                const { error } = await client.from("events").update({
                    n_tasks: currentCount + tasks.length,
                    first_on_air_date: existingEvent.first_on_air_date || firstOnAir,
                    last_on_air_date: existingEvent.last_on_air_date || lastOnAir,
                    ...(planPackage ? { package: planPackage } : {})
                }).eq("event_id", targetEventId);
                eventError = error;
            } else {
                const { error } = await client.from("events").upsert(eventPayload, { onConflict: "event_id" });
                eventError = error;
            }
            if (eventError) {
                console.warn("[TimelineEngine] Không thể lưu bảng events (có thể do quyền RLS):", eventError);
            }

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

    const timelineEngine = new TimelineEngine();
    if (typeof window !== "undefined") window.TimelineEngine = timelineEngine;
    if (typeof module !== "undefined" && module.exports) {
        module.exports = timelineEngine;
    }
})();
