"""
범용 전처리 (직무와 무관). 회사 자료와 지원자 자료를 '번호 붙은 문장·코드 블록'으로 만든다.
  회사 PDF:   python preprocess.py company <pdf> <회사명> [시작쪽-끝쪽] [--dart]
  지원자:     python preprocess.py applicant <레포폴더> <자기소개서.txt> <출력이름>
규칙
  - 머리말·꼬리말: 여러 쪽에 반복되는 줄을 자동으로 찾아 제거
  - 숫자 비율이 높은 문장, 주석(※ (*) (주1)), 15자 미만 조각 제거
  - DART 문서는 '위험관리 및 파생거래' 항목만 구조적으로 제외 (모든 직무에 무관한 재무 헤지 내용)
  - 문장마다 S-번호, 원래 쪽·항목을 저장. 8,000자 단위로 묶음(chunk)을 나눔
  - 지원자 코드는 언어와 무관하게 빈 줄 기준 블록(5~40줄)으로 나누고 C-레포:경로:시작-끝 번호를 붙임
"""
import json, os, re, subprocess, sys
from collections import Counter

CHUNK = 8000
HEAD = re.compile(r"^\s*(\d{1,2}\.\s|[가-하]\.\s|\(\d{1,2}\)\s?|\([가-하]\)\s?|[①-⑩]|Part\.?\s*\d)\s*\S")
SKIP_DIRS = {"node_modules", "dist", "build", ".git", "venv", ".venv", "__pycache__", "target", ".next"}
SKIP_EXT = {".png", ".jpg", ".jpeg", ".gif", ".svg", ".ico", ".lock", ".min.js", ".pdf", ".zip", ".csv"}


def pages_of(pdf, a, b):
    out = []
    for p in range(a, b + 1):
        t = subprocess.run(["pdftotext", "-f", str(p), "-l", str(p), pdf, "-"], capture_output=True, text=True).stdout
        out.append((p, t.split("\n")))
    return out


def repeated_lines(pages):
    c = Counter()
    for _, lines in pages:
        for l in set(x.strip() for x in lines if x.strip()):
            c[l] += 1
    n = len(pages)
    return {l for l, k in c.items() if n >= 4 and k >= max(3, n * 0.3)}


def split_sentences(text):
    text = re.sub(r"\s+", " ", text).strip()
    parts = re.split(r"(?<=[다요음함됨임])\.\s+|\s*[•ㆍ▪■◦]\s*|\s(?=[①-⑩]\s)", text)
    return [p.strip(" -·") for p in parts if p and p.strip()]


def noisy(s):
    if len(s) < 15:
        return "짧음"
    if re.match(r"^\s*(※|\(\*+\)|\(주\d*\))", s):
        return "주석"
    if "(단위" in s or "단위 :" in s:
        return "표 조각"
    hangul = sum("가" <= ch <= "힣" for ch in s)
    if hangul / max(1, len(s)) < 0.3:
        return "표 조각"
    digits = sum(ch.isdigit() for ch in s)
    if digits / max(1, len(s)) > 0.25:
        return "숫자 위주"
    return None


def company(pdf, name, rng=None, dart=False):
    total = int(re.search(r"Pages:\s+(\d+)", subprocess.run(["pdfinfo", pdf], capture_output=True, text=True).stdout).group(1))
    a, b = (map(int, rng.split("-")) if rng else (1, total))
    pages = pages_of(pdf, a, b)
    rep = repeated_lines(pages)
    sents, dropped, head, skip = [], Counter(), "", False
    for p, lines in pages:
        buf = []
        def flush():
            if buf:
                for s in split_sentences(" ".join(buf)):
                    why = noisy(s)
                    if why or skip:
                        dropped["DART 위험관리 항목" if skip and not why else why] += 1
                    else:
                        sents.append({"id": f"S-{len(sents)+1}", "page": p, "section": head, "text": s})
                buf.clear()
        for raw in lines:
            l = raw.strip()
            if not l or l in rep or re.fullmatch(r"\d{1,3}|Page \d+", l):
                if not l:
                    flush()
                else:
                    dropped["머리말·꼬리말"] += 1
                continue
            if HEAD.match(l) and len(l) < 45:
                flush()
                head = l
                if dart:
                    if re.match(r"^\d+\.\s*위험관리", l):
                        skip = True
                    elif re.match(r"^\d+\.\s*\S", l) and "위험관리" not in l and "시장위험" not in l:
                        if re.match(r"^[6-9]\.", l):
                            skip = False
                continue
            buf.append(l)
        flush()
    chunks, cur, size = [], [], 0
    for s in sents:
        if cur and size + len(s["text"]) > CHUNK:
            chunks.append(cur); cur, size = [], 0
        cur.append(s["id"]); size += len(s["text"])
    if cur:
        chunks.append(cur)
    return {"name": name, "source": os.path.basename(pdf), "pages": f"{a}-{b}", "sentences": sents,
            "chunks": chunks, "dropped": dict(dropped), "chars": sum(len(s["text"]) for s in sents)}


def code_blocks(repo_dir):
    repo = os.path.basename(repo_dir.rstrip("/"))
    blocks, readme = [], []
    for root, dirs, files in os.walk(repo_dir):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for f in sorted(files):
            path = os.path.join(root, f)
            rel = os.path.relpath(path, repo_dir)
            if any(f.lower().endswith(e) for e in SKIP_EXT):
                continue
            lines = open(path, encoding="utf-8", errors="replace").read().split("\n")
            if len(lines) > 3000:
                continue
            if f.lower().endswith((".md", ".txt", ".rst")):
                for i, l in enumerate(lines, 1):
                    t = l.strip().lstrip("#- ").strip()
                    if len(t) >= 15 and not t.startswith("|"):
                        readme.append({"id": f"R-{repo}:{rel}:{i}", "text": t})
                continue
            # 빈 줄 기준 문단 -> 5~40줄 블록으로 합치기
            paras, start = [], None
            for i, l in enumerate(lines + [""], 1):
                if l.strip() and start is None:
                    start = i
                if not l.strip() and start is not None:
                    paras.append((start, i - 1)); start = None
            merged = []
            for s, e in paras:
                body = [x for x in lines[s-1:e] if not re.match(r"^\s*(import |from \S+ import|#include|using |package )", x)]
                if not any(x.strip() for x in body):
                    continue
                if merged and (merged[-1][1] - merged[-1][0] + 1 < 5) and e - merged[-1][0] + 1 <= 40:
                    merged[-1] = (merged[-1][0], e)
                else:
                    merged.append((s, e))
            for s, e in merged:
                blocks.append({"id": f"C-{repo}:{rel}:{s}-{e}", "code": "\n".join(f"{n:>3}| {lines[n-1]}" for n in range(s, e + 1))})
    return blocks, readme


def applicant(repos_dir, essay_path, name):
    blocks, readme = [], []
    for r in sorted(os.listdir(repos_dir)):
        b, rd = code_blocks(os.path.join(repos_dir, r))
        blocks += b; readme += rd
    essay = []
    paras = [p for p in open(essay_path, encoding="utf-8").read().split("\n") if p.strip()]
    for pi, p in enumerate(paras, 1):
        for si, s in enumerate(split_sentences(p), 1):
            essay.append({"id": f"E-{pi}-{si}", "text": s if s.endswith(".") else s + "."})
    return {"name": name, "code_blocks": blocks, "readme": readme, "essay": essay}


def write_company(d, out):
    with open(out + ".json", "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    with open(out + ".txt", "w", encoding="utf-8") as f:
        f.write(f"# {d['name']} 전처리 결과 (직무 무관)\n원본: {d['source']} {d['pages']}쪽\n")
        f.write(f"문장 {len(d['sentences'])}개, {d['chars']:,}자, 묶음 {len(d['chunks'])}개\n")
        f.write("제거: " + ", ".join(f"{k} {v}" for k, v in d["dropped"].items()) + "\n")
        byid = {s["id"]: s for s in d["sentences"]}
        for ci, ch in enumerate(d["chunks"], 1):
            f.write(f"\n===== 묶음 {ci} ({len(ch)}문장) =====\n")
            for sid in ch:
                s = byid[sid]
                f.write(f"{sid} [{s['page']}쪽 · {s['section'][:25]}] {s['text']}\n")


def write_applicant(d, out):
    with open(out + ".json", "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    with open(out + ".txt", "w", encoding="utf-8") as f:
        f.write(f"# {d['name']} 전처리 결과 (직무 무관)\n코드 블록 {len(d['code_blocks'])}개, README 문장 {len(d['readme'])}개, 자기소개서 문장 {len(d['essay'])}개\n")
        f.write("\n## 코드 블록\n")
        for b in d["code_blocks"]:
            f.write(f"\n{b['id']}\n{b['code']}\n")
        f.write("\n## README 문장\n" + "".join(f"{r['id']} {r['text']}\n" for r in d["readme"]))
        f.write("\n## 자기소개서 문장\n" + "".join(f"{e['id']} {e['text']}\n" for e in d["essay"]))


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "company":
        pdf, name = sys.argv[2], sys.argv[3]
        rng = next((x for x in sys.argv[4:] if re.fullmatch(r"\d+-\d+", x)), None)
        d = company(pdf, name, rng, "--dart" in sys.argv)
        write_company(d, os.path.join(os.environ.get("OUT", "."), f"전처리_{name}"))
        print(name, len(d["sentences"]), "문장", d["chars"], "자", len(d["chunks"]), "묶음", d["dropped"])
    else:
        d = applicant(sys.argv[2], sys.argv[3], sys.argv[4])
        write_applicant(d, os.path.join(os.environ.get("OUT", "."), f"전처리_{sys.argv[4]}"))
        print(sys.argv[4], len(d["code_blocks"]), "블록", len(d["readme"]), "README", len(d["essay"]), "자소서")
