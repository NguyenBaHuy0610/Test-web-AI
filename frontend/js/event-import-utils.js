/* =====================================================
   EVENT MEMBER IMPORT UTILS (multi-event step 3)
   Pure helpers shared by the members page and Node tests.
   No DOM, no Supabase: validation and row processing only.
===================================================== */
(function (global) {
    "use strict";

    function stripDiacritics(value) {
        return String(value || "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/đ/g, "d")
            .replace(/Đ/g, "D")
            .trim()
            .toLowerCase();
    }

    function isValidEmail(email) {
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "").trim());
    }

    const FUNCTION_ALIASES = {
        content: "content",
        "noi dung": "content",
        content_writer: "content",
        content_creator: "content",
        design: "design",
        designer: "design",
        "thiet ke": "design",
        photo: "photo",
        photographer: "photo",
        photography: "photo",
        anh: "photo",
        "chup anh": "photo",
        "nhiep anh": "photo",
        edit: "edit",
        editor: "edit",
        video_editor: "edit",
        dung: "edit",
        "bien tap": "edit",
        "dung phim": "edit"
    };

    function normalizeFunctionGroup(value) {
        const key = stripDiacritics(value).replace(/\s+/g, " ");
        return FUNCTION_ALIASES[key] || null;
    }

    function normalizeEventRole(value) {
        const key = stripDiacritics(value).replace(/\s+/g, " ");
        if (!key) return "member";
        if (key === "leader" || key === "truong nhom" || key === "truong") return "leader";
        if (key === "member" || key === "thanh vien") return "member";
        return null;
    }

    const HEADER_ALIASES = {
        email: ["email", "mail", "e-mail"],
        name: ["ten", "ho ten", "ho va ten", "name", "full name"],
        functionGroup: ["nhom chuc nang", "chuc nang", "function", "function group", "group", "nhom"],
        eventRole: ["vai tro", "role", "event role", "vai tro su kien"]
    };

    function mapImportHeaders(headerRow) {
        const map = {};
        (headerRow || []).forEach((cell, index) => {
            const key = stripDiacritics(cell).replace(/\s+/g, " ");
            Object.keys(HEADER_ALIASES).forEach(field => {
                if (map[field] === undefined && HEADER_ALIASES[field].includes(key)) {
                    map[field] = index;
                }
            });
        });
        if (map.email === undefined || map.functionGroup === undefined) return null;
        return map;
    }

    // rawRows: array of arrays, first row is the header.
    // Returns { rows, errors } where rows are ready to process and
    // errors carry 1-based spreadsheet row numbers.
    function validateImportRows(rawRows) {
        const rows = [];
        const errors = [];
        if (!Array.isArray(rawRows) || rawRows.length === 0) {
            return { rows, errors: [{ rowNumber: 1, reason: "File trống hoặc không đọc được." }] };
        }
        const headerMap = mapImportHeaders(rawRows[0]);
        if (!headerMap) {
            return {
                rows,
                errors: [{
                    rowNumber: 1,
                    reason: "Thiếu cột Email hoặc Nhóm chức năng. Dùng file mẫu: Email | Tên | Nhóm chức năng | Vai trò."
                }]
            };
        }

        const seenEmails = new Map();
        for (let i = 1; i < rawRows.length; i++) {
            const rowNumber = i + 1;
            const cells = rawRows[i] || [];
            const email = String(cells[headerMap.email] ?? "").trim().toLowerCase();
            const name = headerMap.name === undefined
                ? ""
                : String(cells[headerMap.name] ?? "").trim();
            const rawFunction = String(cells[headerMap.functionGroup] ?? "").trim();
            const rawRole = headerMap.eventRole === undefined
                ? ""
                : String(cells[headerMap.eventRole] ?? "").trim();

            if (!email && !name && !rawFunction && !rawRole) continue; // blank row
            if (!isValidEmail(email)) {
                errors.push({ rowNumber, reason: `Email không hợp lệ: "${email || "(trống)"}".` });
                continue;
            }
            if (email.endsWith("@example.com")) {
                errors.push({ rowNumber, reason: "Dòng ví dụ của file mẫu, hãy xóa trước khi import." });
                continue;
            }
            if (seenEmails.has(email)) {
                errors.push({
                    rowNumber,
                    reason: `Email trùng với dòng ${seenEmails.get(email)} trong cùng file.`
                });
                continue;
            }
            const functionGroup = normalizeFunctionGroup(rawFunction);
            if (!functionGroup) {
                errors.push({
                    rowNumber,
                    reason: `Nhóm chức năng không hợp lệ: "${rawFunction || "(trống)"}". Chỉ nhận Content, Design, Photo, Edit.`
                });
                continue;
            }
            const eventRole = normalizeEventRole(rawRole);
            if (!eventRole) {
                errors.push({
                    rowNumber,
                    reason: `Vai trò không hợp lệ: "${rawRole}". Chỉ nhận Trưởng nhóm hoặc Thành viên.`
                });
                continue;
            }
            seenEmails.set(email, rowNumber);
            rows.push({ rowNumber, email, name, functionGroup, eventRole });
        }
        return { rows, errors };
    }

    // Runs validated rows through addOne(row) sequentially.
    // addOne resolves { outcome: "created" | "reused" | "updated" }
    // or throws an Error whose message is shown for that row.
    async function processImportRows(rows, addOne) {
        const result = { created: 0, reused: 0, updated: 0, errors: [] };
        for (const row of rows || []) {
            try {
                const outcome = await addOne(row);
                if (outcome && outcome.outcome === "created") result.created += 1;
                else if (outcome && outcome.outcome === "updated") result.updated += 1;
                else result.reused += 1;
            } catch (error) {
                result.errors.push({
                    rowNumber: row.rowNumber,
                    reason: (error && error.message) || "Không thêm được thành viên này."
                });
            }
        }
        return result;
    }

    const api = {
        stripDiacritics,
        isValidEmail,
        normalizeFunctionGroup,
        normalizeEventRole,
        mapImportHeaders,
        validateImportRows,
        processImportRows
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    }
    global.EventImportUtils = api;
})(typeof window !== "undefined" ? window : globalThis);
