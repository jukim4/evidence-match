"""
롤링 검증(2019~2022)에서 세 칸별 실제 성장 비율 (12/18 사용자 요청). 모델·선택은 바꾸지 않는다. 시험 연도 행은 읽자마자 버린다.
  python -I ml/rolling_bands_q1x.py
- 고른 설정(tests/results/rolling-q1x.json chosen)으로 t = 2019~2022마다 (시작 연도~t-1) 학습 → t년 예측.
- 칸: 잎 비율 ≥ 60% 성장 쪽, < 40% 비성장 쪽, 그 사이 판단 어려움. 화면 규칙대로 1분기·계절성 결측 방향(held)은 판단 어려움.
- 네 해 행을 합쳐 칸마다 실제 성장(라벨 1) 비율. 화면은 세 칸 옆에 잎 비율 대신 이 값을 보인다.
- 출력: data/model/rolling-q1x-bands.json (새 파일)
"""
import json
import os
import sys

import numpy as np
from sklearn.tree import DecisionTreeClassifier

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from train_q1 import FOLDS, load, matrix  # noqa: E402
from train_q1x import FINAL_LAST, held  # noqa: E402
from train_tree import MIN_LEAF, export, walk  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    with open(os.path.join(ROOT, "tests", "results", "rolling-q1x.json"), encoding="utf-8") as f:
        ch = json.load(f)["chosen"]
    assert ch["model"].startswith("트리")
    feats, depth = ch["features"], int(ch["model"].split()[-1])
    dev = [r for r in load() if r["label"] is not None and r["year"] <= FINAL_LAST]  # 시험 연도 버림
    cells = {"성장 쪽": [], "판단 어려움": [], "비성장 쪽": []}
    plain = {"성장 쪽": [], "판단 어려움": [], "비성장 쪽": []}  # 결측 보류 없이 (참고)
    held_n = 0
    per_year = {}
    for t in FOLDS:
        tr = [r for r in dev if ch["start"] <= r["year"] < t]
        va = [r for r in dev if r["year"] == t]
        Xtr, ytr = matrix(tr, feats)
        m = DecisionTreeClassifier(max_depth=depth, min_samples_leaf=MIN_LEAF, random_state=0).fit(Xtr, ytr)
        nodes = export(m, feats)
        yc = {"성장 쪽": [], "판단 어려움": [], "비성장 쪽": []}
        for r in va:
            x = {k: r["features"].get(k) for k in feats}
            ratio = walk(nodes, x)["ratio"]
            h = held(nodes, x)
            band = "성장 쪽" if ratio >= 0.6 else "비성장 쪽" if ratio < 0.4 else "판단 어려움"
            plain[band].append(r["label"])
            if h:
                band = "판단 어려움"
                held_n += 1
            cells[band].append(r["label"])
            yc[band].append(r["label"])
        per_year[str(t)] = {k: {"rows": len(v), "actual_growth_rate": round(float(np.mean(v)), 4) if v else None} for k, v in yc.items()}
    summ = lambda c: {k: {"rows": len(v), "actual_growth_rate": round(float(np.mean(v)), 4) if v else None} for k, v in c.items()}  # noqa: E731
    out = {
        "chosen": {k: ch[k] for k in ("base", "bundle", "model")},
        "folds": FOLDS,
        "rule": "잎 비율 60%/40%, 1분기·계절성 결측 방향(held)은 판단 어려움",
        "bands": summ(cells),
        "bands_without_hold": summ(plain),
        "held_rows": held_n,
        "by_year": per_year,
    }
    with open(os.path.join(ROOT, "data", "model", "rolling-q1x-bands.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    for name, b in [("화면 규칙", out["bands"]), ("결측 보류 없이(참고)", out["bands_without_hold"])]:
        print(f"[롤링 2019~2022, {name}] " + " · ".join(f"{k} {v['rows']}행 실제 성장 {v['actual_growth_rate'] * 100:.1f}%" for k, v in b.items()))
    print(f"결측 보류 행 {held_n} · 저장: data/model/rolling-q1x-bands.json")


if __name__ == "__main__":
    main()
