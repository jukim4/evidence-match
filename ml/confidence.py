"""
확신 있는 칸만 본 정확도와 커버리지 (12/15). 롤링 검증만, 시험 세트(2023~2024) 미사용.
  python -I ml/confidence.py
입력: data/features.json (t <= 2022 행만) / 출력: tests/results/confidence.json, confidence.md

롤링 검증: t = 2019~2022, (안의 시작 연도~t-1)년으로 학습 → t년 예측, 네 해를 합쳐 계산.
세 칸(화면과 같음): 잎 비율 >= 60% 성장 쪽(1로 예측), < 40% 비성장 쪽(0으로 예측), 그 사이 판단 어려움.
  커버리지 = 성장 쪽 + 비성장 쪽 비율, 확신 칸 정확도 = 그 행들만의 정확도.
공정한 비교: 같은 커버리지의 기준선 = |rel_g1|이 큰 순서로 같은 비율만큼 골라 rel_g1 > 0이면 성장으로 예측.
"""
import json
import os

import numpy as np
from sklearn.tree import DecisionTreeClassifier

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FOLDS = [2019, 2020, 2021, 2022]
PLANS = {
    "A": {"features": ["g1", "g1_prev", "margin", "margin_chg", "profit", "rel_g1"], "start": 2016},
    "B": {"features": ["g1", "g3", "margin", "margin_chg", "profit", "rel_g1"], "start": 2018},
}
CURRENT = ("B", 4)  # 지금 화면 모델 설정


def load():
    with open(os.path.join(ROOT, "data", "features.json"), encoding="utf-8") as f:
        rows = [r for r in json.load(f)["rows"] if r["label"] is not None and r["year"] <= 2022]
    assert max(r["year"] for r in rows) <= 2022
    return rows


def matrix(rows, feats):
    X = np.array([[np.nan if r["features"][k] is None else float(r["features"][k]) for k in feats] for r in rows], dtype=float)
    return X, np.array([r["label"] for r in rows], dtype=int)


def pct(x):
    return "-" if x is None else f"{x * 100:.1f}%"


def evaluate(rows, plan, depth):
    cfg = PLANS[plan]
    ratio, y, rel = [], [], []
    per_year = {}
    for t in FOLDS:
        tr = [r for r in rows if cfg["start"] <= r["year"] < t]
        va = [r for r in rows if r["year"] == t]
        Xtr, ytr = matrix(tr, cfg["features"])
        Xva, yva = matrix(va, cfg["features"])
        m = DecisionTreeClassifier(max_depth=depth, min_samples_leaf=20, random_state=0).fit(Xtr, ytr)
        p = m.predict_proba(Xva)[:, 1]
        ratio += list(p)
        y += list(yva)
        rel += [np.nan if r["features"]["rel_g1"] is None else r["features"]["rel_g1"] for r in va]
        up, down = p >= 0.6, p < 0.4
        conf = up | down
        per_year[str(t)] = {
            "n": len(va),
            "coverage": round(float(conf.mean()), 4),
            "confident_acc": round(float(np.mean(np.where(up, 1, 0)[conf] == yva[conf])), 4) if conf.any() else None,
        }
    ratio, y, rel = np.array(ratio), np.array(y), np.array(rel)
    up, down = ratio >= 0.6, ratio < 0.4
    mid = ~(up | down)
    conf = up | down
    pred_all = (ratio > 0.5).astype(int)
    res = {
        "plan": plan,
        "depth": depth,
        "n": int(len(y)),
        "overall_acc": round(float(np.mean(pred_all == y)), 4),
        "bands": {
            "성장 쪽": {"n": int(up.sum()), "share": round(float(up.mean()), 4), "acc": round(float(np.mean(y[up] == 1)), 4) if up.any() else None},
            "판단 어려움": {"n": int(mid.sum()), "share": round(float(mid.mean()), 4), "acc_at_50": round(float(np.mean(pred_all[mid] == y[mid])), 4) if mid.any() else None},
            "비성장 쪽": {"n": int(down.sum()), "share": round(float(down.mean()), 4), "acc": round(float(np.mean(y[down] == 0)), 4) if down.any() else None},
        },
        "coverage": round(float(conf.mean()), 4),
        "confident_acc": round(float(np.mean(up[conf].astype(int) == y[conf])), 4) if conf.any() else None,
        "per_year": per_year,
    }
    # 같은 커버리지의 기준선: |rel_g1| 큰 순서로 같은 개수
    k = int(conf.sum())
    ok = ~np.isnan(rel)
    idx = np.where(ok)[0][np.argsort(-np.abs(rel[ok]))][:k]
    res["baseline_same_coverage_acc"] = round(float(np.mean((rel[idx] > 0).astype(int) == y[idx])), 4) if k else None
    res["baseline_overall_acc"] = round(float(np.mean(np.where(ok, rel > 0, False).astype(int) == y)), 4)
    return res


def main():
    rows = load()
    results = [evaluate(rows, p, d) for p in PLANS for d in (3, 4)]
    md = [
        "# 확신 있는 칸만 본 정확도와 커버리지 (롤링 검증 t=2019~2022 합산, 시험 세트 미사용)",
        "",
        "| 안 | 깊이 | 전체 정확도(50% 기준) | 커버리지 | 확신 칸 정확도 | 같은 커버리지 기준선 | 성장 쪽 (비율·정확도) | 비성장 쪽 (비율·정확도) | 판단 어려움 비율 |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for r in results:
        b = r["bands"]
        mark = " (지금 화면)" if (r["plan"], r["depth"]) == CURRENT else ""
        md.append(
            f"| {r['plan']}{mark} | {r['depth']} | {pct(r['overall_acc'])} | {pct(r['coverage'])} | {pct(r['confident_acc'])} | {pct(r['baseline_same_coverage_acc'])} | "
            f"{pct(b['성장 쪽']['share'])} · {pct(b['성장 쪽']['acc'])} | {pct(b['비성장 쪽']['share'])} · {pct(b['비성장 쪽']['acc'])} | {pct(b['판단 어려움']['share'])} |"
        )
    cur = next(r for r in results if (r["plan"], r["depth"]) == CURRENT)
    md += ["", f"기준선 전체 정확도: {pct(cur['baseline_overall_acc'])}. 지금 설정의 해별 커버리지·확신 칸 정확도: " + ", ".join(f"{t} {pct(v['coverage'])}·{pct(v['confident_acc'])}" for t, v in cur["per_year"].items())]
    with open(os.path.join(ROOT, "tests", "results", "confidence.json"), "w", encoding="utf-8") as f:
        json.dump(results, f, ensure_ascii=False, indent=1)
    with open(os.path.join(ROOT, "tests", "results", "confidence.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(md) + "\n")
    print("\n".join(md))


if __name__ == "__main__":
    main()
