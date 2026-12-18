"""
결정 트리 학습 (12/15 Must 4·5). 오프라인 Python, 키·네트워크 없음.
  python -I ml/train_tree.py          (npm run train)
  python -I ml/train_tree.py --mock   (npm run mock: 화면 확인용 가짜 데이터, data/mock/ 안에서만 읽고 씀)
입력: data/features.json (npm run build-features)
출력: data/model/tree.json (앱이 쓰는 규칙), tests/results/model-eval.json (검증·시험 성적)

정한 것 (사용자 결정 12/15, 개발기록.md "주제 전환"):
- 연도로 나눈다. 무작위 분할 금지.
    A안: 특징 g1, g1_prev(작년 증가율), margin, margin_chg, profit, rel_g1 / 학습 t=2016~2021
    B안: 특징 g1, g3(3년 연평균 증가율), margin, margin_chg, profit, rel_g1 / 학습 t=2018~2021
    둘 다 검증 t=2022, 시험 t=2023~2024.
- 깊이 3·4 × A·B 네 가지를 학습 세트로 학습하고 검증 세트 성적으로 하나만 고른다.
  고르는 기준(미리 정함): 검증 정확도 → 같으면 F1 → 같으면 얕은 트리 → 같으면 B안.
  시험 세트는 고른 뒤 한 번만 평가한다 (시험 성적은 고르는 데 쓰지 않는다).
- 결측(null)은 행을 버리지 않고 NaN 그대로 학습한다 (scikit-learn 1.3 이상 결정 트리가 지원).
- min_samples_leaf=20: 잎에 몇 개 안 남은 규칙("1곳 중 1곳 성장")이 생기지 않게 한다.
- 기준선: "올해 업종 대비 성장했으면(rel_g1 > 0) 내년도 성장", rel_g1이 없으면 비성장.
- 같은 명령을 두 번 실행하면 같은 결과가 나와야 한다: random_state=0, 결과 파일에 시각을 넣지 않고 내용 해시를 남긴다.
- 시험 세트에서 트리와 기준선의 차이가 의미 있는지: McNemar 정확 검정(둘 중 하나만 맞힌 행으로 이항검정, 양측)과
  정확도 차이의 부트스트랩 95% 신뢰구간(시험 행을 복원추출 2,000번, 씨앗 0, 백분위수). 판단에 쓰지 않고 보고만 한다.
- 잎마다 학습 행 수(samples)와 서로 다른 회사 수(companies)를 저장한다 (화면: "과거 비슷한 사례 N건(회사 M곳) 중 X%").
- 12/15부터 시험 세트로는 특징·라벨·하이퍼파라미터를 고르지 않는다. 추가 실험은 검증 세트로만 한다 (개발기록.md).
"""
import hashlib
import json
import math
import os
import sys

import numpy as np
import sklearn
from sklearn.metrics import accuracy_score, f1_score, precision_score, recall_score
from sklearn.tree import DecisionTreeClassifier

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MOCK = "--mock" in sys.argv
FEATURES_PATH = os.path.join(ROOT, "data", "mock" if MOCK else "", "features.json")
TREE_PATH = os.path.join(ROOT, "data", "mock", "tree.json") if MOCK else os.path.join(ROOT, "data", "model", "tree.json")
EVAL_PATH = os.path.join(ROOT, "data", "mock", "model-eval.json") if MOCK else os.path.join(ROOT, "tests", "results", "model-eval.json")
PLANS = {
    "A": {"features": ["g1", "g1_prev", "margin", "margin_chg", "profit", "rel_g1"], "train": list(range(2016, 2022))},
    "B": {"features": ["g1", "g3", "margin", "margin_chg", "profit", "rel_g1"], "train": list(range(2018, 2022))},
}
VALID = [2022]
TEST = [2023, 2024]
DEPTHS = [3, 4]
MIN_LEAF = 20
LABELS = {
    "g1": "매출 증가율(1년)",
    "g1_prev": "작년 매출 증가율",
    "g3": "매출 증가율(3년 연평균)",
    "margin": "영업이익률",
    "margin_chg": "영업이익률 변화",
    "profit": "순이익 흑자(1=흑자)",
    "rel_g1": "업종 중앙값 대비 매출 증가율",
}


def load():
    with open(FEATURES_PATH, encoding="utf-8") as f:
        return [r for r in json.load(f)["rows"] if r["label"] is not None]


def matrix(rows, feats):
    X = np.array([[np.nan if r["features"][k] is None else float(r["features"][k]) for k in feats] for r in rows], dtype=float)
    y = np.array([r["label"] for r in rows], dtype=int)
    return X, y


def metrics(y, p):
    return {
        "n": int(len(y)),
        "positive_rate": round(float(np.mean(y)), 4) if len(y) else None,
        "accuracy": round(float(accuracy_score(y, p)), 4),
        "precision": round(float(precision_score(y, p, zero_division=0)), 4),
        "recall": round(float(recall_score(y, p, zero_division=0)), 4),
        "f1": round(float(f1_score(y, p, zero_division=0)), 4),
        "predicted_positive": int(np.sum(p)),
    }


def baseline(rows):
    return np.array([1 if (r["features"]["rel_g1"] is not None and r["features"]["rel_g1"] > 0) else 0 for r in rows], dtype=int)


BOOT = 2000


def significance(y, pred_tree, pred_base):
    """McNemar 정확 검정 + 정확도 차이(트리 - 기준선) 부트스트랩 95% 신뢰구간"""
    ok_t = pred_tree == y
    ok_b = pred_base == y
    b = int(np.sum(ok_t & ~ok_b))  # 트리만 맞힘
    c = int(np.sum(~ok_t & ok_b))  # 기준선만 맞힘
    n = b + c
    p = 1.0 if n == 0 else min(1.0, 2 * sum(math.comb(n, i) for i in range(min(b, c) + 1)) / 2**n)
    rng = np.random.default_rng(0)
    diff = ok_t.astype(float) - ok_b.astype(float)
    boots = np.array([diff[rng.integers(0, len(diff), len(diff))].mean() for _ in range(BOOT)]) if len(diff) else np.zeros(1)
    lo, hi = np.percentile(boots, [2.5, 97.5])
    return {
        "accuracy_diff": round(float(diff.mean()), 4) if len(diff) else 0.0,
        "mcnemar": {"tree_only_correct": b, "baseline_only_correct": c, "p_value": round(float(p), 4), "method": "정확 이항검정, 양측"},
        "bootstrap_ci95": {"low": round(float(lo), 4), "high": round(float(hi), 4), "resamples": BOOT, "seed": 0},
        "significant": bool(p < 0.05),
    }


def export(model, feats, train_rows=None, Xtr=None):
    t = model.tree_
    # 잎마다 서로 다른 회사 수 (학습 행 기준)
    leaf_companies = {}
    if train_rows is not None:
        for leaf, r in zip(model.apply(Xtr), train_rows):
            leaf_companies.setdefault(int(leaf), set()).add(r["companyId"])
    nodes = []
    for i in range(t.node_count):
        v = t.value[i][0]
        total = float(v.sum())
        ratio = float(v[1] / total) if total and len(v) > 1 else 0.0
        leaf = t.children_left[i] == -1
        node = {"id": i, "samples": int(t.n_node_samples[i]), "ratio": round(ratio, 4)}
        if leaf and train_rows is not None:
            node["companies"] = len(leaf_companies.get(i, ()))
        if not leaf:
            node.update(
                {
                    "feature": feats[t.feature[i]],
                    "threshold": float(t.threshold[i]),
                    "left": int(t.children_left[i]),
                    "right": int(t.children_right[i]),
                    "missing_left": bool(t.missing_go_to_left[i]),
                }
            )
        nodes.append(node)
    return nodes


def walk(nodes, x):
    """앱(lib/tree.ts)과 같은 방식으로 내려간다: 값이 없으면 missing_left 쪽, 있으면 값 <= 기준이면 왼쪽"""
    n = nodes[0]
    while "feature" in n:
        v = x.get(n["feature"])
        go_left = n["missing_left"] if v is None or (isinstance(v, float) and math.isnan(v)) else v <= n["threshold"]
        n = nodes[n["left"] if go_left else n["right"]]
    return n


def main():
    rows = load()
    by_year = lambda ys: [r for r in rows if r["year"] in ys]
    valid_rows, test_rows = by_year(VALID), by_year(TEST)

    # ── 1. 검증 세트로 안·깊이 고르기 ──
    candidates = []
    train_sets = {}
    for plan, cfg in PLANS.items():
        train_rows = by_year(cfg["train"])
        Xtr, ytr = matrix(train_rows, cfg["features"])
        Xva, yva = matrix(valid_rows, cfg["features"])
        train_sets[plan] = (train_rows, Xtr)
        for d in DEPTHS:
            m = DecisionTreeClassifier(max_depth=d, min_samples_leaf=MIN_LEAF, random_state=0).fit(Xtr, ytr)
            candidates.append({"plan": plan, "depth": d, "train_n": len(train_rows), "train_years": cfg["train"], "valid": metrics(yva, m.predict(Xva)), "_model": m})
    order = sorted(candidates, key=lambda c: (-c["valid"]["accuracy"], -c["valid"]["f1"], c["depth"], 0 if c["plan"] == "B" else 1))
    best = order[0]
    feats = PLANS[best["plan"]]["features"]

    # ── 2. 고른 것 하나만 시험 세트로 (한 번) ──
    model = best["_model"]
    Xte, yte = matrix(test_rows, feats)
    pred_test = model.predict(Xte)
    test = metrics(yte, pred_test)
    test_by_year = {str(y): metrics(*(lambda rs: (matrix(rs, feats)[1], model.predict(matrix(rs, feats)[0])))(by_year([y]))) for y in TEST}
    base_valid = metrics(np.array([r["label"] for r in valid_rows]), baseline(valid_rows))
    base_test = metrics(yte, baseline(test_rows))
    sig = significance(yte, pred_test, baseline(test_rows))

    # ── 3. 내보내기 + 앱 방식과 같은지 확인 ──
    nodes = export(model, feats, *train_sets[best["plan"]])
    leaf_n = [n for n in nodes if "feature" not in n]
    if sum(n["samples"] for n in leaf_n) != len(train_sets[best["plan"]][0]):
        sys.exit("[중단] 잎의 학습 행 수 합이 학습 세트 크기와 다릅니다.")
    all_feat_rows = by_year(sorted(set(r["year"] for r in rows)))
    X_all, _ = matrix(all_feat_rows, feats)
    sk = model.predict_proba(X_all)[:, 1] if len(model.classes_) > 1 else np.zeros(len(all_feat_rows))
    mine = np.array([walk(nodes, r["features"])["ratio"] for r in all_feat_rows])
    if not np.allclose(sk, mine, atol=1e-4):
        bad = int(np.sum(~np.isclose(sk, mine, atol=1e-4)))
        sys.exit(f"[중단] 내보낸 규칙으로 내려간 결과가 scikit-learn과 {bad}행 다릅니다.")
    pred_hash = hashlib.sha1(json.dumps([[r["companyId"], r["year"], int(p)] for r, p in zip(test_rows, pred_test)]).encode()).hexdigest()

    tree = {
        "plan": best["plan"],
        "depth": best["depth"],
        "min_samples_leaf": MIN_LEAF,
        "features": feats,
        "labels": {k: LABELS[k] for k in feats},
        "train_years": best["train_years"],
        "valid_years": VALID,
        "test_years": TEST,
        "nodes": nodes,
        "test": test,
        "baseline_test": base_test,
        "significance": sig,
        "sklearn": sklearn.__version__,
    }
    tree["hash"] = hashlib.sha1(json.dumps(tree, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    os.makedirs(os.path.dirname(TREE_PATH), exist_ok=True)
    with open(TREE_PATH, "w", encoding="utf-8") as f:
        json.dump(tree, f, ensure_ascii=False, indent=1)

    report = {
        "selection_rule": "검증 정확도 → F1 → 얕은 트리 → B안 (시험 성적은 고르는 데 쓰지 않음)",
        "candidates": [{k: v for k, v in c.items() if k != "_model"} for c in candidates],
        "baseline_valid": base_valid,
        "chosen": {"plan": best["plan"], "depth": best["depth"]},
        "test": test,
        "test_by_year": test_by_year,
        "baseline_test": base_test,
        "significance": sig,
        "test_prediction_hash": pred_hash,
        "tree_hash": tree["hash"],
        "sklearn": sklearn.__version__,
        "label_rate": {str(y): round(float(np.mean([r["label"] for r in by_year([y])])), 4) for y in sorted(set(r["year"] for r in rows))},
    }
    os.makedirs(os.path.dirname(EVAL_PATH), exist_ok=True)
    with open(EVAL_PATH, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)

    # ── 출력 ──
    print(f"scikit-learn {sklearn.__version__} · 라벨 있는 행 {len(rows)} · 검증 {len(valid_rows)} · 시험 {len(test_rows)}")
    print("\n[검증 t=2022] 안  깊이  학습행  정확도  정밀도  재현율  F1")
    for c in candidates:
        v = c["valid"]
        print(f"            {c['plan']}   {c['depth']}    {c['train_n']:5d}   {v['accuracy']:.3f}   {v['precision']:.3f}   {v['recall']:.3f}  {v['f1']:.3f}")
    v = base_valid
    print(f"            기준선          {v['accuracy']:.3f}   {v['precision']:.3f}   {v['recall']:.3f}  {v['f1']:.3f}")
    print(f"\n고른 것: {best['plan']}안 깊이 {best['depth']} (기준: 검증 정확도 → F1 → 얕은 트리 → B안)")
    print("\n[시험 t=2023~2024, 한 번]  정확도  정밀도  재현율  F1")
    print(f"  트리                    {test['accuracy']:.3f}   {test['precision']:.3f}   {test['recall']:.3f}  {test['f1']:.3f}")
    print(f"  기준선                  {base_test['accuracy']:.3f}   {base_test['precision']:.3f}   {base_test['recall']:.3f}  {base_test['f1']:.3f}")
    m = sig["mcnemar"]
    ci = sig["bootstrap_ci95"]
    print(f"\n[유의성] 정확도 차이 {sig['accuracy_diff']*100:+.1f}%p · 트리만 맞힘 {m['tree_only_correct']} · 기준선만 맞힘 {m['baseline_only_correct']} · McNemar p={m['p_value']:.3f}")
    print(f"         부트스트랩 95% CI [{ci['low']*100:+.1f}%p, {ci['high']*100:+.1f}%p] → {'유의함' if sig['significant'] else '유의하지 않음'} (p<0.05 기준)")
    print("\n[잎] 비율  학습행  회사수")
    for n in leaf_n:
        print(f"     {n['ratio']*100:5.1f}%  {n['samples']:5d}  {n['companies']:5d}")
    print(f"\n시험 예측 해시 {pred_hash[:12]} · 트리 해시 {tree['hash'][:12]} (두 번 실행해 같으면 재현됨)")
    print(f"저장: {os.path.relpath(TREE_PATH, ROOT)}, {os.path.relpath(EVAL_PATH, ROOT)}" + (" (가짜 데이터)" if MOCK else ""))


if __name__ == "__main__":
    main()
