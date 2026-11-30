"""
Huấn luyện D trên toàn bộ task_labels.csv rồi xuất mô hình sang JavaScript cho web:
    python train_export.py
Ghi ra ../../frontend/js/task-filter-model.js  (file sinh tự động, đừng sửa tay).
Khi sửa task_labels.csv hoặc bộ từ khóa trong core.py: chạy lại lệnh trên rồi deploy lại web.
"""
import csv, json
from pathlib import Path
import numpy as np
import core

HERE = Path(__file__).parent
OUT = HERE.parent.parent / "frontend" / "js" / "task-filter-model.js"

def main():
    with open(HERE / "task_labels.csv", encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    X = [r["name"] for r in rows]; y = np.array([int(r["label"]) for r in rows])
    vec, clf = core.fit_D(X, y)
    nfeat = len(vec.vocabulary_)
    coef = clf.coef_[0]
    vocab = [None] * nfeat
    for gram, idx in vec.vocabulary_.items():
        vocab[idx] = gram
    model = {
        "version": 1,
        "trained_on": len(y),
        "vocab": vocab,                                   # n-gram ký tự (char_wb 2-4), theo thứ tự cột
        "idf": [round(float(v), 6) for v in vec.idf_],
        "coef": [round(float(v), 6) for v in coef[:nfeat]],
        "kw_coef": [round(float(v), 6) for v in coef[nfeat:]],   # 4 đặc trưng từ khóa (đã nhân KW_WEIGHT khi tính)
        "kw_weight": core.KW_WEIGHT,
        "intercept": round(float(clf.intercept_[0]), 6),
        "media_terms": core.MEDIA,
        "other_terms": core.OTHER,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("/* TỰ SINH bởi filter/task_filter/train_export.py - đừng sửa tay */\n"
                   "window.TASK_FILTER_MODEL = " + json.dumps(model, ensure_ascii=False, separators=(",", ":")) + ";\n",
                   encoding="utf-8")
    print(f"Đã ghi {OUT} ({OUT.stat().st_size/1024:.0f} KB): {nfeat} n-gram, huấn luyện trên {len(y)} task")

if __name__ == "__main__":
    main()
