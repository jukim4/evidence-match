"""
원인 진단 (12/15): 성적이 낮은 게 "학습 문제"인지 "정보 부족"인지. 오프라인, 키·네트워크 없음.
  python -I ml/diagnose.py
입력: data/features.json 중 t <= 2022 행만 (시험 세트 2023~2024는 읽자마자 버린다. 아래 assert로 확인)
출력: tests/results/diagnose.json, tests/results/diagnose.md
train_tree.py·화면은 바꾸지 않는다. 여기 결과로 시험 세트를 다시 평가하지 않는다.

롤링 검증: t = 2019, 2020, 2021, 2022 각각에 대해 (안의 시작 연도 ~ t-1)년 행으로 학습 → t년 행 예측. 네 번의 평균으로 본다.
  t-1년 행의 라벨은 t년 매출 증가율이라 t년 예측 시점(t+1년 봄)에는 이미 알 수 있다 → 미래 정보 없음.
특징은 지금 그대로: A안 g1, g1_prev, margin, margin_chg, profit, rel_g1 (2016~) / B안 g1, g3, margin, margin_chg, profit, rel_g1 (2018~).
기준선: rel_g1 > 0 이면 성장 (train_tree.py와 같음). 참고로 "항상 비성장"(다수 클래스)도 함께 보인다.
"""
import json
import math
import os

import numpy as np
import sklearn
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.tree import DecisionTreeClassifier

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LAST_ALLOWED = 2022  # 시험 세트(2023~2024)는 쓰지 않는다
FOLDS = [2019, 2020, 2021, 2022]
PLANS = {
    "A": {"features": ["g1", "g1_prev", "margin", "margin_chg", "profit", "rel_g1"], "start": 2016},
    "B": {"features": ["g1", "g3", "margin", "margin_chg", "profit", "rel_g1"], "start": 2018},
}
ALL_FEATURES = ["g1", "g1_prev", "g3", "margin", "margin_chg", "profit", "rel_g1"]
LABELS = {
    "g1": "매출 증가율(1년)",
    "g1_prev": "작년 매출 증가율",
    "g3": "매출 증가율(3년 연평균)",
    "margin": "영업이익률",
    "margin_chg": "영업이익률 변화",
    "profit": "순이익 흑자",
    "rel_g1": "업종 중앙값 대비 매출 증가율",
}


def load():
    with open(os.path.join(ROOT, "data", "features.json"), encoding="utf-8") as f:
        rows = [r for r in json.load(f)["rows"] if r["label"] is not None and r["year"] <= LAST_ALLOWED]
    assert max(r["year"] for r in rows) <= LAST_ALLOWED, "시험 세트 행이 들어왔습니다"
    return rows


def matrix(rows, feats):
    X = np.array([[np.nan if r["features"][k] is None else float(r["features"][k]) for k in feats] for r in rows], dtype=float)
    y = np.array([r["label"] for r in rows], dtype=int)
    return X, y


def baseline_pred(rows):
    return np.array([1 if (r["features"]["rel_g1"] is not None and r["features"]["rel_g1"] > 0) else 0 for r in rows], dtype=int)


# ───── 모델 ─────
def tree(depth, leaf=20):
    return lambda: DecisionTreeClassifier(max_depth=depth, min_samples_leaf=leaf, random_state=0)


def logistic(C=1.0):
    # 결측: 중앙값으로 채우고 "결측이었음" 표시 열을 더한다 → 표준화 → 로지스틱 회귀
    return lambda: make_pipeline(SimpleImputer(strategy="median", add_indicator=True), StandardScaler(), LogisticRegression(C=C, max_iter=2000))


MODELS = {
    "결정 트리 깊이 3": tree(3),
    "결정 트리 깊이 4": tree(4),
    "결정 트리 깊이 5": tree(5),
    "결정 트리 깊이 8": tree(8),
    "로지스틱 회귀 (기본 C=1)": logistic(1.0),
    "로지스틱 회귀 (C=0.05, 규제 강하게)": logistic(0.05),
    "랜덤 포레스트 (기본)": lambda: RandomForestClassifier(random_state=0, n_jobs=-1),
    "랜덤 포레스트 (나무 300, 잎 최소 20)": lambda: RandomForestClassifier(n_estimators=300, min_samples_leaf=20, max_features="sqrt", random_state=0, n_jobs=-1),
    "HistGradientBoosting (기본)": lambda: HistGradientBoostingClassifier(random_state=0),
    "HistGradientBoosting (학습률 0.05, 깊이 3, 잎 최소 50, L2 1)": lambda: HistGradientBoostingClassifier(
        learning_rate=0.05, max_iter=200, max_depth=3, min_samples_leaf=50, l2_regularization=1.0, random_state=0
    ),
}


def rolling(rows, feats, start, make=None, k=None, predict=None):
    """롤링 검증. make: 모델 만드는 함수, predict: 학습 없이 행 → 예측(기준선). k: 최근 k개 학습 연도만 (None이면 전부)."""
    folds = []
    for t in FOLDS:
        years = list(range(start, t))
        if k is not None:
            if len(years) < k:
                continue  # 학습 연도가 k개보다 적은 해는 뺀다
            years = years[-k:]
        tr = [r for r in rows if r["year"] in years]
        va = [r for r in rows if r["year"] == t]
        if not tr or not va:
            continue
        Xva, yva = matrix(va, feats)
        if predict is not None:
            p_va = predict(va)
            train_acc = None
        else:
            Xtr, ytr = matrix(tr, feats)
            m = make().fit(Xtr, ytr)
            p_va = m.predict(Xva)
            train_acc = float(np.mean(m.predict(Xtr) == ytr))
        folds.append({"t": t, "train_years": [years[0], years[-1]], "n_train": len(tr), "n_valid": len(va), "train_acc": train_acc, "valid_acc": float(np.mean(p_va == yva)), "correct": int(np.sum(p_va == yva))})
    if not folds:
        return None
    va = np.array([f["valid_acc"] for f in folds])
    tr = [f["train_acc"] for f in folds if f["train_acc"] is not None]
    n = sum(f["n_valid"] for f in folds)
    pooled = sum(f["correct"] for f in folds) / n
    return {
        "folds": folds,
        "valid_mean": round(float(va.mean()), 4),
        "valid_min": round(float(va.min()), 4),
        "valid_max": round(float(va.max()), 4),
        "valid_pooled": round(pooled, 4),
        "valid_se": round(math.sqrt(pooled * (1 - pooled) / n), 4),  # 합친 검증 행 기준 표준오차 (참고)
        "train_mean": round(float(np.mean(tr)), 4) if tr else None,
        "n_folds": len(folds),
    }


def pct(x):
    return "-" if x is None else f"{x * 100:.1f}%"


def main():
    rows = load()
    out = {"sklearn": sklearn.__version__, "folds": FOLDS, "note": "시험 세트(2023~2024) 미사용", "positive_rate": {}}
    for t in FOLDS:
        out["positive_rate"][str(t)] = round(float(np.mean([r["label"] for r in rows if r["year"] == t])), 4)
    md = [f"# 원인 진단 (롤링 검증 t={FOLDS[0]}~{FOLDS[-1]}, 시험 세트 미사용)", "", f"scikit-learn {sklearn.__version__}. 검증 해의 실제 성장(라벨 1) 비율: " + ", ".join(f"{t} {pct(v)}" for t, v in out["positive_rate"].items()), ""]

    refs = {}
    for plan, cfg in PLANS.items():
        refs[plan] = {
            "기준선 (올해 업종 대비 성장 → 내년 성장)": rolling(rows, cfg["features"], cfg["start"], predict=baseline_pred),
            "항상 비성장 (참고)": rolling(rows, cfg["features"], cfg["start"], predict=lambda rs: np.zeros(len(rs), dtype=int)),
        }

    # 1·2. 과소적합/과적합 + 모델 비교
    out["models"] = {}
    md += ["## 1·2. 모델별 학습 정확도와 롤링 검증 정확도", "", "| 안 | 모델 | 학습 정확도(평균) | 검증 정확도(평균) | 검증 최저~최고 | 차이(학습−검증) |", "|---|---|---|---|---|---|"]
    for plan, cfg in PLANS.items():
        out["models"][plan] = {}
        for name, r in refs[plan].items():
            out["models"][plan][name] = r
            md.append(f"| {plan} | {name} | - | {pct(r['valid_mean'])} | {pct(r['valid_min'])}~{pct(r['valid_max'])} | - |")
        for name, make in MODELS.items():
            r = rolling(rows, cfg["features"], cfg["start"], make=make)
            out["models"][plan][name] = r
            md.append(f"| {plan} | {name} | {pct(r['train_mean'])} | {pct(r['valid_mean'])} | {pct(r['valid_min'])}~{pct(r['valid_max'])} | {(r['train_mean'] - r['valid_mean']) * 100:+.1f}%p |")
            print(f"[{plan}] {name}: 학습 {pct(r['train_mean'])} · 검증 {pct(r['valid_mean'])}")
    se = out["models"]["A"]["기준선 (올해 업종 대비 성장 → 내년 성장)"]["valid_se"]
    md += ["", f"참고: 검증 행 약 {sum(f['n_valid'] for f in out['models']['A']['결정 트리 깊이 3']['folds']):,}개를 합친 정확도의 표준오차는 약 {se * 100:.1f}%p (차이 2%p 안쪽은 우연과 구별하기 어렵다).", ""]

    # 3. 학습 곡선
    out["learning_curve"] = {}
    md += ["## 3. 학습 곡선: 최근 몇 년으로 학습하나 (롤링 검증 평균, 괄호는 쓸 수 있던 검증 해 수)", "", "| 안 | 모델 | 1년 | 2년 | 4년 | 전부 |", "|---|---|---|---|---|---|"]
    for plan, cfg in PLANS.items():
        out["learning_curve"][plan] = {}
        for name in ["결정 트리 깊이 4", "로지스틱 회귀 (기본 C=1)", "HistGradientBoosting (학습률 0.05, 깊이 3, 잎 최소 50, L2 1)"]:
            cells = {}
            for k in [1, 2, 4, None]:
                cells["전부" if k is None else f"{k}년"] = rolling(rows, cfg["features"], cfg["start"], make=MODELS[name], k=k)
            out["learning_curve"][plan][name] = cells
            md.append(f"| {plan} | {name} | " + " | ".join("-" if v is None else f"{pct(v['valid_mean'])} ({v['n_folds']})" for v in cells.values()) + " |")
    md += ["", "B안은 2018년부터라 4년 학습은 t=2022 한 해만 가능하다. A안은 2016년부터라 4년 학습은 t=2020~2022.", ""]

    # 4. 특징 하나씩
    out["single_feature"] = {}
    md += ["## 4. 특징 하나만으로 만든 얕은 트리 (깊이 2, 잎 최소 20)", "", "| 특징 | 학습 시작 | 학습 정확도 | 검증 정확도(평균) | 검증 최저~최고 |", "|---|---|---|---|---|"]
    for f in ALL_FEATURES:
        start = 2018 if f == "g3" else 2016  # g3는 2018년부터 값이 있다
        r = rolling(rows, [f], start, make=tree(2))
        out["single_feature"][f] = r
        md.append(f"| {LABELS[f]} ({f}) | {start} | {pct(r['train_mean'])} | {pct(r['valid_mean'])} | {pct(r['valid_min'])}~{pct(r['valid_max'])} |")
        print(f"[특징] {f}: 검증 {pct(r['valid_mean'])}")
    base_a = refs["A"]["기준선 (올해 업종 대비 성장 → 내년 성장)"]
    always = refs["A"]["항상 비성장 (참고)"]
    md += ["", f"비교: 기준선(A 기간) {pct(base_a['valid_mean'])}, 항상 비성장 {pct(always['valid_mean'])}.", ""]

    os.makedirs(os.path.join(ROOT, "tests", "results"), exist_ok=True)
    with open(os.path.join(ROOT, "tests", "results", "diagnose.json"), "w", encoding="utf-8") as fp:
        json.dump(out, fp, ensure_ascii=False, indent=1)
    with open(os.path.join(ROOT, "tests", "results", "diagnose.md"), "w", encoding="utf-8") as fp:
        fp.write("\n".join(md) + "\n")
    print("\n" + "\n".join(md))
    print("저장: tests/results/diagnose.json, tests/results/diagnose.md")


if __name__ == "__main__":
    main()
