// In điểm của bộ lọc JS cho danh sách tên task đọc từ stdin (JSON mảng) - dùng để kiểm tra khớp với Python.
global.window = global;
const path = require("path");
const js = path.join(__dirname, "..", "..", "frontend", "js");
require(path.join(js, "task-filter-model.js")); require(path.join(js, "task-filter.js"));
let buf = ""; process.stdin.on("data", d => buf += d).on("end", () => {
    const names = JSON.parse(buf);
    console.log(JSON.stringify(names.map(n => window.TaskFilter.classify(n).score)));
});
