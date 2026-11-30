/**
 * TaskFilter — bộ lọc "task này có thuộc ban Multimedia không?" (JS thuần).
 *
 * Port chính xác của filter/task_filter/core.py, phương pháp D:
 *   TF-IDF n-gram ký tự (char_wb 2-4, sublinear tf, L2 norm) + 4 đặc trưng
 *   từ khóa, đưa chung vào MỘT Logistic Regression.
 * Model đã huấn luyện nằm trong window.TASK_FILTER_MODEL, sinh bởi
 * filter/task_filter/train_export.py (đừng sửa tay file model).
 *
 * Ngưỡng vận hành: THRESHOLD = 0.1 — chỉ lọc bỏ task khi P(Multimedia) < 0.1,
 * tức model rất chắc task đó KHÔNG thuộc Multimedia. Task ở vùng lưng chừng
 * (vd 0.3-0.5) vẫn được giữ lại để người dùng quyết.
 *
 * Nếu model chưa được nạp (file task-filter-model.js thiếu/lỗi) thì bộ lọc
 * tự tắt: mọi task đều được giữ lại, không làm vỡ timeline.
 */
(function () {
    "use strict";

    var THRESHOLD = 0.1;

    // ---- tiện ích ----
    function sigmoid(z) {
        if (z >= 0) {
            var e = Math.exp(-z);
            return 1 / (1 + e);
        }
        var e2 = Math.exp(z);
        return e2 / (1 + e2);
    }

    // norm() trong core.py: hạ chữ, đ -> d, bỏ dấu (NFD + strip Mn),
    // ký tự không phải a-z0-9 thành khoảng trắng. Dùng cho đếm từ khóa.
    function norm(s) {
        return String(s == null ? "" : s)
            .toLowerCase()
            .replace(/đ/g, "d")
            .normalize("NFD")
            .replace(/\p{Mn}/gu, "")
            .replace(/[^a-z0-9]+/g, " ")
            .trim();
    }

    // hits() trong core.py: đếm số từ khóa xuất hiện ở đầu từ
    // (" " + từ khóa có mặt trong " " + văn bản đã chuẩn hóa + " ").
    function hits(text, terms) {
        var p = " " + norm(text) + " ";
        var count = 0;
        for (var i = 0; i < terms.length; i++) {
            if (p.indexOf(" " + terms[i]) !== -1) count++;
        }
        return count;
    }

    // kw_features() trong core.py, đã nhân KW_WEIGHT.
    function kwFeatures(text, model) {
        var m = hits(text, model.media_terms || []);
        var o = hits(text, model.other_terms || []);
        var w = model.kw_weight || 1;
        return [
            Math.min(m, 3) * w,
            Math.min(o, 3) * w,
            (m > 0 ? 1 : 0) * w,
            (o > 0 ? 1 : 0) * w
        ];
    }

    // N-gram ký tự kiểu char_wb của scikit-learn, sao y
    // CountVectorizer._char_wb_ngrams (kể cả luật từ ngắn: từ đã đệm mà
    // ngắn hơn n thì chỉ tính 1 lần rồi dừng với các n lớn hơn).
    function charWbNgrams(text) {
        var cleaned = String(text).normalize("NFC").toLowerCase().replace(/\s+/g, " ");
        var words = cleaned.split(" ").filter(function (w) { return w.length > 0; });
        var counts = new Map();
        for (var wi = 0; wi < words.length; wi++) {
            var padded = " " + words[wi] + " ";
            var wLen = padded.length;
            for (var n = 2; n <= 4; n++) {
                var offset = 0;
                addGram(padded.slice(offset, offset + n));
                while (offset + n < wLen) {
                    offset++;
                    addGram(padded.slice(offset, offset + n));
                }
                if (offset === 0) break; // từ ngắn: chỉ tính 1 lần rồi dừng
            }
        }
        function addGram(g) {
            counts.set(g, (counts.get(g) || 0) + 1);
        }
        return counts;
    }

    var vocabIndex = null;
    function getVocabIndex(model) {
        if (vocabIndex) return vocabIndex;
        vocabIndex = new Map();
        var vocab = model.vocab || [];
        for (var i = 0; i < vocab.length; i++) vocabIndex.set(vocab[i], i);
        return vocabIndex;
    }

    function model() {
        return (typeof window !== "undefined" && window.TASK_FILTER_MODEL) || null;
    }

    // Điểm P(Multimedia) của một tên task (0..1). Trả về null nếu chưa có model.
    function score(name) {
        var m = model();
        if (!m) return null;
        var text = String(name == null ? "" : name);
        var counts = charWbNgrams(text);
        var index = getVocabIndex(m);
        var idf = m.idf || [];
        var coef = m.coef || [];
        // TF-IDF: tf = 1 + ln(count) (sublinear), nhân idf, chuẩn hóa L2.
        var vals = [];
        var sumSq = 0;
        counts.forEach(function (c, g) {
            var idx = index.get(g);
            if (idx === undefined) return;
            var v = (1 + Math.log(c)) * (idf[idx] || 0);
            vals.push([idx, v]);
            sumSq += v * v;
        });
        var len = Math.sqrt(sumSq);
        var z = m.intercept || 0;
        if (len > 0) {
            for (var i = 0; i < vals.length; i++) {
                z += (vals[i][1] / len) * (coef[vals[i][0]] || 0);
            }
        }
        var kw = kwFeatures(text, m);
        var kwCoef = m.kw_coef || [];
        for (var j = 0; j < kw.length; j++) {
            z += kw[j] * (kwCoef[j] || 0);
        }
        return sigmoid(z);
    }

    // Phân loại một tên task: { score, multimedia }.
    // multimedia = true khi score >= THRESHOLD (task được giữ lại).
    function classify(name) {
        var s = score(name);
        if (s === null) return { score: null, multimedia: true }; // chưa có model: giữ lại
        return { score: s, multimedia: s >= THRESHOLD };
    }

    // Lọc một danh sách task (mỗi task có trường name): trả về
    // { kept, removed } — removed gồm { task, score } để báo cho người dùng.
    function filterTasks(tasks) {
        var kept = [];
        var removed = [];
        (tasks || []).forEach(function (t) {
            var name = (t && (t.name || t.task_title)) || "";
            var r = classify(name);
            if (r.multimedia) kept.push(t);
            else removed.push({ task: t, score: r.score });
        });
        return { kept: kept, removed: removed };
    }

    window.TaskFilter = {
        THRESHOLD: THRESHOLD,
        isReady: function () { return !!model(); },
        score: score,
        classify: classify,
        filterTasks: filterTasks
    };
})();
