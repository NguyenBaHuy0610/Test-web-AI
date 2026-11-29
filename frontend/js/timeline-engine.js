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
    // GIẢ ĐỊNH TẠM (cần hiệu chỉnh từ lịch sử task): (thấp, phổ biến nhất, cao) nhân với duration, theo độ phức tạp
    const SPREAD = { 1: [0.9, 1.0, 1.3], 2: [0.85, 1.0, 1.6], 3: [0.8, 1.0, 2.0] };

    /** Bộ sinh số ngẫu nhiên có seed (mulberry32) để mô phỏng tái lập được. */
    function makeRng(seed) {
        let a = (seed == null ? Math.floor(Math.random() * 2 ** 32) : seed) >>> 0;
        return () => {
            a = (a + 0x6D2B79F5) >>> 0;
            let t = a;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    /** Lấy mẫu phân phối tam giác (giống random.triangular của Python). */
    function triangular(rng, low, high, mode) {
        if (high - low < 1e-12) return low;
        const u = rng(), c = (mode - low) / (high - low);
        return u < c ? low + Math.sqrt(u * (high - low) * (mode - low))
                     : high - Math.sqrt((1 - u) * (high - low) * (high - mode));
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
                console.warn("[TimelineEngine] Lỗi tải thành viên từ Supabase, dùng mẫu dự phòng:", err);
                return [
                    { id: "MEM_01", name: "Member 01", roles: ["editor"], load: 2 },
                    { id: "MEM_02", name: "Member 02", roles: ["designer"], load: 10 },
                    { id: "MEM_05", name: "Member 05", roles: ["designer", "photographer"], load: 4 },
                    { id: "MEM_15", name: "Member 15", roles: ["editor", "technician"], load: 3 },
                    { id: "MEM_22", name: "Member 22", roles: ["content_writer"], load: 5 },
                    { id: "MEM_24", name: "Member 24", roles: ["technician"], load: 2 },
                    { id: "MEM_29", name: "Member 29", roles: ["content_writer"], load: 4 },
                    { id: "MEM_40", name: "Member 40", roles: ["designer"], load: 3 },
                    { id: "MEM_41", name: "Member 41", roles: ["designer"], load: 6 }
                ];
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
        computeDeadlinesAndOnAir(tasks, planStart, eventStart, eventEnd) {
            const PS = new Date(planStart).getTime();
            const ES = new Date(eventStart).getTime();
            const EE = eventEnd ? new Date(eventEnd).getTime() : ES;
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
                if (t.start === "event" || t.is_live) liveEnd.set(t.id, ES + (Number(t.duration) || 1) * 3600000);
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
         * Mô phỏng Monte Carlo: xác suất kịp hạn khi thời lượng task dao động (phân phối tam giác theo độ phức tạp).
         * Giống simulate_completion bên Python. Việc live giữ nguyên thời lượng; chuẩn bị xong muộn hơn lúc live bắt đầu
         * thì tính là hỏng. Khi đích là việc live cố định, p50 = p80 = p95: hãy nhìn pOnTime.
         */
        simulateCompletion(tasks, planStart, { runs = 1000, seed = null, bins = 10, spread = SPREAD, cpm = null } = {}) {
            const rng = makeRng(seed);
            const PS = new Date(planStart).getTime();
            const byId = new Map(tasks.map(t => [t.id, t]));
            const order = this.checkDependency(tasks).layers.flat();
            const deps = {};
            order.forEach(i => { deps[i] = (byId.get(i).depends_on || []).filter(d => byId.has(d) && d !== i); });
            const liveAt = {}, dl = {};
            tasks.forEach(t => {
                if (t.is_live && t.on_air) liveAt[t.id] = (new Date(t.on_air).getTime() - PS) / HOUR_MS;
                else if (t.deadline) dl[t.id] = (new Date(t.deadline).getTime() - PS) / HOUR_MS;
            });
            const finishAll = Object.fromEntries(order.map(i => [i, []]));
            const okCount = Object.fromEntries(order.map(i => [i, 0]));
            const critCount = Object.fromEntries(order.map(i => [i, 0]));
            const totals = [];
            let projectOk = 0;

            for (let r = 0; r < runs; r++) {
                const EF = {}, pred = {}, over = {};
                let okRun = true;
                for (const i of order) {
                    const t = byId.get(i);
                    let best = null;
                    deps[i].forEach(d => { if (best === null || EF[d] > EF[best]) best = d; });
                    let es = best !== null ? EF[best] : 0, dur, ok = true;
                    if (i in liveAt) {
                        dur = Number(t.duration) || 1;
                        if (es > liveAt[i] + EPS) { ok = false; over[i] = es - liveAt[i]; pred[i] = best; } else pred[i] = null;
                        es = liveAt[i];
                    } else {
                        const [lo, mode, hi] = spread[Math.min(Math.max(Number(t.complexity) || 2, 1), 3)];
                        const d0 = Number(t.duration) || 1;
                        dur = triangular(rng, lo * d0, hi * d0, mode * d0);
                        pred[i] = best;
                    }
                    if (i in dl && es + dur > dl[i] + EPS) { ok = false; over[i] = es + dur - dl[i]; }
                    EF[i] = es + dur;
                    finishAll[i].push(EF[i]);
                    if (ok) okCount[i]++; else okRun = false;
                }
                totals.push(Math.max(0, ...Object.values(EF)));
                const overIds = Object.keys(over);
                let end = null;
                if (overIds.length) end = overIds.reduce((a, b) => (over[b] > over[a] || (over[b] === over[a] && b > a)) ? b : a);
                else end = order.reduce((a, b) => (EF[b] > EF[a] || (EF[b] === EF[a] && b > a)) ? b : a, order[0]);
                while (end != null) { critCount[end]++; end = pred[end]; }
                if (okRun) projectOk++;
            }

            const sortedTotals = totals.slice().sort((a, b) => a - b);
            const pct = (arr, q) => arr[Math.floor(q * (arr.length - 1))];
            const lo = sortedTotals[0], hi = sortedTotals[sortedTotals.length - 1], width = (hi - lo) / bins || 1;
            const histogram = Array.from({ length: bins }, (_, k) => [lo + k * width, lo + (k + 1) * width, 0]);
            totals.forEach(v => { histogram[Math.min(Math.floor((v - lo) / width), bins - 1)][2]++; });
            const perTask = {};
            order.forEach(i => {
                const fs = finishAll[i].slice().sort((a, b) => a - b);
                perTask[i] = { pOnTime: okCount[i] / runs, p50: pct(fs, 0.5), p90: pct(fs, 0.9), criticality: critCount[i] / runs };
            });
            const risky = Object.entries(perTask).filter(([, v]) => v.pOnTime < 0.9)
                .sort((a, b) => (a[1].pOnTime - b[1].pOnTime) || (b[1].criticality - a[1].criticality) || (a[0] < b[0] ? -1 : 1))
                .map(([id, v]) => [id, v.pOnTime, v.criticality]);
            const cpmHours = (cpm || this.computeCPM(tasks, planStart, planStart)).totalHours;
            return {
                runs, pOnTime: projectOk / runs, p50: pct(sortedTotals, 0.5), p80: pct(sortedTotals, 0.8),
                p95: pct(sortedTotals, 0.95), cpmHours, histogram, tasks: perTask, risky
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
                tech: "technician",
                technician: "technician"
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

            const planStart = eventData.plan_start ? parseVN(eventData.plan_start) : new Date();
            const eventStart = eventData.event_start ? parseVN(eventData.event_start) : new Date(Date.now() + 7 * 86400000);
            const eventEnd = eventData.event_end ? parseVN(eventData.event_end) : new Date(eventStart.getTime() + 12 * 3600000);

            // Chuẩn hóa danh sách task
            const tasks = rawTasks.map((t, idx) => ({
                id: t.id || `T_${idx + 1}`,
                name: t.name || t.task_title || `Công việc ${idx + 1}`,
                duration: Number(t.duration) || (t.duration?.endsWith?.("d") ? parseFloat(t.duration) * 24 : 4),
                effort: t.effort ? Number(t.effort) : null,
                roles_required: Array.isArray(t.roles) ? t.roles : (t.roles ? String(t.roles).split(/[;,]/).map(s => s.trim()) : []),
                depends_on: Array.isArray(t.depends_on) ? t.depends_on : (t.depends_on ? String(t.depends_on).split(/[;,]/).map(s => s.trim()) : []),
                complexity: Number(t.complexity) || 2,
                start: t.start || (t.is_live ? "event" : ""),
                is_live: Boolean(t.is_live || t.start === "event"),
                on_air: t.on_air ? parseVN(t.on_air) : null,
                flags: []
            }));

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
            const onAirProblems = this.checkOnAirConsistency(tasks);

            // 3. Phân công Greedy
            this.assignMembers(tasks, members);

            // 4. Tính toán CPM Timeline
            const cpm = this.computeCPM(tasks, planStart, eventStart);

            // 5. Timeline theo giờ rảnh người làm (member.schedule tùy chọn) và xác suất kịp hạn (Monte Carlo)
            const resource = this.computeResourceTimeline(tasks, members, planStart, cpm);
            const simulation = this.simulateCompletion(tasks, planStart, { cpm });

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
                members,
                resource,
                simulation,
                warnings: [...onAirProblems, ...resource.warnings]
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

            const onAirDates = tasks.map(t => t.on_air ? vnParts(t.on_air).date : null).filter(Boolean);
            const firstOnAir = onAirDates.length ? onAirDates.sort()[0] : vnParts(new Date(event.event_start)).date;
            const lastOnAir = onAirDates.length ? onAirDates.sort().slice(-1)[0] : vnParts(new Date(event.event_end)).date;

            // 2. Chèn / cập nhật bảng events
            const eventPayload = {
                event_id: targetEventId,
                event_label: event.event_label || `Sự kiện ${targetEventId}`,
                event_category: event.event_category || "event",
                category_note: event.category_note || event.description || "Lập kế hoạch tự động bởi AI Assistant",
                n_tasks: tasks.length,
                first_on_air_date: firstOnAir,
                last_on_air_date: lastOnAir,
                workspace_id: workspace.workspace_id,
                status: event.status || "draft"
            };

            const { error: eventError } = await client
                .from("events")
                .upsert(eventPayload, { onConflict: "event_id" });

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
                    status: "todo",
                    progress: 0
                });

                if (t.assignee) {
                    assignmentInserts.push({
                        task_id: taskId,
                        role: roleName,
                        member_id: t.assignee,
                        assignment_state: "assigned",
                        is_done: false
                    });
                }
            });

            const { error: tasksError } = await client.from("tasks").insert(taskInserts);
            if (tasksError) {
                console.error("[TimelineEngine] Lỗi lưu tasks vào Supabase:", tasksError);
                throw new Error(`Lỗi khi lưu danh sách công việc vào Supabase: ${tasksError.message}`);
            }

            if (assignmentInserts.length) {
                const { error: assignError } = await client.from("task_assignments").insert(assignmentInserts);
                if (assignError) {
                    console.warn("[TimelineEngine] Lỗi lưu phân công vào Supabase:", assignError);
                }
            }

            return {
                ok: true,
                event_id: targetEventId,
                event_label: eventPayload.event_label,
                task_count: tasks.length,
                tasks: taskInserts
            };
        }
    }

    window.TimelineEngine = new TimelineEngine();
})();
