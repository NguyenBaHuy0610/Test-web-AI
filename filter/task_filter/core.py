"""
Lõi lọc "việc này có thuộc ban Multimedia không?" — dùng chung cho run_comparison.py và train_export.py.

Ban Multimedia = 5 mảng: content, thiết kế, quay, chụp, dựng video.

Phương pháp D (đang dùng trên web): TF-IDF n-gram ký tự + 4 đặc trưng từ khóa, đưa chung vào MỘT Logistic Regression.
Từ khóa không còn "quyết định cứng" mà là đặc trưng có trọng số, nên khi gặp task đặc thù không có từ khóa
thì phần TF-IDF vẫn quyết định được.
"""
import re, unicodedata
import numpy as np
from scipy.sparse import hstack, csr_matrix
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression

def norm(s):
    s = unicodedata.normalize("NFD", str(s).lower().replace("đ", "d"))
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return re.sub(r"[^a-z0-9]+", " ", s).strip()

# ---- bộ từ khóa (nguồn duy nhất; train_export.py xuất sang JS để web dùng đúng bộ này) ----
MEDIA = [
 # thiết kế
 "thiet ke","poster","banner","flyer","to roi","an pham","ap phich","infographic","logo","nhan dien thuong hieu","avatar",
 "thumbnail","anh bia","cover","mockup","sticker","gif","minh hoa","slide",
 # chụp
 "chup","retouch","chinh sua anh","bien tap anh","photobooth","hinh anh",
 # quay
 "quay","ghi hinh","flycam","may quay","livestream","phat truc tiep","thu am","podcast",
 # dựng video
 "video","clip","reels","teaser","recap","highlight","aftermovie","dung video","dung clip","dung teaser","dung phim",
 "hau ky","bien tap video","chinh sua video","phu de","motion","animation","nhac nen",
 # content
 "content","noi dung gioi thieu","noi dung truyen thong","viet bai","bai pr","bai tong ket","bai dang","caption",
 "kich ban video","thong cao bao chi","viet thu"]
OTHER = ["dat phong","thue phong","an uong","catering","tea break","coffee break","tiec tra","suat an","nuoc uong","giai khat",
 "dia diem","le tan","check in","checkin","diem danh","dang ky","don dang ky","danh sach","thu moi","thu cam on","moi dien gia",
 "lien he","xac nhan","dien gia","tai lieu","giao trinh","bai giang","giao an","noi dung dao tao","de thi","cham bai","khao sat",
 "danh gia","hop","tap duot","tap huan","hop dong","kinh phi","du toan","thanh toan","tai chinh","quyet toan","chi phi","mua",
 "van chuyen","di chuyen","khach san","luu tru","bao hiem","hau can","ve sinh","bao ve","an ninh","phong chay","in an","in giay",
 "photocopy","trang tri","thiet bi","may chieu","ban ghe","thue xe","dat xe","giay phep","phan cong","tuyen","tinh nguyen","kit",
 "phan thuong","qua luu niem","hoa va","kiem ke","kiem tra","don dep","hoan tra","phat the","thu phi","van hanh","gui","bao cao",
 "kich ban chuong trinh"]
def hits(text, terms):
    p = f" {norm(text)} "
    return sum(1 for t in terms if f" {t}" in p)

def keyword_predict(texts, media=None, other=None):
    media = MEDIA if media is None else media; other = OTHER if other is None else other
    return np.array([0 if (hits(t, media) == 0 and hits(t, other) > 0) else 1 for t in texts])

# ---- D: TF-IDF + đặc trưng từ khóa trong cùng một Logistic Regression ----
KW_WEIGHT = 3.0
C_REG = 5

def preprocess(s):
    return unicodedata.normalize("NFC", str(s)).lower()

def kw_features(texts, media=None, other=None):
    media = MEDIA if media is None else media; other = OTHER if other is None else other
    rows = []
    for t in texts:
        m, o = hits(t, media), hits(t, other)
        rows.append([min(m, 3), min(o, 3), float(m > 0), float(o > 0)])
    return np.array(rows, float) * KW_WEIGHT

def fit_D(texts, labels, media=None, other=None):
    vec = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4), sublinear_tf=True, preprocessor=preprocess)
    A = vec.fit_transform(texts)
    K = csr_matrix(kw_features(texts, media, other))
    clf = LogisticRegression(max_iter=3000, class_weight="balanced", C=C_REG).fit(hstack([A, K]).tocsr(), labels)
    return vec, clf

def predict_D(model, texts, media=None, other=None):
    vec, clf = model
    X = hstack([vec.transform(texts), csr_matrix(kw_features(texts, media, other))]).tocsr()
    return clf.predict(X)

def predict_proba_D(model, texts, media=None, other=None):
    vec, clf = model
    X = hstack([vec.transform(texts), csr_matrix(kw_features(texts, media, other))]).tocsr()
    return clf.predict_proba(X)[:, 1]
