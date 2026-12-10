/* Multi-event step 3: Excel import validation + processing tests.
   Run: node tests/test-event-import-utils.js
   Covers spec DAC-TA-DA-SU-KIEN-20261211.md section 5.4:
   a 6-row file (2 new, 2 reuse, 1 update, 1 error) must classify
   every row correctly and report the error row. */
"use strict";

const assert = require("assert");
const utils = require("../frontend/js/event-import-utils.js");

let passed = 0;
function check(name, fn) {
    return Promise.resolve()
        .then(fn)
        .then(() => { passed += 1; console.log(`ok - ${name}`); })
        .catch(error => {
            console.error(`FAIL - ${name}: ${error.message}`);
            process.exitCode = 1;
        });
}

async function main() {
    await check("normalizeFunctionGroup accepts Vietnamese and English", () => {
        assert.strictEqual(utils.normalizeFunctionGroup("Content"), "content");
        assert.strictEqual(utils.normalizeFunctionGroup("nội dung"), "content");
        assert.strictEqual(utils.normalizeFunctionGroup("Thiết kế"), "design");
        assert.strictEqual(utils.normalizeFunctionGroup("Photo"), "photo");
        assert.strictEqual(utils.normalizeFunctionGroup("chụp ảnh"), "photo");
        assert.strictEqual(utils.normalizeFunctionGroup("Edit"), "edit");
        assert.strictEqual(utils.normalizeFunctionGroup("Kỹ thuật"), null);
        assert.strictEqual(utils.normalizeFunctionGroup(""), null);
    });

    await check("normalizeEventRole defaults empty to member, rejects unknown", () => {
        assert.strictEqual(utils.normalizeEventRole(""), "member");
        assert.strictEqual(utils.normalizeEventRole("Trưởng nhóm"), "leader");
        assert.strictEqual(utils.normalizeEventRole("Thành viên"), "member");
        assert.strictEqual(utils.normalizeEventRole("admin"), null);
    });

    await check("spec 5.4: 6-row file -> 2 created, 2 reused, 1 updated, 1 error", async () => {
        const rawRows = [
            ["Email", "Tên", "Nhóm chức năng", "Vai trò"],
            ["new1@team.vn", "Bạn Mới Một", "Content", "Thành viên"],
            ["new2@team.vn", "Bạn Mới Hai", "Design", "Trưởng nhóm"],
            ["reuse1@team.vn", "", "Photo", "Thành viên"],
            ["reuse2@team.vn", "", "Edit", ""],
            ["update1@team.vn", "", "Content", "Trưởng nhóm"],
            ["bad@team.vn", "Sai Chức Năng", "Kỹ thuật", "Thành viên"]
        ];
        const { rows, errors } = utils.validateImportRows(rawRows);
        assert.strictEqual(rows.length, 5, "5 valid rows");
        assert.strictEqual(errors.length, 1, "1 validation error");
        assert.strictEqual(errors[0].rowNumber, 7, "error is spreadsheet row 7");

        const outcomes = {
            "new1@team.vn": "created",
            "new2@team.vn": "created",
            "reuse1@team.vn": "reused",
            "reuse2@team.vn": "reused",
            "update1@team.vn": "updated"
        };
        const result = await utils.processImportRows(rows, async row => ({
            outcome: outcomes[row.email]
        }));
        assert.strictEqual(result.created, 2);
        assert.strictEqual(result.reused, 2);
        assert.strictEqual(result.updated, 1);
        assert.strictEqual(result.errors.length, 0);
    });

    await check("duplicate email in file errors on the later row", () => {
        const { rows, errors } = utils.validateImportRows([
            ["Email", "Tên", "Nhóm chức năng", "Vai trò"],
            ["a@team.vn", "A", "Content", ""],
            ["A@team.vn", "A2", "Design", ""]
        ]);
        assert.strictEqual(rows.length, 1);
        assert.strictEqual(errors.length, 1);
        assert.strictEqual(errors[0].rowNumber, 3);
        assert.ok(errors[0].reason.includes("dòng 2"));
    });

    await check("missing email/function columns rejected at header", () => {
        const { rows, errors } = utils.validateImportRows([
            ["Tên", "Vai trò"],
            ["A", "Thành viên"]
        ]);
        assert.strictEqual(rows.length, 0);
        assert.strictEqual(errors.length, 1);
        assert.strictEqual(errors[0].rowNumber, 1);
    });

    await check("blank rows skipped; example.com rows rejected", () => {
        const { rows, errors } = utils.validateImportRows([
            ["Email", "Tên", "Nhóm chức năng", "Vai trò"],
            ["", "", "", ""],
            ["ten.thanhvien@example.com", "Ví dụ", "Content", "Thành viên"],
            ["real@team.vn", "Thật", "Photo", ""]
        ]);
        assert.strictEqual(rows.length, 1);
        assert.strictEqual(errors.length, 1);
        assert.strictEqual(errors[0].rowNumber, 3);
    });

    await check("processing errors keep their row numbers", async () => {
        const { rows } = utils.validateImportRows([
            ["Email", "Tên", "Nhóm chức năng", "Vai trò"],
            ["ok@team.vn", "", "Content", ""],
            ["noname@team.vn", "", "Design", ""]
        ]);
        const result = await utils.processImportRows(rows, async row => {
            if (row.email === "noname@team.vn") {
                throw new Error("Thiếu họ tên để tạo tài khoản mới.");
            }
            return { outcome: "reused" };
        });
        assert.strictEqual(result.reused, 1);
        assert.strictEqual(result.errors.length, 1);
        assert.strictEqual(result.errors[0].rowNumber, 3);
    });

    await check("invalid email reported", () => {
        const { rows, errors } = utils.validateImportRows([
            ["Email", "Tên", "Nhóm chức năng", "Vai trò"],
            ["khong-phai-email", "A", "Content", ""]
        ]);
        assert.strictEqual(rows.length, 0);
        assert.strictEqual(errors.length, 1);
        assert.strictEqual(errors[0].rowNumber, 2);
    });

    console.log(`\n${passed} tests passed`);
    if (process.exitCode) console.error("SOME TESTS FAILED");
}

main();
