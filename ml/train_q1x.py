"""
1분기 모드 + 추가 특징 (12/16 사용자 결정). 오프라인 Python, 키·네트워크 없음.
  python -I ml/train_q1x.py            롤링 검증(2019~2022)만: 특징 묶음 × 모델을 고르고 보고한다. 시험 세트는 읽지 않는다.
  python -I ml/train_q1x.py --final    롤링 검증에서 고른 설정(tests/results/rolling-q1x.json)으로 시험(2023~2024)을 한 번 평가하고 내보낸다.
  python -I ml/train_q1x.py --refit    (12/18 매출 계정 수정 후) 고른 설정을 바꾸지 않고 새 자료로 롤링 검증만 다시 한다 → tests/results/rolling-q1x-refit.json·md
  python -I ml/train_q1x.py --refit --final   같은 설정으로 다시 학습하고 시험을 한 번 평가한다 (시험 세트 다섯 번째 사용: 자료 수정 후 재평가, 설정 변경 없음).
                                              수정 전 결과는 data/model/tree-q1x-before-fix.json, model-eval-q1x-before-fix.json으로 남긴다.
입력: data/features-q1.json (npm run build-features-q1)
출력: tests/results/rolling-q1x.json·md (롤링) / data/model/tree-q1x.json·tree-q1x-serve.json, data/model/model-eval-q1x.json (--final)
기존 1분기 결과(tree-q1.json, tree-q1-serve.json, model-eval-q1.json)는 건드리지 않는다.

정한 것 (데이터를 보기 전에 고정, 개발기록.md 12/16 절):
- 시점은 그대로 t+1년 1분기 기한 다음 날. 3분기 보고서는 q4_g 재료로만 쓴다.
- 바탕 A안·B안(train_q1.py와 같음) + 1분기(q1_g, q1_rel, q1_margin) 위에 추가 묶음을 더한다.
  추가 묶음: 4분기(q4_g) / 가속도(accel) / 계절성(q1_share, est_rel) / 1분기 영업이익(q1_oi_g) / 업종 흐름(ind_q1_med, ind_q1_med_chg).
  후보 묶음: 연간만(참고), 1분기(지금 모델), 1분기+각 묶음 하나, 1분기+전부, 1분기+전부−각 묶음 하나 = 13묶음.
  재무상태(asset_g, debt_ratio)는 12/15 롤링 검증에서 도움이 안 돼 넣지 않는다.
- 모델: 결정 트리 깊이 3·4, HGB, 랜덤 포레스트 (train_q1.py의 비교 설정 그대로). 13묶음 × 2바탕 × 4모델 = 104가지.
- 고르는 순서(지금과 같음): 롤링 평균 정확도 → 합친 F1 → 특징 수 적은 것 → 단순한 모델(트리 3 → 트리 4 → HGB → 랜덤 포레스트) → B안.
- (12/16 추가 규칙 2, 모델 종류) 바탕·묶음마다 먼저 트리(깊이 3·4 중 위 순서로 앞선 것)를 두고, HGB·랜덤 포레스트는 그 트리보다 롤링 평균이 1%p 이상 높을 때만 후보가 된다.
  쓰게 되면 화면 판단 경로는 대리 트리(깊이 3, 예측 모델의 학습 행 예측을 학습)로 그리고, 시험 세트에서 예측 모델과 대리 트리의 일치율을 남긴다.
- (12/16 추가 규칙 1, 채택 기준) 위에서 남은 새 특징 묶음(1분기+…) 후보 중 1등이 1분기 기본 모델(12/15 선택: B안+1분기 트리 깊이 3)의
  롤링 평균보다 2%p 이상 높을 때만 채택한다 (104가지 중 최고점을 고르는 부풀림 방지). 미달이면 1분기 기본 모델을 유지한다.
- 시험(2023~2024)은 채택했을 때만 고른 뒤 한 번 평가한다 (시험 세트 네 번째 사용). 비교: 12/15 1분기 트리(tree-q1.json), 1분기 단순 규칙 q1_rel>0, 기준선 rel_g1>0.
  유지하면 시험을 다시 평가하지 않는다 (같은 모델이고 12/15 시험 성적 71.3%를 그대로 쓴다, 시험 세트 사용 3번 그대로).
"""
import hashlib
import json
import os
import sys

import numpy as np
import sklearn
from sklearn.tree import DecisionTreeClassifier

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from train_q1 import BASES, COMPARE, FOLDS, LABELS as Q1_LABELS, load, matrix, pct, q1_baseline, rolling, rolling_rule, tree_maker  # noqa: E402
from train_tree import MIN_LEAF, baseline, export, metrics, significance, walk  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEST = [2023, 2024]
FINAL_LAST = 2022
Q1 = ["q1_g", "q1_rel", "q1_margin"]
GROUPS = {
    "4분기": ["q4_g"],
    "가속도": ["accel"],
    "계절성": ["q1_share", "est_rel"],
    "1분기 영업이익": ["q1_oi_g"],
    "업종 흐름": ["ind_q1_med", "ind_q1_med_chg"],
}
ALL_NEW = [f for g in GROUPS.values() for f in g]
BUNDLES = {"연간만": [], "1분기": Q1}
BUNDLES.update({f"1분기+{g}": Q1 + fs for g, fs in GROUPS.items()})
BUNDLES["1분기+전부"] = Q1 + ALL_NEW
BUNDLES.update({f"1분기+전부−{g}": Q1 + [f for f in ALL_NEW if f not in fs] for g, fs in GROUPS.items()})
MODELS = {
    "트리 3": tree_maker(3),
    "트리 4": tree_maker(4),
    "HGB": COMPARE["HGB"],
    "랜덤 포레스트": COMPARE["랜덤 포레스트"],
}
SIMPLE = list(MODELS)  # 단순한 순서
REF = ("B", "1분기", "트리 3")  # 1분기 기본 모델 (12/15 선택 설정)
ADOPT_MARGIN = 0.02  # 규칙 1
MODEL_MARGIN = 0.01  # 규칙 2
EPS = 1e-9
# 1분기·계절성 값이 없어 결측 방향으로 판단되면 화면에서 예측하지 않고 판단 어려움으로 둔다 (12/18 사용자 결정, lib/tree.ts와 같게)
HOLD = ["q1_g", "q1_rel", "q1_margin", "q1_oi_g", "accel", "q1_share", "est_rel"]


def held(nodes, x):
    """판단 경로에 1분기·계절성 특징이 값 없이(결측 방향으로) 지나간 갈래가 있는지"""
    n = nodes[0]
    hit = False
    while "feature" in n:
        v = x.get(n["feature"])
        miss = v is None
        if miss and n["feature"] in HOLD:
            hit = True
        n = nodes[n["left"] if (n["missing_left"] if miss else v <= n["threshold"]) else n["right"]]
    return hit
LABELS = {
    **Q1_LABELS,
    "q4_g": "직전 4분기 매출 증가율(전년 동기 대비)",
    "accel": "성장 가속도",
    "q1_share": "평소 1분기 매출 비중",
    "est_rel": "계절성 보정 연간 매출의 업종 대비 증가율",
    "q1_oi_g": "1분기 영업이익 증가율(전년 동기 대비)",
    "ind_q1_med": "업종 1분기 매출 증가율 중앙값",
    "ind_q1_med_chg": "업종 1분기 중앙값의 전년 대비 변화",
}
ROLL_JSON = os.path.join(ROOT, "tests", "results", "rolling-q1x.json")
REFIT_JSON = os.path.join(ROOT, "tests", "results", "rolling-q1x-refit.json")
REFIT_MD = os.path.join(ROOT, "tests", "results", "rolling-q1x-refit.md")
FIXED = ("B", "1분기+전부−업종 흐름", "트리 3")  # 12/18 재평가에서 바꾸지 않는 설정
ROLL_MD = os.path.join(ROOT, "tests", "results", "rolling-q1x.md")


def order_key(c):
    return (-c["valid_mean"], -c["f1_pooled"], len(c["features"]), SIMPLE.index(c["model"]), 0 if c["base"] == "B" else 1)


def select():
    rows = [r for r in load() if r["label"] is not None]
    dev = [r for r in rows if r["year"] <= FINAL_LAST]  # 시험 연도 행은 여기서 버린다
    assert max(r["year"] for r in dev) <= FINAL_LAST
    cover = {f: {str(t): round(float(np.mean([r["features"].get(f) is not None for r in dev if r["year"] == t])), 3) for t in FOLDS} for f in ALL_NEW}
    rules = {"기준선 rel_g1 > 0": rolling_rule(dev, baseline), "1분기 단순 규칙 q1_rel > 0": rolling_rule(dev, q1_baseline)}
    q1rule = rules["1분기 단순 규칙 q1_rel > 0"]["valid_mean"]
    q1rule_folds = {t: float(np.mean(q1_baseline([r for r in dev if r["year"] == t]) == np.array([r["label"] for r in dev if r["year"] == t]))) for t in FOLDS}

    cands = []
    for base, cfg in BASES.items():
        for bname, extra in BUNDLES.items():
            feats = cfg["features"] + extra
            for mname, make in MODELS.items():
                r = rolling(dev, feats, cfg["start"], make=make)
                diff_folds = [f["valid_acc"] - q1rule_folds[f["t"]] for f in r["folds"]]
                c = {"base": base, "bundle": bname, "model": mname, "features": feats, "start": cfg["start"], **r,
                     "vs_q1_rule": round(r["valid_mean"] - q1rule, 4), "vs_q1_rule_folds_won": int(sum(d > 0 for d in diff_folds))}
                cands.append(c)
                print(f"[롤링] {base}안 {bname:<16} {mname:<7} 평균 {pct(r['valid_mean'])} ({pct(r['valid_min'])}~{pct(r['valid_max'])}) · F1 {r['f1_pooled']:.3f} · 단순 규칙 대비 {c['vs_q1_rule']*100:+.1f}%p", flush=True)
    raw_best = sorted(cands, key=order_key)[0]  # 참고: 규칙 없이 104가지 중 1등

    # 규칙 2: 바탕·묶음마다 트리 → HGB·랜덤 포레스트는 그 트리보다 1%p 이상 높을 때만
    eff = {}
    for base in BASES:
        for bname in BUNDLES:
            cs = [c for c in cands if c["base"] == base and c["bundle"] == bname]
            tree_best = sorted([c for c in cs if c["model"].startswith("트리")], key=order_key)[0]
            ok = [tree_best] + [c for c in cs if not c["model"].startswith("트리") and c["valid_mean"] >= tree_best["valid_mean"] + MODEL_MARGIN - EPS]
            eff[(base, bname)] = {**sorted(ok, key=order_key)[0], "tree_valid_mean": tree_best["valid_mean"], "tree_model": tree_best["model"]}
    # 규칙 1: 새 특징 묶음 1등이 1분기 기본 모델보다 2%p 이상 높을 때만 채택
    ref = next(c for c in cands if (c["base"], c["bundle"], c["model"]) == REF)
    best_new = sorted([v for (b, n), v in eff.items() if n.startswith("1분기+")], key=order_key)[0]
    adopted = best_new["valid_mean"] >= ref["valid_mean"] + ADOPT_MARGIN - EPS
    best = best_new if adopted else ref

    # 새 특징이 도움이 됐는지: 같은 바탕·모델에서 (1분기+묶음) − 1분기, 전부 − (전부−묶음)
    get = {(c["base"], c["bundle"], c["model"]): c["valid_mean"] for c in cands}
    helps = []
    for g in GROUPS:
        for base in BASES:
            for m in MODELS:
                helps.append({"group": g, "base": base, "model": m,
                              "add_alone": round(get[(base, f"1분기+{g}", m)] - get[(base, "1분기", m)], 4),
                              "drop_from_all": round(get[(base, "1분기+전부", m)] - get[(base, f"1분기+전부−{g}", m)], 4)})
    help_summary = {g: {"add_alone_mean": round(float(np.mean([h["add_alone"] for h in helps if h["group"] == g])), 4),
                        "add_alone_positive": f"{sum(h['add_alone'] > 0 for h in helps if h['group'] == g)}/{len(BASES) * len(MODELS)}",
                        "drop_from_all_mean": round(float(np.mean([h["drop_from_all"] for h in helps if h["group"] == g])), 4),
                        "drop_from_all_positive": f"{sum(h['drop_from_all'] > 0 for h in helps if h['group'] == g)}/{len(BASES) * len(MODELS)}"} for g in GROUPS}
    bundle_best = {}
    for bname in BUNDLES:
        cs = sorted([c for c in cands if c["bundle"] == bname], key=order_key)
        bundle_best[bname] = {k: cs[0][k] for k in ("base", "model", "valid_mean", "valid_min", "valid_max", "f1_pooled", "vs_q1_rule", "vs_q1_rule_folds_won")}

    out = {
        "selection_rule": "롤링 검증(2019~2022) 평균 정확도 → 합친 F1 → 특징 수 적은 것 → 단순한 모델(트리 3 → 트리 4 → HGB → 랜덤 포레스트) → B안. 시험 세트는 읽지 않음",
        "rows_dev": len(dev),
        "coverage": cover,
        "rolling_rules": rules,
        "candidates": cands,
        "bundle_best": bundle_best,
        "helps": helps,
        "help_summary": help_summary,
        "rules": {"adopt": f"새 특징 묶음 1등이 1분기 기본 모델({' '.join(REF)})보다 롤링 평균 {ADOPT_MARGIN*100:.0f}%p 이상 높을 때만 채택",
                  "model": f"HGB·랜덤 포레스트는 같은 바탕·묶음의 트리보다 롤링 평균 {MODEL_MARGIN*100:.0f}%p 이상 높을 때만"},
        "reference": {k: ref[k] for k in ("base", "bundle", "model", "valid_mean", "f1_pooled", "vs_q1_rule")},
        "best_new": {k: best_new[k] for k in ("base", "bundle", "model", "valid_mean", "f1_pooled", "vs_q1_rule", "tree_valid_mean", "tree_model")},
        "best_new_vs_reference": round(best_new["valid_mean"] - ref["valid_mean"], 4),
        "raw_best_of_all": {k: raw_best[k] for k in ("base", "bundle", "model", "valid_mean")},
        "effective_by_bundle": [{"base": b, "bundle": n, **{k: v[k] for k in ("model", "valid_mean", "tree_model", "tree_valid_mean")}} for (b, n), v in eff.items()],
        "adopted": adopted,
        "chosen": {**{k: best[k] for k in ("base", "bundle", "model", "features", "start", "valid_mean", "f1_pooled", "vs_q1_rule")}, "adopted": adopted},
        "sklearn": sklearn.__version__,
    }
    out["hash"] = hashlib.sha1(json.dumps(out, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    with open(ROLL_JSON, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)

    md = ["# 1분기 + 추가 특징 롤링 검증 (2019~2022, 시험 세트 미사용)", "", f"선택 규칙: {out['selection_rule']}", "",
          f"기준선 rel_g1>0 {pct(rules['기준선 rel_g1 > 0']['valid_mean'])} · 1분기 단순 규칙 q1_rel>0 {pct(q1rule)}", "",
          "## 추가 특징이 있는 행 비율 (검증 연도별)", "", "| 특징 | " + " | ".join(str(t) for t in FOLDS) + " |", "|---|" + "---|" * len(FOLDS)]
    md += [f"| {f} | " + " | ".join(pct(cover[f][str(t)]) for t in FOLDS) + " |" for f in ALL_NEW]
    md += ["", "## 묶음별 가장 좋은 설정", "", "| 묶음 | 바탕 | 모델 | 평균 | 최저~최고 | F1 | 단순 규칙 대비 | 단순 규칙을 이긴 해 |", "|---|---|---|---|---|---|---|---|"]
    md += [f"| {b} | {v['base']} | {v['model']} | {pct(v['valid_mean'])} | {pct(v['valid_min'])}~{pct(v['valid_max'])} | {v['f1_pooled']:.3f} | {v['vs_q1_rule']*100:+.1f}%p | {v['vs_q1_rule_folds_won']}/4 |" for b, v in bundle_best.items()]
    md += ["", "## 새 특징이 도움이 됐는지 (같은 바탕·모델 8가지 평균, %p)", "", "| 묶음 | 1분기에 하나만 더함 | (더한 쪽이 높은 경우) | 전부에서 하나만 뺌(뺀 만큼 손해) | (손해인 경우) |", "|---|---|---|---|---|"]
    md += [f"| {g} | {v['add_alone_mean']*100:+.2f} | {v['add_alone_positive']} | {v['drop_from_all_mean']*100:+.2f} | {v['drop_from_all_positive']} |" for g, v in help_summary.items()]
    md += ["", "## 채택 판단 (규칙 1·2)", "",
           f"- 1분기 기본 모델({' '.join(REF)}): {pct(ref['valid_mean'])}",
           f"- 규칙 2를 거친 새 특징 묶음 1등: {best_new['base']}안 {best_new['bundle']} · {best_new['model']} {pct(best_new['valid_mean'])} (같은 묶음 트리 {best_new['tree_model']} {pct(best_new['tree_valid_mean'])})",
           f"- 차이 {(best_new['valid_mean'] - ref['valid_mean'])*100:+.1f}%p → {'채택 (2%p 이상)' if adopted else '미달, 1분기 기본 모델 유지'}",
           f"- 참고: 규칙 없이 104가지 중 1등 {raw_best['base']}안 {raw_best['bundle']} · {raw_best['model']} {pct(raw_best['valid_mean'])}"]
    md += ["", "## 전체 후보", "", "| 바탕 | 묶음 | 모델 | 평균 | 최저~최고 | F1 | 단순 규칙 대비 |", "|---|---|---|---|---|---|---|"]
    md += [f"| {c['base']} | {c['bundle']} | {c['model']} | {pct(c['valid_mean'])} | {pct(c['valid_min'])}~{pct(c['valid_max'])} | {c['f1_pooled']:.3f} | {c['vs_q1_rule']*100:+.1f}%p |" for c in sorted(cands, key=order_key)]
    md += ["", f"**고른 것**: {best['base']}안 + {best['bundle']} · {best['model']} (롤링 평균 {pct(best['valid_mean'])}, 단순 규칙 대비 {best['vs_q1_rule']*100:+.1f}%p){'' if adopted else ' — 1분기 기본 모델 유지'}", "", f"해시 {out['hash'][:12]} · scikit-learn {sklearn.__version__}"]
    with open(ROLL_MD, "w", encoding="utf-8") as f:
        f.write("\n".join(md) + "\n")

    print(f"\n새 특징 묶음 1등(규칙 2 적용): {best_new['base']}안 {best_new['bundle']} · {best_new['model']} {pct(best_new['valid_mean'])} vs 1분기 기본 모델 {pct(ref['valid_mean'])} → {(best_new['valid_mean'] - ref['valid_mean'])*100:+.1f}%p → {'채택' if adopted else '미달, 1분기 기본 모델 유지'}")
    print(f"고른 것: {best['base']}안 + {best['bundle']} · {best['model']} · 롤링 평균 {pct(best['valid_mean'])} (1분기 단순 규칙 {pct(q1rule)} 대비 {best['vs_q1_rule']*100:+.1f}%p)")
    print("저장: tests/results/rolling-q1x.json, tests/results/rolling-q1x.md (시험 세트는 읽지 않음)")
    print(f"해시 {out['hash'][:12]}")


def refit_rolling():
    """매출 계정 수정 후: 설정은 그대로(FIXED) 두고 새 자료로 롤링 검증만. 비교로 1분기 기본 모델·단순 규칙·기준선도 같은 자료로"""
    with open(ROLL_JSON, encoding="utf-8") as f:
        old = json.load(f)
    chosen = old["chosen"]
    if (chosen["base"], chosen["bundle"], chosen["model"]) != FIXED:
        sys.exit(f"[중단] 고른 설정이 {FIXED}와 다릅니다.")
    rows = [r for r in load() if r["label"] is not None]
    dev = [r for r in rows if r["year"] <= FINAL_LAST]  # 시험 연도 행은 여기서 버린다
    assert max(r["year"] for r in dev) <= FINAL_LAST
    r_new = rolling(dev, chosen["features"], chosen["start"], make=MODELS[chosen["model"]])
    ref_cfg = BASES[REF[0]]
    r_ref = rolling(dev, ref_cfg["features"] + BUNDLES[REF[1]], ref_cfg["start"], make=MODELS[REF[2]])
    rules = {"1분기 단순 규칙 q1_rel > 0": rolling_rule(dev, q1_baseline), "기준선 rel_g1 > 0": rolling_rule(dev, baseline)}
    old_ref = next((c for c in old.get("candidates", []) if (c["base"], c["bundle"], c["model"]) == REF), None)
    out = {
        "note": "12/18 매출 계정 수정(전체 재무제표 보충, 금융업 제외 규칙) 후 같은 설정으로 다시 잰 롤링 검증. 설정 선택은 다시 하지 않았다.",
        "chosen": {**chosen, **{k: r_new[k] for k in ("valid_mean", "valid_min", "valid_max", "f1_pooled", "coverage", "confident_acc", "folds")}, "adopted": True},
        "before_fix": {"valid_mean": chosen["valid_mean"], "folds": chosen.get("folds")},
        "ref_q1": {"config": list(REF), **r_ref, "before_fix_valid_mean": old_ref["valid_mean"] if old_ref else None},
        "rules": rules,
        "dev_rows": len(dev),
        "dev_rows_by_year": {str(t): sum(r["year"] == t for r in dev) for t in sorted(set(r["year"] for r in dev))},
    }
    out["hash"] = hashlib.sha1(json.dumps(out, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    with open(REFIT_JSON, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    lines = [f"# 롤링 검증 다시 재기 (매출 계정 수정 후, 설정 {' '.join(FIXED)} 그대로)", "",
             f"- 설정 모델: {pct(chosen['valid_mean'])} → **{pct(r_new['valid_mean'])}** (해마다 " + ", ".join(f"{f['t']} {pct(f['valid_acc'])}" for f in r_new["folds"]) + ")",
             f"- 1분기 기본 모델({' '.join(REF)}): {pct(old_ref['valid_mean']) if old_ref else '-'} → {pct(r_ref['valid_mean'])}",
             *[f"- {k}: {pct(v['valid_mean'])}" for k, v in rules.items()],
             f"- 학습·검증 행(라벨 있음, ~2022): {len(dev)}", ""]
    with open(REFIT_MD, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    print("\n".join(lines))
    print("저장: tests/results/rolling-q1x-refit.json·md (시험 세트는 읽지 않음)")


def xof(rows, feats):
    """특징만 (라벨 없는 2025년 행 포함)"""
    return np.array([[np.nan if r["features"].get(k) is None else float(r["features"][k]) for k in feats] for r in rows], dtype=float)


def label_ratios(model, train_rows, Xtr, nodes):
    """대리 트리의 잎 ratio는 예측 모델이 성장이라 한 비율이다. 화면의 "과거 사례 중 실제 성장 비율"용으로 실제 라벨 비율을 따로 붙인다"""
    by = {}
    for leaf, r in zip(model.apply(Xtr), train_rows):
        by.setdefault(int(leaf), []).append(r["label"])
    for n in nodes:
        if "feature" not in n:
            n["label_ratio"] = round(float(np.mean(by[n["id"]])), 4) if n["id"] in by else None
    return nodes


def fit_explained(chosen, train_rows, feats):
    """예측 모델과 화면용 트리(트리면 그 자체, 아니면 대리 트리 깊이 3)"""
    Xtr, ytr = matrix(train_rows, feats)
    if chosen["model"].startswith("트리"):
        m = DecisionTreeClassifier(max_depth=int(chosen["model"].split()[-1]), min_samples_leaf=MIN_LEAF, random_state=0).fit(Xtr, ytr)
        return m, m, export(m, feats, train_rows, Xtr)
    m = MODELS[chosen["model"]]().fit(Xtr, ytr)
    sur = DecisionTreeClassifier(max_depth=3, min_samples_leaf=MIN_LEAF, random_state=0).fit(Xtr, m.predict(Xtr))
    return m, sur, label_ratios(sur, train_rows, Xtr, export(sur, feats, train_rows, Xtr))


def final(refit=False):
    src = REFIT_JSON if refit else ROLL_JSON
    if not os.path.exists(src):
        sys.exit(f"[중단] 롤링 검증 결과가 없습니다. 먼저 python -I ml/train_q1x.py{' --refit' if refit else ''}")
    with open(src, encoding="utf-8") as f:
        chosen = json.load(f)["chosen"]
    before = None
    if refit:
        if (chosen["base"], chosen["bundle"], chosen["model"]) != FIXED:
            sys.exit("[중단] 재평가 설정이 바뀌었습니다.")
        mdir = os.path.join(ROOT, "data", "model")
        for name in ("tree-q1x", "model-eval-q1x"):
            keep = os.path.join(mdir, f"{name}-before-fix.json")
            if not os.path.exists(keep):  # 수정 전 결과를 한 번만 남긴다
                with open(os.path.join(mdir, f"{name}.json"), encoding="utf-8") as f, open(keep, "w", encoding="utf-8") as g:
                    g.write(f.read())
        with open(os.path.join(mdir, "model-eval-q1x-before-fix.json"), encoding="utf-8") as f:
            b = json.load(f)
        with open(REFIT_JSON, encoding="utf-8") as f:
            rf = json.load(f)
        before = {"accuracy": b["test"]["tree"]["accuracy"], "n": b["test"]["tree"]["n"], "tree_hash": b["tree_hash"], "file": "data/model/model-eval-q1x-before-fix.json",
                  "rolling_valid_mean": rf["before_fix"]["valid_mean"], "rolling_valid_mean_after": rf["chosen"]["valid_mean"]}
    all_rows = load()
    rows = [r for r in all_rows if r["label"] is not None]
    feats = chosen["features"]

    if not chosen["adopted"]:
        # 규칙 1 미달: 1분기 기본 모델 유지. 같은 모델을 다시 만들어 12/15 것과 같은지만 확인하고, 시험은 다시 평가하지 않는다
        with open(os.path.join(ROOT, "data", "model", "tree-q1.json"), encoding="utf-8") as f:
            old = json.load(f)
        tr = [r for r in rows if chosen["start"] <= r["year"] <= FINAL_LAST]
        _, _, nodes = fit_explained(chosen, tr, feats)
        if old["features"] != feats or old["nodes"] != nodes:
            sys.exit("[중단] 다시 만든 1분기 기본 모델이 12/15 tree-q1.json과 다릅니다.")
        with open(os.path.join(ROOT, "tests", "results", "model-eval-q1.json"), encoding="utf-8") as f:
            prev = json.load(f)
        report = {"chosen": chosen, "adopted": False, "test_use": "추가 사용 없음 (시험 세트 3번 그대로). 1분기 기본 모델 유지, 12/15 시험 성적 그대로",
                  "test": prev["test"], "tree_hash": old["hash"]}
        with open(os.path.join(ROOT, "data", "model", "model-eval-q1x.json"), "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=1)
        print(f"규칙 1 미달 → 1분기 기본 모델 유지 (다시 만든 트리가 12/15 tree-q1.json과 같음, 해시 {old['hash'][:12]}). 시험은 다시 평가하지 않음.")
        print(f"시험 성적(12/15): {prev['test']['tree']['accuracy']*100:.1f}% · 저장: data/model/model-eval-q1x.json")
        return

    surrogate = not chosen["model"].startswith("트리")
    train_rows = [r for r in rows if chosen["start"] <= r["year"] <= FINAL_LAST]
    test_rows = [r for r in rows if r["year"] in TEST]
    model, shown, nodes = fit_explained(chosen, train_rows, feats)
    Xte, yte = matrix(test_rows, feats)
    pred = model.predict(Xte)
    base_pred = baseline(test_rows)
    q1_pred = q1_baseline(test_rows)
    with open(os.path.join(ROOT, "data", "model", "tree-q1.json"), encoding="utf-8") as f:
        old = json.load(f)
    old_pred = np.array([1 if walk(old["nodes"], {k: r["features"].get(k) for k in old["features"]})["ratio"] > 0.5 else 0 for r in test_rows], dtype=int)
    proba = model.predict_proba(Xte)[:, 1]
    up, down = proba >= 0.6, proba < 0.4
    conf = up | down
    report_test = {
        "tree": metrics(yte, pred),
        "baseline": metrics(yte, base_pred),
        "q1_rule": metrics(yte, q1_pred),
        "q1_tree_1215": metrics(yte, old_pred),
        "significance_vs_baseline": significance(yte, pred, base_pred),
        "significance_vs_q1_rule": significance(yte, pred, q1_pred),
        "significance_vs_q1_tree_1215": significance(yte, pred, old_pred),
        "by_year": {str(y): metrics(*(lambda rs: (matrix(rs, feats)[1], model.predict(matrix(rs, feats)[0])))([r for r in test_rows if r["year"] == y])) for y in TEST},
        "bands": {"coverage": round(float(conf.mean()), 4), "confident_acc": round(float(np.mean(up[conf].astype(int) == yte[conf])), 4) if conf.any() else None,
                  "성장 쪽": int(up.sum()), "판단 어려움": int((~conf).sum()), "비성장 쪽": int(down.sum())},
    }
    def band_rows(mask_up, mask_down, mask_mid):
        return {name: {"rows": int(mk.sum()), "actual_growth_rate": round(float(yte[mk].mean()), 4) if mk.any() else None}
                for name, mk in [("성장 쪽", mask_up), ("판단 어려움", mask_mid), ("비성장 쪽", mask_down)]}
    hold = np.array([held(nodes, {k: r["features"].get(k) for k in feats}) for r in test_rows])
    report_test["bands_actual"] = band_rows(up, down, ~conf)
    report_test["hold_missing"] = {"rows": int(hold.sum()), "accuracy_if_predicted": round(float(np.mean(pred[hold] == yte[hold])), 4) if hold.any() else None}
    report_test["bands_actual_screen"] = band_rows(up & ~hold, down & ~hold, (~conf) | hold)  # 화면 규칙(결측 보류) 적용
    if surrogate:
        report_test["surrogate_agreement"] = round(float(np.mean(shown.predict(Xte) == pred)), 4)
    X_all = xof(all_rows, feats)
    if not np.allclose(shown.predict_proba(X_all)[:, 1], [walk(nodes, {k: r["features"].get(k) for k in feats})["ratio"] for r in all_rows], atol=1e-4):
        sys.exit("[중단] 내보낸 규칙과 scikit-learn이 다릅니다.")
    pred_hash = hashlib.sha1(json.dumps([[r["companyId"], r["year"], int(p)] for r, p in zip(test_rows, pred)]).encode()).hexdigest()

    # 서비스용: 라벨 있는 모든 해로 다시 학습 (시험 평가 없음)
    serve_rows = [r for r in rows if r["year"] >= chosen["start"]]
    serve_model, serve_shown, serve_nodes = fit_explained(chosen, serve_rows, feats)
    if not np.allclose(serve_shown.predict_proba(X_all)[:, 1], [walk(serve_nodes, {k: r["features"].get(k) for k in feats})["ratio"] for r in all_rows], atol=1e-4):
        sys.exit("[중단] 서비스용 내보낸 규칙과 scikit-learn이 다릅니다.")
    tree = {
        "mode": "q1x", "plan": f"{chosen['base']}+{chosen['bundle']}", "model": chosen["model"], "surrogate": surrogate,
        "depth": 3 if surrogate else int(chosen["model"].split()[-1]), "min_samples_leaf": MIN_LEAF,
        "features": feats, "labels": {k: LABELS[k] for k in feats}, "train_years": list(range(chosen["start"], FINAL_LAST + 1)),
        "valid_years": FOLDS, "test_years": TEST, "nodes": nodes, "test": report_test["tree"], "baseline_test": report_test["baseline"],
        "significance": report_test["significance_vs_baseline"], "sklearn": sklearn.__version__,
    }
    if surrogate:
        tree["surrogate_agreement_test"] = report_test["surrogate_agreement"]
    tree["hash"] = hashlib.sha1(json.dumps(tree, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    with open(os.path.join(ROOT, "data", "model", "tree-q1x.json"), "w", encoding="utf-8") as f:
        json.dump(tree, f, ensure_ascii=False, indent=1)
    serve = {**{k: v for k, v in tree.items() if k not in ("nodes", "hash", "train_years")}, "serve": True,
             "train_years": sorted(set(r["year"] for r in serve_rows)), "nodes": serve_nodes, "evaluated_tree_hash": tree["hash"],
             "note": "예측은 이 모델(라벨 있는 모든 해로 학습). test·baseline_test·significance는 시험한 모델(~2022 학습, tree-q1x.json)의 시험 성적이다."}
    if surrogate:
        # 화면 예측은 예측 모델의 확률 (앱은 HGB·랜덤 포레스트를 돌릴 수 없어 미리 계산), 판단 경로는 대리 트리
        serve["predictions"] = {f"{r['companyId']}:{r['year']}": round(float(p), 4) for r, p in zip(all_rows, serve_model.predict_proba(X_all)[:, 1])}
        serve["note"] += " 예측은 predictions(예측 모델 확률), 판단 경로는 대리 트리(nodes, 잎 ratio = 예측 모델이 성장이라 한 비율, label_ratio = 실제 성장 비율)."
    serve["hash"] = hashlib.sha1(json.dumps(serve, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    with open(os.path.join(ROOT, "data", "model", "tree-q1x-serve.json"), "w", encoding="utf-8") as f:
        json.dump(serve, f, ensure_ascii=False, indent=1)
    use = ("시험 세트 다섯 번째 사용 (5: 매출 계정 수정 후 재평가, 설정 변경 없음. 1: 첫 실행, 2: 2017 시점 버그 수정, 3: 1분기 모드, 4: 1분기+추가 특징)" if refit
           else "시험 세트 네 번째 사용 (1: 첫 실행, 2: 2017 시점 버그 수정, 3: 1분기 모드, 4: 1분기+추가 특징)")
    report = {"chosen": chosen, "adopted": True, "test_use": use, "refit": refit, "before_fix": before,
              "test": report_test, "test_prediction_hash": pred_hash, "tree_hash": tree["hash"], "serve_hash": serve["hash"], "sklearn": sklearn.__version__}
    with open(os.path.join(ROOT, "data", "model", "model-eval-q1x.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)

    print(f"고른 것(롤링 검증): {chosen['base']}안 + {chosen['bundle']} · {chosen['model']} → {chosen['start']}~{FINAL_LAST}년 학습, 시험 {len(test_rows)}행")
    print("\n[시험 2023~2024, 한 번]              정확도  정밀도  재현율  F1")
    for name, m in [("1분기+추가 특징", report_test["tree"]), ("12/15 1분기 트리", report_test["q1_tree_1215"]), ("1분기 단순 규칙 q1_rel>0", report_test["q1_rule"]), ("기준선 rel_g1>0", report_test["baseline"])]:
        print(f"  {name:<28}  {m['accuracy']*100:5.1f}%  {m['precision']*100:5.1f}%  {m['recall']*100:5.1f}%  {m['f1']:.3f}")
    for k, name in [("significance_vs_q1_tree_1215", "12/15 1분기 트리"), ("significance_vs_q1_rule", "1분기 단순 규칙"), ("significance_vs_baseline", "기준선")]:
        s_ = report_test[k]
        print(f"  {name} 대비: {s_['accuracy_diff']*100:+.1f}%p · McNemar p={s_['mcnemar']['p_value']:.3f} · 95% CI [{s_['bootstrap_ci95']['low']*100:+.1f}, {s_['bootstrap_ci95']['high']*100:+.1f}]%p → {'유의함' if s_['significant'] else '유의하지 않음'}")
    for y, m in report_test["by_year"].items():
        print(f"  {y}: {m['accuracy']*100:.1f}%")
    if surrogate:
        print(f"  대리 트리(깊이 3)와 예측 모델 일치율(시험): {report_test['surrogate_agreement']*100:.1f}%")
    for key, title in [("bands_actual", "세 칸(잎 비율 60/40)"), ("bands_actual_screen", "세 칸(화면 규칙: 1분기·계절성 결측 방향이면 판단 어려움)")]:
        print(f"  {title}: " + " · ".join(f"{k} {v['rows']}행(실제 성장 {pct(v['actual_growth_rate'])})" for k, v in report_test[key].items()))
    hm = report_test["hold_missing"]
    print(f"  1분기·계절성 결측 방향으로 판단된 시험 행: {hm['rows']}행 (그대로 예측했다면 정확도 {pct(hm['accuracy_if_predicted'])})")
    bd = report_test["bands"]
    print(f"  세 칸: 성장 쪽 {bd['성장 쪽']} · 판단 어려움 {bd['판단 어려움']} · 비성장 쪽 {bd['비성장 쪽']} · 확신 칸 정확도 {pct(bd['confident_acc'])}")
    print(f"\n시험 예측 해시 {pred_hash[:12]} · 트리 해시 {tree['hash'][:12]} · 서비스용 해시 {serve['hash'][:12]}")
    print("저장: data/model/tree-q1x.json, data/model/tree-q1x-serve.json, data/model/model-eval-q1x.json")


if __name__ == "__main__":
    if "--refit" in sys.argv:
        final(refit=True) if "--final" in sys.argv else refit_rolling()
    else:
        final() if "--final" in sys.argv else select()
