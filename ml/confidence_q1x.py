"""
확신 칸 정확도 vs 같은 범위 단순 규칙 (12/18 사용자 요청). 모델·선택은 바꾸지 않는다 (계산만).
  python -I ml/confidence_q1x.py
- 모델: 시험한 모델 data/model/tree-q1x.json (2018~2022 학습). 시험 행(2023~2024)에서 화면 규칙으로 확신 칸을 정한다:
  잎 비율 ≥ 60% 성장 쪽, < 40% 비성장 쪽, 단 1분기·계절성 값이 없어 결측 방향으로 판단된 행(held)은 판단 어려움 → 확신 칸에서 뺀다.
- 같은 범위 단순 규칙: 확신 칸과 같은 행 수만큼 |q1_rel|이 큰 시험 행을 고르고(q1_rel 없는 행은 고르지 않음, 같은 값이면 원래 순서),
  q1_rel > 0이면 성장으로 예측한 정확도.
- 차이(모델 − 규칙)의 부트스트랩 95% CI: 시험 행 1,343개를 복원 추출(2,000번, 씨앗 0)하고, 각 표본에서 처음 정한 두 행 묶음 각각의 정확도 차이를 잰다.
  McNemar는 하지 않는다 (두 쪽이 고른 행이 달라 짝이 맞지 않음).
- 결과를 data/model/model-eval-q1x.json의 test.confident_vs_rule에 넣는다.
"""
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from train_q1 import load  # noqa: E402
from train_q1x import TEST, held  # noqa: E402
from train_tree import BOOT, walk  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    with open(os.path.join(ROOT, "data", "model", "tree-q1x.json"), encoding="utf-8") as f:
        tree = json.load(f)
    feats = tree["features"]
    rows = [r for r in load() if r["label"] is not None and r["year"] in TEST]
    y = np.array([r["label"] for r in rows], dtype=int)
    x = [{k: r["features"].get(k) for k in feats} for r in rows]
    ratio = np.array([walk(tree["nodes"], v)["ratio"] for v in x])
    hold = np.array([held(tree["nodes"], v) for v in x])
    pred = (ratio > 0.5).astype(int)
    conf = ((ratio >= 0.6) | (ratio < 0.4)) & ~hold
    k = int(conf.sum())

    q = np.array([np.nan if r["features"].get("q1_rel") is None else float(r["features"]["q1_rel"]) for r in rows])
    has = ~np.isnan(q)
    if has.sum() < k:
        sys.exit(f"[중단] q1_rel 있는 시험 행({int(has.sum())})이 확신 칸({k})보다 적습니다.")
    order = sorted(np.where(has)[0], key=lambda i: -abs(q[i]))  # 안정 정렬: 같으면 원래 순서
    pick = np.zeros(len(rows), dtype=bool)
    pick[order[:k]] = True
    rule = (np.nan_to_num(q) > 0).astype(int)

    ok_m = (pred == y) & conf
    ok_r = (rule == y) & pick
    acc_m = float(ok_m.sum() / conf.sum())
    acc_r = float(ok_r.sum() / pick.sum())
    rng = np.random.default_rng(0)
    boots = []
    for _ in range(BOOT):
        i = rng.integers(0, len(rows), len(rows))
        boots.append(ok_m[i].sum() / conf[i].sum() - ok_r[i].sum() / pick[i].sum())
    lo, hi = np.percentile(boots, [2.5, 97.5])
    out = {
        "rows": k,
        "coverage": round(k / len(rows), 4),
        "model_accuracy": round(acc_m, 4),
        "rule_accuracy": round(acc_r, 4),
        "rule_min_abs_q1_rel": round(float(abs(q[order[k - 1]])), 4),
        "overlap_rows": int((conf & pick).sum()),
        "accuracy_diff": round(acc_m - acc_r, 4),
        "bootstrap_ci95": {"low": round(float(lo), 4), "high": round(float(hi), 4), "resamples": BOOT, "seed": 0},
        "method": "확신 칸 = 잎 비율 60% 이상 또는 40% 미만이면서 1분기·계절성 결측 방향이 아닌 시험 행. 단순 규칙은 같은 행 수만큼 |q1_rel| 큰 행에서 q1_rel>0. CI는 시험 행 복원 추출로 두 묶음 정확도 차이. McNemar 없음.",
    }
    p = os.path.join(ROOT, "data", "model", "model-eval-q1x.json")
    with open(p, encoding="utf-8") as f:
        rep = json.load(f)
    rep["test"]["confident_vs_rule"] = out
    with open(p, "w", encoding="utf-8") as f:
        json.dump(rep, f, ensure_ascii=False, indent=1)
    print(f"시험 {len(rows)}행 · 확신 칸 {k}행(커버리지 {k / len(rows) * 100:.1f}%, 성장 쪽 {int((conf & (ratio >= 0.6)).sum())} · 비성장 쪽 {int((conf & (ratio < 0.4)).sum())})")
    print(f"확신 칸 정확도 {acc_m * 100:.1f}% · 같은 범위 단순 규칙 {acc_r * 100:.1f}% (|q1_rel| ≥ {out['rule_min_abs_q1_rel'] * 100:.1f}%p, 겹치는 행 {out['overlap_rows']})")
    print(f"차이 {out['accuracy_diff'] * 100:+.1f}%p · 부트스트랩 95% CI [{lo * 100:+.1f}, {hi * 100:+.1f}]%p")
    print("저장: data/model/model-eval-q1x.json (test.confident_vs_rule)")


if __name__ == "__main__":
    main()
