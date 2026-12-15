"""
tools/preprocess.py(참고 구현)로 비교용 정답(golden)을 만든다.
  python -I tests/golden/gen.py
결과: tests/golden/text_cases.json, tests/golden/applicant_py.json
TypeScript 구현(lib/preprocess.ts)은 tests/preprocess.test.ts에서 이 결과와 같아야 한다.
"""
import json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import preprocess as P  # noqa: E402

FIX = os.path.join(ROOT, "tests", "fixtures")

# 1) 문장 나누기·노이즈 판정: 회사 2곳 fixture 문장을 (쪽, 항목)별 문단으로 다시 이어 붙인 것 + 경계 사례
inputs = []
for name in ("sk_hynix.json", "fsi.json"):
    d = json.load(open(os.path.join(FIX, "companies", name), encoding="utf-8"))
    cur, key = [], None
    for s in d["sentences"]:
        k = (s["page"], s["section"])
        if key is not None and k != key:
            inputs.append(". ".join(cur) + ".")
            cur = []
        key = k
        cur.append(s["text"])
    if cur:
        inputs.append(". ".join(cur) + ".")

inputs += [
    "당사는 신제품을 출시했습니다. 매출이 늘었다. 고객이 만족함. 계획을 세움. 승인됨. 핵심 과제임. 끝",
    "주요 전략 • 고객 관계 강화 ㆍ 해외 진출 ▪ 비용 절감 ■ 품질 개선 ◦ 인재 육성",
    "추진 과제 ① 디지털 전환을 가속합니다 ② 글로벌 판매망을 넓힙니다 ⑩ 열 번째 과제입니다",
    "※ 상기 수치는 연결 기준입니다",
    "(*) 주석으로 시작하는 문장은 버립니다",
    "(주1) 각주 내용은 제거 대상입니다",
    "(주) 회사명 표기로 시작하는 문장도 주석 규칙에 걸립니다",
    "(단위 : 백만원) 매출액 영업이익 순이익",
    "Revenue grew strongly in the second half of the year overall",
    "2025년 1분기 12,345 2분기 23,456 3분기 34,567 매출",
    "① ② ③ ④ ⑤ 원문자와 ²³ 위첨자가 많은 문장입니다 ⑴⑵⑶⑷",
    "짧은 조각",
    "   앞뒤 공백과\t탭,　전각 공백이 섞인 문장입니다.   ",
    "- 글머리 하이픈으로 시작하는 문장은 하이픈을 벗깁니다 -",
    "·가운뎃점으로 감싼 문장도 벗겨지는지 확인합니다·",
    "마침표 뒤 공백이 없으면.나누지 않습니다. 다음 문장입니다.",
    "1. 사업의 개요",
    "가. 업계의 현황",
    "(1) 산업의 특성",
    "(가) 세부 항목",
    "Part. 3 성장 전략",
    "",
    " - ",
]

cases = []
for t in inputs:
    parts = P.split_sentences(t)
    cases.append({
        "input": t,
        "split": parts,
        "noisy": [P.noisy(s) for s in parts],
        "head": bool(P.HEAD.match(t)) and len(t) < 45,
    })
json.dump(cases, open(os.path.join(HERE, "text_cases.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)

# 2) 지원자 전처리 (레포 2개 + 자기소개서)
app = P.applicant(os.path.join(FIX, "applicant", "repos"), os.path.join(FIX, "applicant", "자기소개서.txt"), "가상지원자")
json.dump(app, open(os.path.join(HERE, "applicant_py.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)

print("cases", len(cases), "| code", len(app["code_blocks"]), "readme", len(app["readme"]), "essay", len(app["essay"]))
