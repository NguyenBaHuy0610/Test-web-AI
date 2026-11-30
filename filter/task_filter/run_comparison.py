"""
So sánh các cách lọc "việc này có thuộc ban Multimedia không?" (Multimedia = content, thiết kế, quay, chụp, dựng video)
  A. Lọc từ khóa
  B. TF-IDF (n-gram ký tự) + Logistic Regression
  C. TF-IDF (từ) + Naive Bayes
  D. Kết hợp: từ khóa là đặc trưng trong cùng Logistic Regression với TF-IDF  (bản đang dùng trên web)
Chạy:  pip install scikit-learn   rồi   python run_comparison.py
Chỉ số tính cho nhóm "Multimedia" (nhãn 1), cross-validation 5 phần x lặp 5 lần.

Thêm phần "từ khóa thiếu": bỏ ngẫu nhiên 30% / 50% từ khóa để mô phỏng việc danh sách từ khóa chưa đủ cho task đặc thù.
"""
import csv, random, sys, time
from pathlib import Path
import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.naive_bayes import MultinomialNB
from sklearn.pipeline import make_pipeline
from sklearn.model_selection import RepeatedStratifiedKFold
from sklearn.metrics import precision_recall_fscore_support
import core

CSV = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("task_labels.csv")

def tfidf_lr(): return make_pipeline(TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4), sublinear_tf=True),
                                     LogisticRegression(max_iter=2000, class_weight="balanced", C=5))
def tfidf_nb(): return make_pipeline(TfidfVectorizer(analyzer="word", ngram_range=(1, 2), sublinear_tf=True), MultinomialNB(alpha=0.3))

NAMES = ["A. Từ khóa", "B. TF-IDF + Logistic Regression", "C. TF-IDF + Naive Bayes", "D. Kết hợp (từ khóa + TF-IDF)"]

def fit_predict(name, Xtr, ytr, Xte, media=None, other=None):
    if name == NAMES[0]: return core.keyword_predict(Xte, media, other)
    if name == NAMES[1]: return tfidf_lr().fit(Xtr, ytr).predict(Xte)
    if name == NAMES[2]: return tfidf_nb().fit(Xtr, ytr).predict(Xte)
    if name == NAMES[3]: return core.predict_D(core.fit_D(Xtr, ytr, media, other), Xte, media, other)

def prf(yt, yp):
    p, r, f, _ = precision_recall_fscore_support(yt, yp, labels=[1], zero_division=0)
    return p[0], r[0], f[0]

def avg(pairs):
    return np.array([prf(a, b) for a, b in pairs if len(a)]).mean(axis=0)

def drop(lst, frac, seed):
    rnd = random.Random(seed); return [t for t in lst if rnd.random() > frac]

if __name__ == "__main__":
    with open(CSV, encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    X = np.array([r["name"] for r in rows]); y = np.array([int(r["label"]) for r in rows]); hard = np.array([int(r["hard"]) for r in rows])
    print(f"Dữ liệu: {len(y)} task | {y.sum()} Multimedia | {(y==0).sum()} không | {hard.sum()} ca khó\n")

    cv = RepeatedStratifiedKFold(n_splits=5, n_repeats=5, random_state=42)
    res = {n: {"all": [], "hard": [], "ms": [], "wrong": {}} for n in NAMES}
    for tr, te in cv.split(X, y):
        for n in NAMES:
            t0 = time.perf_counter(); yp = fit_predict(n, X[tr], y[tr], X[te]); dt = (time.perf_counter() - t0) * 1000 / len(te)
            res[n]["ms"].append(dt)
            res[n]["all"].append((y[te], yp)); res[n]["hard"].append((y[te][hard[te] == 1], yp[hard[te] == 1]))
            for name_, t_, p_ in zip(X[te], y[te], yp):
                if t_ != p_: res[n]["wrong"][name_] = res[n]["wrong"].get(name_, 0) + 1

    print(f"{'Phương pháp':36} {'Precision':>9} {'Recall':>7} {'F1':>6}  | {'F1 (ca khó)':>11} | {'ms/task':>7}")
    print("-" * 92)
    for n in NAMES:
        p, r, f = avg(res[n]["all"]); fh = avg(res[n]["hard"])[2]
        print(f"{n:36} {p:9.3f} {r:7.3f} {f:6.3f}  | {fh:11.3f} | {np.mean(res[n]['ms']):7.3f}")

    print("\nKhi danh sách từ khóa THIẾU (bỏ ngẫu nhiên một phần, trung bình 4 lần bốc) - F1 của A và D:")
    for frac in (0.3, 0.5):
        fa, fd = [], []
        for seed in range(4):
            M, O = drop(core.MEDIA, frac, seed), drop(core.OTHER, frac, seed + 100)
            for n, store in ((NAMES[0], fa), (NAMES[3], fd)):
                store.append(avg([(y[te], fit_predict(n, X[tr], y[tr], X[te], M, O)) for tr, te in cv.split(X, y)])[2])
        print(f"  bỏ {int(frac*100)}% từ khóa:  A = {np.mean(fa):.3f}   D = {np.mean(fd):.3f}")

    best = NAMES[3]
    print(f"\nCác task bị phân loại SAI nhiều nhất của '{best}' (số lần sai / 25 lượt thử):")
    for name_, c in sorted(res[best]["wrong"].items(), key=lambda kv: -kv[1])[:12]:
        print(f"  {c:2d}  {name_}   (nhãn đúng = {int(y[list(X).index(name_)])})")
