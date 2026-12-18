// 결정 트리 규칙(data/model/tree.json, ml/train_tree.py가 내보냄)으로 예측과 판단 경로를 만든다 (12/15 Must 5).
// 내려가는 방법은 ml/train_tree.py walk()와 같다: 값이 없으면 missing_left 쪽, 있으면 값 <= 기준이면 왼쪽.
// 학습 스크립트가 내보낸 규칙과 scikit-learn 예측이 같은지 확인한 뒤 저장하므로, 앱 예측도 학습 모델과 같다.
import { HOLD_IF_MISSING, type AnyFeature } from "./features";

export type TreeNode = {
  id: number;
  samples: number;
  ratio: number; // 이 마디에 온 학습 행 중 라벨 1(다음 해 업종 중앙값보다 높게 성장) 비율
  companies?: number; // 잎: 학습 행(회사·연도) 중 서로 다른 회사 수
  feature?: AnyFeature;
  threshold?: number;
  left?: number;
  right?: number;
  missing_left?: boolean;
};

export type Metrics = { n: number; positive_rate: number | null; accuracy: number; precision: number; recall: number; f1: number; predicted_positive: number };

export type Significance = {
  accuracy_diff: number; // 트리 - 기준선 정확도
  mcnemar: { tree_only_correct: number; baseline_only_correct: number; p_value: number; method: string };
  bootstrap_ci95: { low: number; high: number; resamples: number; seed: number };
  significant: boolean; // McNemar p < 0.05
};

export type Tree = {
  plan: string;
  depth: number;
  min_samples_leaf: number;
  features: AnyFeature[];
  labels: Record<string, string>;
  train_years: number[];
  valid_years: number[];
  test_years: number[];
  nodes: TreeNode[];
  test: Metrics;
  baseline_test: Metrics;
  significance?: Significance;
  sklearn: string;
  hash: string;
};

export type Step = {
  feature: AnyFeature;
  label: string;
  value: number | null;
  threshold: number;
  left: boolean; // 왼쪽(값 <= 기준)으로 갔는지
  missing: boolean; // 값이 없어 학습 때 정해진 쪽으로 갔는지
  toward: "up" | "down"; // 이 답이 보낸 쪽: 간 갈래의 학습 성장 비율이 다른 갈래보다 높으면 더 늘 쪽 (12/18 질문·답 화면)
};

export type Prediction = {
  growth: boolean; // 성장 예측 (잎 비율 > 0.5, scikit-learn predict와 같음)
  ratio: number;
  samples: number; // 잎의 학습 행 수 (회사·연도)
  companies: number | null; // 잎의 서로 다른 회사 수
  leaf: number;
  path: Step[];
  held: boolean; // 1분기·계절성 값이 없어 결측 방향으로 간 갈래가 있음 → 화면에서 예측하지 않고 판단 어려움
};

/** 화면의 세 칸 (12/15 사용자 결정): 잎 비율 60% 이상 성장 쪽, 40~60% 판단 어려움, 40% 미만 비성장 쪽. 시험 성적은 50% 기준 그대로 */
export type Band = "up" | "unclear" | "down";
export const bandOf = (ratio: number): Band => (ratio >= 0.6 ? "up" : ratio >= 0.4 ? "unclear" : "down");
export const BAND_LABEL: Record<Band, string> = { up: "성장 쪽", unclear: "판단 어려움", down: "비성장 쪽" };

export function predict(tree: Tree, features: Partial<Record<AnyFeature, number | null>>): Prediction {
  const byId = new Map(tree.nodes.map((n) => [n.id, n]));
  const path: Step[] = [];
  let n = byId.get(0);
  if (!n) throw new Error("트리 규칙이 비어 있습니다.");
  while (n.feature !== undefined && n.left !== undefined && n.right !== undefined && n.threshold !== undefined) {
    const v = features[n.feature];
    const missing = v === null || v === undefined || Number.isNaN(v);
    const left = missing ? !!n.missing_left : (v as number) <= n.threshold;
    const next = byId.get(left ? n.left : n.right);
    if (!next) throw new Error(`트리 규칙에 ${left ? n.left : n.right}번 마디가 없습니다.`);
    const other = byId.get(left ? n.right : n.left);
    const toward = other && next.ratio < other.ratio ? "down" : "up";
    path.push({ feature: n.feature, label: tree.labels[n.feature] || n.feature, value: missing ? null : (v as number), threshold: n.threshold, left, missing, toward });
    n = next;
  }
  const held = path.some((s) => s.missing && HOLD_IF_MISSING.includes(s.feature));
  return { growth: n.ratio > 0.5, ratio: n.ratio, samples: n.samples, companies: n.companies ?? null, leaf: n.id, path, held };
}
