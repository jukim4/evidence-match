"""
1분기 모드 학습 (12/15). 오프라인 Python, 키·네트워크 없음.
  python -I ml/train_q1.py      (npm run train-q1)
입력: data/features-q1.json (npm run build-features-q1)
출력: data/model/tree-q1.json (시험한 모델, 학습 ~2022), data/model/tree-q1-serve.json (서비스용, 학습 ~2024),
      tests/results/model-eval-q1.json
연간 모드 결과(data/model/tree.json, tests/results/model-eval.json)는 건드리지 않는다.

정한 것 (사용자 결정 12/15, 데이터를 보기 전에 고정, 개발기록.md):
- 예측 시점 = t+1년 1분기 보고서 법정 기한 다음 날 (lib/features-q1.ts). 라벨은 그대로.
- 특징 후보: 바탕 A안(g1, g1_prev, margin, margin_chg, profit, rel_g1, 2016~) / B안(g1, g3, …, 2018~)
  × 더하기 {없음, 1분기(q1_g, q1_rel, q1_margin), 재무상태(asset_g, debt_ratio), 1분기+재무상태} = 8묶음, 결정 트리 깊이 3·4 → 16가지.
- 특징·모델 선택은 롤링 검증으로만: t = 2019~2022 각각 (시작 연도~t-1)년 학습 → t년 예측, 네 해 평균 정확도.
  고르는 순서: 롤링 평균 정확도 → 합친 F1 → 특징 수가 적은 것 → 얕은 트리 → B안.
- 고른 설정으로 (시작 연도~2022)년 전부 다시 학습하고, 시험(2023~2024)은 마지막에 한 번 평가한다 (시험 세트 세 번째 사용, 개발기록에 남김).
- 비교: 기준선 "올해 업종 대비 성장했으면 내년도 성장"(rel_g1 > 0)과, 참고로 같은 시점의 단순 규칙 "1분기가 업종 대비 성장했으면 성장"(q1_rel > 0).
  유의성은 train_tree.py와 같은 McNemar 정확 검정·부트스트랩 95% 신뢰구간.
- min_samples_leaf=20, random_state=0, 결측은 버리지 않고 NaN 그대로.
- 비교용(선택에 쓰지 않음): 같은 특징 묶음으로 HistGradientBoosting·랜덤 포레스트의 롤링 검증 정확도도 표에 넣는다.
  둘 중 하나가 고른 트리보다 롤링 검증이 2%p 이상 높으면 알리기만 한다.
- 서비스용 모델(사용자 결정 12/15): 시험 평가가 끝난 뒤 고른 설정 그대로 라벨 있는 모든 해(시작 연도~2024)로 다시 학습해
  data/model/tree-q1-serve.json에 따로 저장한다. 화면 예측은 서비스용, 화면 성적은 시험한 모델(~2022 학습)의 시험 성적.
  서비스용 모델은 시험 세트로 평가하지 않는다 (시험 행으로 학습했으므로).
"""
import hashlib
import json
import os
import sys

import numpy as np
import sklearn
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.metrics import f1_score
from sklearn.tree import DecisionTreeClassifier

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # -I에서도 같은 폴더의 train_tree를 쓰려고
from train_tree import LABELS as BASE_LABELS  # noqa: E402
from train_tree import MIN_LEAF, baseline, export, metrics, significance, walk  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FOLDS = [2019, 2020, 2021, 2022]
TEST = [2023, 2024]
FINAL_LAST = 2022
DEPTHS = [3, 4]
BASES = {
    "A": {"features": ["g1", "g1_prev", "margin", "margin_chg", "profit", "rel_g1"], "start": 2016},
    "B": {"features": ["g1", "g3", "margin", "margin_chg", "profit", "rel_g1"], "start": 2018},
}
ADDS = {
    "없음": [],
    "1분기": ["q1_g", "q1_rel", "q1_margin"],
    "재무상태": ["asset_g", "debt_ratio"],
    "1분기+재무상태": ["q1_g", "q1_rel", "q1_margin", "asset_g", "debt_ratio"],
}
LABELS = {
    **BASE_LABELS,
    "q1_g": "1분기 매출 증가율(전년 동기 대비)",
    "q1_rel": "업종 중앙값 대비 1분기 매출 증가율",
    "q1_margin": "1분기 영업이익률",
    "asset_g": "자산 증가율(1분기 말, 전년 동기 대비)",
    "debt_ratio": "부채비율(1분기 말, 부채/자본)",
}


def load():
    with open(os.path.join(ROOT, "data", "features-q1.json"), encoding="utf-8") as f:
        d = json.load(f)
    assert d.get("mode") == "q1", "1분기 모드 특징 파일이 아닙니다"
    return d["rows"]


def matrix(rows, feats):
    X = np.array([[np.nan if r["features"].get(k) is None else float(r["features"][k]) for k in feats] for r in rows], dtype=float)
    y = np.array([r["label"] for r in rows], dtype=int)
    return X, y


def q1_baseline(rows):
    return np.array([1 if (r["features"].get("q1_rel") is not None and r["features"]["q1_rel"] > 0) else 0 for r in rows], dtype=int)


COMPARE = {  # 비교용 (ml/diagnose.py의 조정 설정과 같음)
    "HGB": lambda: HistGradientBoostingClassifier(learning_rate=0.05, max_iter=200, max_depth=3, min_samples_leaf=50, l2_regularization=1.0, random_state=0),
    "랜덤 포레스트": lambda: RandomForestClassifier(n_estimators=300, min_samples_leaf=20, max_features="sqrt", random_state=0, n_jobs=1),  # 병렬 작업자를 띄우는 비용이 학습보다 커서 1
}
ALERT = 0.02


def tree_maker(depth):
    return lambda: DecisionTreeClassifier(max_depth=depth, min_samples_leaf=MIN_LEAF, random_state=0)


def rolling(rows, feats, start, depth=None, make=None):
    make = make or tree_maker(depth)
    accs, ys, ps, folds = [], [], [], []
    for t in FOLDS:
        tr = [r for r in rows if start <= r["year"] < t]
        va = [r for r in rows if r["year"] == t]
        Xtr, ytr = matrix(tr, feats)
        Xva, yva = matrix(va, feats)
        m = make().fit(Xtr, ytr)
        proba = m.predict_proba(Xva)[:, 1] if len(m.classes_) > 1 else np.zeros(len(va))
        p = (proba > 0.5).astype(int)
        accs.append(float(np.mean(p == yva)))
        ys += list(yva)
        ps += list(proba)
        folds.append({"t": t, "n_train": len(tr), "n_valid": len(va), "valid_acc": round(accs[-1], 4), "train_acc": round(float(np.mean(m.predict(Xtr) == ytr)), 4)})
    ys, ps = np.array(ys), np.array(ps)
    pred = (ps > 0.5).astype(int)
    up, down = ps >= 0.6, ps < 0.4
    conf = up | down
    return {
        "valid_mean": round(float(np.mean(accs)), 4),
        "valid_min": round(float(np.min(accs)), 4),
        "valid_max": round(float(np.max(accs)), 4),
        "f1_pooled": round(float(f1_score(ys, pred, zero_division=0)), 4),
        "coverage": round(float(conf.mean()), 4),
        "confident_acc": round(float(np.mean(up[conf].astype(int) == ys[conf])), 4) if conf.any() else None,
        "folds": folds,
    }


def rolling_rule(rows, rule):
    accs = []
    for t in FOLDS:
        va = [r for r in rows if r["year"] == t]
        accs.append(float(np.mean(rule(va) == np.array([r["label"] for r in va]))))
    return {"valid_mean": round(float(np.mean(accs)), 4), "valid_min": round(float(np.min(accs)), 4), "valid_max": round(float(np.max(accs)), 4)}


def pct(x):
    return "-" if x is None else f"{x * 100:.1f}%"


def main():
    rows = [r for r in load() if r["label"] is not None]
    dev = [r for r in rows if r["year"] <= FINAL_LAST]  # 선택에는 이것만
    assert max(r["year"] for r in dev) <= FINAL_LAST

    # ── 1. 롤링 검증으로 특징 묶음·깊이 고르기 ──
    cands = []
    for base, cfg in BASES.items():
        for add, extra in ADDS.items():
            feats = cfg["features"] + extra
            for d in DEPTHS:
                r = rolling(dev, feats, cfg["start"], d)
                cands.append({"base": base, "add": add, "depth": d, "features": feats, "start": cfg["start"], **r})
                print(f"[롤링] {base}안+{add} 깊이 {d}: 평균 {pct(r['valid_mean'])} ({pct(r['valid_min'])}~{pct(r['valid_max'])}) · F1 {r['f1_pooled']:.3f}")
    order = sorted(cands, key=lambda c: (-c["valid_mean"], -c["f1_pooled"], len(c["features"]), c["depth"], 0 if c["base"] == "B" else 1))
    best = order[0]
    rules = {"기준선 rel_g1 > 0": rolling_rule(dev, baseline), "1분기 단순 규칙 q1_rel > 0 (참고)": rolling_rule(dev, q1_baseline)}

    # ── 1-2. 비교용: 같은 특징 묶음으로 HGB·랜덤 포레스트 (선택에 쓰지 않음) ──
    compare = []
    for base, cfg in BASES.items():
        for add, extra in ADDS.items():
            feats_c = cfg["features"] + extra
            row = {"base": base, "add": add, "tree_best": max(c["valid_mean"] for c in cands if c["base"] == base and c["add"] == add)}
            for name, make in COMPARE.items():
                r = rolling(dev, feats_c, cfg["start"], make=make)
                row[name] = {"valid_mean": r["valid_mean"], "valid_min": r["valid_min"], "valid_max": r["valid_max"], "f1_pooled": r["f1_pooled"]}
            compare.append(row)
            print(f"[비교] {base}안+{add}: 트리(깊이 3·4 중 높은 것) {pct(row['tree_best'])} · HGB {pct(row['HGB']['valid_mean'])} · 랜덤 포레스트 {pct(row['랜덤 포레스트']['valid_mean'])}")
    alerts = [
        f"{c['base']}안+{c['add']} {name} {pct(c[name]['valid_mean'])} (고른 트리 {pct(best['valid_mean'])}보다 {(c[name]['valid_mean'] - best['valid_mean']) * 100:+.1f}%p)"
        for c in compare
        for name in COMPARE
        if c[name]["valid_mean"] >= best["valid_mean"] + ALERT
    ]

    # ── 2. 고른 설정으로 시작 연도~2022 전부 학습 → 시험 한 번 ──
    feats = best["features"]
    train_rows = [r for r in rows if best["start"] <= r["year"] <= FINAL_LAST]
    test_rows = [r for r in rows if r["year"] in TEST]
    Xtr, ytr = matrix(train_rows, feats)
    model = DecisionTreeClassifier(max_depth=best["depth"], min_samples_leaf=MIN_LEAF, random_state=0).fit(Xtr, ytr)
    Xte, yte = matrix(test_rows, feats)
    pred = model.predict(Xte)
    test = metrics(yte, pred)
    base_pred = baseline(test_rows)
    q1_pred = q1_baseline(test_rows)
    report_test = {
        "tree": test,
        "baseline": metrics(yte, base_pred),
        "q1_rule": metrics(yte, q1_pred),
        "significance_vs_baseline": significance(yte, pred, base_pred),
        "significance_vs_q1_rule": significance(yte, pred, q1_pred),
        "by_year": {str(y): metrics(*(lambda rs: (matrix(rs, feats)[1], model.predict(matrix(rs, feats)[0])))([r for r in test_rows if r["year"] == y])) for y in TEST},
    }
    proba = model.predict_proba(Xte)[:, 1]
    up, down = proba >= 0.6, proba < 0.4
    conf = up | down
    report_test["bands"] = {
        "coverage": round(float(conf.mean()), 4),
        "confident_acc": round(float(np.mean(up[conf].astype(int) == yte[conf])), 4) if conf.any() else None,
        "성장 쪽": int(up.sum()),
        "판단 어려움": int((~conf).sum()),
        "비성장 쪽": int(down.sum()),
    }

    # ── 3. 내보내기 + 앱 방식 확인 ──
    nodes = export(model, feats, train_rows, Xtr)
    leafs = [n for n in nodes if "feature" not in n]
    if sum(n["samples"] for n in leafs) != len(train_rows):
        sys.exit("[중단] 잎의 학습 행 수 합이 학습 세트 크기와 다릅니다.")
    X_all, _ = matrix(rows, feats)
    sk = model.predict_proba(X_all)[:, 1]
    mine = np.array([walk(nodes, {k: r["features"].get(k) for k in feats})["ratio"] for r in rows])
    if not np.allclose(sk, mine, atol=1e-4):
        sys.exit(f"[중단] 내보낸 규칙과 scikit-learn이 {int(np.sum(~np.isclose(sk, mine, atol=1e-4)))}행 다릅니다.")
    pred_hash = hashlib.sha1(json.dumps([[r["companyId"], r["year"], int(p)] for r, p in zip(test_rows, pred)]).encode()).hexdigest()

    # ── 4. 서비스용: 같은 설정으로 라벨 있는 모든 해(시작 연도~2024) 다시 학습. 시험 세트로 평가하지 않는다 ──
    serve_rows = [r for r in rows if r["year"] >= best["start"]]
    Xsv, ysv = matrix(serve_rows, feats)
    serve_model = DecisionTreeClassifier(max_depth=best["depth"], min_samples_leaf=MIN_LEAF, random_state=0).fit(Xsv, ysv)
    serve_nodes = export(serve_model, feats, serve_rows, Xsv)
    if sum(n["samples"] for n in serve_nodes if "feature" not in n) != len(serve_rows):
        sys.exit("[중단] 서비스용 모델의 잎 학습 행 수 합이 맞지 않습니다.")
    sk2 = serve_model.predict_proba(X_all)[:, 1]
    mine2 = np.array([walk(serve_nodes, {k: r["features"].get(k) for k in feats})["ratio"] for r in rows])
    if not np.allclose(sk2, mine2, atol=1e-4):
        sys.exit("[중단] 서비스용 모델의 내보낸 규칙과 scikit-learn이 다릅니다.")
    tree = {
        "mode": "q1",
        "plan": f"{best['base']}+{best['add']}",
        "depth": best["depth"],
        "min_samples_leaf": MIN_LEAF,
        "features": feats,
        "labels": {k: LABELS[k] for k in feats},
        "train_years": list(range(best["start"], FINAL_LAST + 1)),
        "valid_years": FOLDS,
        "test_years": TEST,
        "nodes": nodes,
        "test": test,
        "baseline_test": report_test["baseline"],
        "significance": report_test["significance_vs_baseline"],
        "sklearn": sklearn.__version__,
    }
    tree["hash"] = hashlib.sha1(json.dumps(tree, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    os.makedirs(os.path.join(ROOT, "data", "model"), exist_ok=True)
    with open(os.path.join(ROOT, "data", "model", "tree-q1.json"), "w", encoding="utf-8") as f:
        json.dump(tree, f, ensure_ascii=False, indent=1)
    serve = {
        **{k: v for k, v in tree.items() if k not in ("nodes", "hash", "train_years")},
        "serve": True,
        "train_years": sorted(set(r["year"] for r in serve_rows)),
        "nodes": serve_nodes,
        "evaluated_tree_hash": tree["hash"],
        "note": "예측은 이 모델(라벨 있는 모든 해로 학습). test·baseline_test·significance는 시험한 모델(~2022 학습, tree-q1.json)의 시험 성적이다. 이 모델은 시험 행으로 학습해 시험 세트로 평가하지 않았다.",
    }
    serve["hash"] = hashlib.sha1(json.dumps(serve, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    with open(os.path.join(ROOT, "data", "model", "tree-q1-serve.json"), "w", encoding="utf-8") as f:
        json.dump(serve, f, ensure_ascii=False, indent=1)
    report = {
        "selection_rule": "롤링 검증(2019~2022) 평균 정확도 → 합친 F1 → 특징 수 적은 것 → 얕은 트리 → B안 (시험 성적은 고르는 데 쓰지 않음)",
        "candidates": cands,
        "rolling_rules": rules,
        "compare_models": compare,
        "compare_alerts": alerts,
        "chosen": {"base": best["base"], "add": best["add"], "depth": best["depth"], "features": feats},
        "test": report_test,
        "test_prediction_hash": pred_hash,
        "tree_hash": tree["hash"],
        "serve": {"train_years": serve["train_years"], "n_train": len(serve_rows), "hash": serve["hash"], "leaves": [{"ratio": n["ratio"], "samples": n["samples"], "companies": n["companies"]} for n in serve_nodes if "feature" not in n]},
        "sklearn": sklearn.__version__,
    }
    with open(os.path.join(ROOT, "tests", "results", "model-eval-q1.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)

    # ── 출력 ──
    print(f"\nscikit-learn {sklearn.__version__} · 라벨 있는 행 {len(rows)} · 시험 {len(test_rows)}")
    print("\n[롤링 검증 2019~2022] 바탕  더하기          깊이  평균    최저~최고        F1     커버리지  확신칸정확도")
    for c in sorted(cands, key=lambda c: (c["base"], list(ADDS).index(c["add"]), c["depth"])):
        print(f"                      {c['base']}    {c['add']:<12}  {c['depth']}    {pct(c['valid_mean'])}  {pct(c['valid_min'])}~{pct(c['valid_max'])}  {c['f1_pooled']:.3f}  {pct(c['coverage']):>7}  {pct(c['confident_acc']):>7}")
    for k, v in rules.items():
        print(f"                      {k}: 평균 {pct(v['valid_mean'])} ({pct(v['valid_min'])}~{pct(v['valid_max'])})")
    print("\n[비교용 롤링 검증, 선택에 쓰지 않음] 바탕  더하기          트리(3·4 중 높은 것)  HGB     랜덤 포레스트")
    for c in compare:
        print(f"                                    {c['base']}    {c['add']:<12}  {pct(c['tree_best']):>8}            {pct(c['HGB']['valid_mean'])}  {pct(c['랜덤 포레스트']['valid_mean'])}")
    print(f"\n고른 것: {best['base']}안 + {best['add']}, 깊이 {best['depth']} (롤링 평균 {pct(best['valid_mean'])}) → {best['start']}~{FINAL_LAST}년으로 다시 학습")
    if alerts:
        print("[알림] 고른 트리보다 롤링 검증이 2%p 이상 높은 비교 모델: " + "; ".join(alerts) + " (선택은 바꾸지 않음)")
    else:
        print("[알림 없음] HGB·랜덤 포레스트 중 고른 트리보다 롤링 검증이 2%p 이상 높은 것 없음")
    t, b, q = report_test["tree"], report_test["baseline"], report_test["q1_rule"]
    print("\n[시험 2023~2024, 한 번]       정확도  정밀도  재현율  F1")
    for name, m in [("트리", t), ("기준선 rel_g1>0", b), ("1분기 단순 규칙 q1_rel>0", q)]:
        print(f"  {name:<24}  {m['accuracy']*100:5.1f}%  {m['precision']*100:5.1f}%  {m['recall']*100:5.1f}%  {m['f1']:.3f}")
    for k in ["significance_vs_baseline", "significance_vs_q1_rule"]:
        s = report_test[k]
        print(f"  {'기준선' if k.endswith('baseline') else '1분기 단순 규칙'} 대비: 차이 {s['accuracy_diff']*100:+.1f}%p · McNemar p={s['mcnemar']['p_value']:.3f} · 95% CI [{s['bootstrap_ci95']['low']*100:+.1f}%p, {s['bootstrap_ci95']['high']*100:+.1f}%p] → {'유의함' if s['significant'] else '유의하지 않음'}")
    bd = report_test["bands"]
    print(f"  세 칸(시험 행): 성장 쪽 {bd['성장 쪽']} · 판단 어려움 {bd['판단 어려움']} · 비성장 쪽 {bd['비성장 쪽']} · 커버리지 {pct(bd['coverage'])} · 확신 칸 정확도 {pct(bd['confident_acc'])}")
    print("\n[잎] 비율  학습행  회사수")
    for n in leafs:
        print(f"     {n['ratio']*100:5.1f}%  {n['samples']:5d}  {n['companies']:5d}")
    print(f"\n서비스용 모델: {serve['train_years'][0]}~{serve['train_years'][-1]}년 {len(serve_rows)}행으로 다시 학습 (시험 평가 없음), 잎 {sum(1 for n in serve_nodes if 'feature' not in n)}개")
    print(f"\n시험 예측 해시 {pred_hash[:12]} · 트리 해시 {tree['hash'][:12]} · 서비스용 해시 {serve['hash'][:12]} (두 번 실행해 같으면 재현됨)")
    print("저장: data/model/tree-q1.json, data/model/tree-q1-serve.json, tests/results/model-eval-q1.json")


if __name__ == "__main__":
    main()
