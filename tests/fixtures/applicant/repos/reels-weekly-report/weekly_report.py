import pandas as pd

FORMATS = {"process": "과정 영상", "product": "완성품 사진", "notice": "이벤트 공지"}


def load_insights(path: str) -> pd.DataFrame:
    df = pd.read_csv(path, parse_dates=["posted_at"])
    df["save_rate"] = df["saves"] / df["reach"]
    return df


def format_summary(df: pd.DataFrame) -> pd.DataFrame:
    """콘텐츠 형식별 게시물 수, 평균 도달, 평균 저장률을 비교한다."""
    s = df.groupby("format").agg(posts=("post_id", "count"), reach=("reach", "mean"), save_rate=("save_rate", "mean"))
    s.index = s.index.map(FORMATS)
    return s.sort_values("save_rate", ascending=False)


def write_markdown(summary: pd.DataFrame, week: str) -> str:
    lines = [f"# {week} 주간 리포트", "", "| 형식 | 게시물 | 평균 도달 | 평균 저장률 |", "| --- | --- | --- | --- |"]
    for name, row in summary.iterrows():
        lines.append(f"| {name} | {row.posts} | {row.reach:.0f} | {row.save_rate:.1%} |")
    return "\n".join(lines)
