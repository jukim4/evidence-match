import pandas as pd
from scipy.stats import chi2_contingency

log = pd.read_csv("data/sample_push_log.csv")


def conversion_by_variant(df: pd.DataFrame) -> pd.DataFrame:
    """세그먼트와 문구(A/B)별 발송 수, 결제 수, 전환율을 계산한다."""
    g = df.groupby(["segment", "variant"]).agg(sent=("user_id", "count"), paid=("paid", "sum"))
    g["cvr"] = g["paid"] / g["sent"]
    return g.reset_index()


def chi_square_test(df: pd.DataFrame, segment: str) -> float:
    """한 세그먼트에서 문구 A와 B의 결제 여부 차이를 카이제곱 검정한 p값을 돌려준다."""
    sub = df[df["segment"] == segment]
    table = pd.crosstab(sub["variant"], sub["paid"])
    _, p, _, _ = chi2_contingency(table)
    return p


if __name__ == "__main__":
    result = conversion_by_variant(log)
    print(result)
    for seg in ["new", "light", "repeat"]:
        print(seg, round(chi_square_test(log, seg), 4))
