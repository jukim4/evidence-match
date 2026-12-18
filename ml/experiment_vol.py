"""
변동성 정규화 특징 실험 (12/18 사용자 요청). 롤링 검증(2019~2022)만, 시험 연도 행은 읽자마자 버린다. 계획·채택 기준은 개발기록.md 12/18 "변동성 정규화 특징 실험 — 계획" 절(실행 전 고정).
  python -I ml/experiment_vol.py
출력: tests/results/experiment-vol.json·md
"""
import json
import os
import sys

import numpy as np
from sklearn.tree import DecisionTreeClassifier

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from train_q1 import BASES, FOLDS, load, q1_baseline  # noqa: E402
from train_q1x import BUNDLES, FINAL_LAST, FIXED, held  # noqa: E402
from train_tree import MIN_LEAF, export, walk  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
START = 2018
NEW = ["vol_rel", "disp_rel", "est_vol_rel", "est_disp_rel"]
MARGIN = 0.02
MIN_HIST = 3
MIN_IND = 5


def iqr(v):
    q75, q25 = np.percentile(v, [75, 25])
    return float(q75 - q25)


def add_features(rows):
    """새 특징을 행마다 붙인다 (모두 그 행의 예측 시점 이전 값). 라벨 없는 행도 업종 분포 계산에 쓴다"""
    by_co = {}
    for r in rows:
        by_co.setdefault(r["companyId"], []).append(r)
    by_year = {}
    for r in rows:
        by_year.setdefault(r["year"], []).append(r)
    f = lambda r, k: r["features"].get(k)  # noqa: E731
    disp = {}
    for t, rs in by_year.items():
        for k in ("q1_g", "est_rel"):
            allv = [f(r, k) for r in rs if f(r, k) is not None]
            for ind in set(r["industry"] for r in rs):
                same = [f(r, k) for r in rs if r["industry"] == ind and f(r, k) is not None]
                v = same if len(same) >= MIN_IND else allv
                disp[(t, ind, k)] = iqr(v) if len(v) >= 2 else None
    out = []
    for r in rows:
        t = r["year"]
        hist = by_co[r["companyId"]]
        past_q1 = [f(h, "q1_g") for h in hist if h["year"] < t and f(h, "q1_g") is not None]  # t년 1분기까지의 증가율
        past_g1 = [f(h, "g1") for h in hist if h["year"] <= t and f(h, "g1") is not None]  # t년까지의 연간 증가율
        sd_q1 = float(np.std(past_q1, ddof=1)) if len(past_q1) >= MIN_HIST else None
        sd_g1 = float(np.std(past_g1, ddof=1)) if len(past_g1) >= MIN_HIST else None
        q1r, estr = f(r, "q1_rel"), f(r, "est_rel")
        dq, de = disp.get((t, r["industry"], "q1_g")), disp.get((t, r["industry"], "est_rel"))
        div = lambda a, b: None if a is None or not b else a / b  # noqa: E731
        nf = dict(r["features"], vol_rel=div(q1r, sd_q1), disp_rel=div(q1r, dq), est_vol_rel=div(estr, sd_g1), est_disp_rel=div(estr, de))
        out.append(dict(r, features=nf))
    return out


def X(rows, feats):
    return np.array([[np.nan if r["features"].get(k) is None else float(r["features"][k]) for k in feats] for r in rows], dtype=float)


def fold_preds(dev, feats):
    """t마다 (2018~t-1) 학습 → t년 행의 (예측, 잎 비율, 결측 보류)"""
    out = {}
    for t in FOLDS:
        tr = [r for r in dev if START <= r["year"] < t]
        va = [r for r in dev if r["year"] == t]
        m = DecisionTreeClassifier(max_depth=3, min_samples_leaf=MIN_LEAF, random_state=0).fit(X(tr, feats), np.array([r["label"] for r in tr]))
        nodes = export(m, feats)
        for r in va:
            x = {k: r["features"].get(k) for k in feats}
            ratio = walk(nodes, x)["ratio"]
            out[(r["companyId"], t)] = (int(ratio > 0.5), ratio, held(nodes, x))
    return out


def summary(dev, pred):
    accs = {t: float(np.mean([pred[(r["companyId"], t)][0] == r["label"] for r in dev if r["year"] == t])) for t in FOLDS}
    return {"valid_mean": round(float(np.mean(list(accs.values()))), 4), "folds": {str(t): round(a, 4) for t, a in accs.items()}}


def main():
    rows = [r for r in load() if r["year"] <= FINAL_LAST]  # 시험 연도(2023~2024)·2025 행은 버린다 (업종 분포도 같은 t 안에서만 계산)
    assert max(r["year"] for r in rows) <= FINAL_LAST
    rows = add_features(rows)
    dev = [r for r in rows if r["label"] is not None]
    model_feats = BASES[FIXED[0]]["features"] + BUNDLES[FIXED[1]]
    cover = {k: {str(t): round(float(np.mean([r["features"].get(k) is not None for r in dev if r["year"] == t])), 3) for t in FOLDS} for k in NEW}

    # 기준 둘: 지금 설정 모델, 단순 규칙 q1_rel > 0
    cur = fold_preds(dev, model_feats)
    rule = {}
    for t in FOLDS:
        va = [r for r in dev if r["year"] == t]
        for r, p in zip(va, q1_baseline(va)):
            rule[(r["companyId"], t)] = (int(p), None, False)
    refs = {"지금 설정 모델": summary(dev, cur), "단순 규칙 q1_rel > 0": summary(dev, rule)}
    ref_name = max(refs, key=lambda k: refs[k]["valid_mean"])
    ref = refs[ref_name]

    # 판단 어려움 칸 (지금 설정 모델 기준, 화면 규칙: 잎 비율 40~60% 또는 결측 보류)
    unclear = {k for k, (_, ratio, h) in cur.items() if h or 0.4 <= ratio < 0.6}
    lab = {(r["companyId"], r["year"]): r["label"] for r in dev}
    in_unclear = lambda pred: round(float(np.mean([pred[k][0] == lab[k] for k in unclear])), 4)  # noqa: E731

    adds = {k: [k] for k in NEW}
    adds["넷 모두"] = NEW
    cands = []
    for base, feats in [("지금 설정 모델", model_feats), ("단순 규칙(q1_rel 트리)", ["q1_rel"])]:
        for aname, extra in adds.items():
            fs = feats + extra
            pred = fold_preds(dev, fs)
            s = summary(dev, pred)
            diff = {t: s["folds"][t] - ref["folds"][t] for t in s["folds"]}
            ok = s["valid_mean"] >= ref["valid_mean"] + MARGIN - 1e-9 and all(d > 0 for d in diff.values())
            c = {"base": base, "add": aname, "features": fs, **s, "vs_ref": round(s["valid_mean"] - ref["valid_mean"], 4),
                 "folds_above_ref": int(sum(d > 0 for d in diff.values())), "passes": ok, "unclear_acc": in_unclear(pred)}
            cands.append(c)
            print(f"[롤링] {base} + {aname:<12} 평균 {s['valid_mean']*100:.1f}% (" + ", ".join(f"{t} {a*100:.1f}" for t, a in s["folds"].items()) +
                  f") · 기준 대비 {c['vs_ref']*100:+.1f}%p · 기준보다 높은 해 {c['folds_above_ref']}/4 · 판단 어려움 칸 정확도 {c['unclear_acc']*100:.1f}%", flush=True)
    passed = sorted([c for c in cands if c["passes"]], key=lambda c: (-c["valid_mean"], len(c["features"])))
    out = {
        "plan": "개발기록.md 12/18 변동성 정규화 특징 실험 — 계획 (실행 전 고정)",
        "rule": f"롤링 평균 ≥ max(단순 규칙, 지금 설정 모델) + {MARGIN*100:.0f}%p, 네 해 모두 그쪽보다 높음",
        "coverage": cover,
        "references": refs,
        "reference_used": ref_name,
        "unclear_rows": len(unclear),
        "unclear_acc": {"지금 설정 모델": in_unclear(cur), "단순 규칙 q1_rel > 0": in_unclear(rule)},
        "candidates": cands,
        "adopted": passed[0] if passed else None,
    }
    os.makedirs(os.path.join(ROOT, "tests", "results"), exist_ok=True)
    with open(os.path.join(ROOT, "tests", "results", "experiment-vol.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print(f"\n기준: {ref_name} {ref['valid_mean']*100:.1f}% (" + ", ".join(f"{t} {a*100:.1f}" for t, a in ref["folds"].items()) + ")"
          f" · 다른 쪽 " + ", ".join(f"{k} {v['valid_mean']*100:.1f}%" for k, v in refs.items() if k != ref_name))
    print(f"판단 어려움 칸(지금 모델 기준, 롤링 {len(unclear)}행): 지금 모델 {out['unclear_acc']['지금 설정 모델']*100:.1f}% · 단순 규칙 {out['unclear_acc']['단순 규칙 q1_rel > 0']*100:.1f}%")
    print("값 있는 비율: " + " · ".join(f"{k} {min(v.values())*100:.0f}~{max(v.values())*100:.0f}%" for k, v in cover.items()))
    print("채택: " + (f"{passed[0]['base']} + {passed[0]['add']}" if passed else "없음 (채택 기준 미달)"))
    print("저장: tests/results/experiment-vol.json (시험 세트는 읽지 않음)")


if __name__ == "__main__":
    main()
