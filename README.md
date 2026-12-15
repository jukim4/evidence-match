# 근거 매칭 — 근거 기반 기업 매칭 도우미

희망 직무를 글로 적고 GitHub 레포와 자기소개서를 등록하면, 대기업·공기업의 DART 공시 문장과 비교해 맞는 회사를 추천하고
회사마다 맞는 점과 부족한 점을 양쪽 원문 근거로 보여 주는 웹앱. (AI활용실습 기말 프로젝트, 명세: `../docs/개발시작키트/SPEC.md`)

- AI(Gemini)는 번호를 고르고 태그를 붙이기만 한다. 맞는 점·부족한 점·일치도는 코드(`lib/judge.ts`)가 태그를 비교해 정한다.
- AI가 돌려준 번호·태그·인용 단어는 코드가 전부 검증하고, 틀리면 버리거나 "제외된 매칭"으로 보낸다.
- 프로필·자기소개서·분석 결과는 브라우저 localStorage에만 저장한다.

## 후보 풀 기준

- 그해 3/1~5/31에 사업보고서를 낸 유가증권시장 상장사 전체 + 공기업·공공기관 이름 목록(`lib/public-orgs.ts`)에 있는 기타법인. 직무와 관계없이 담고, 직무에 맞는 회사는 추천할 때 태그 표현 등장 횟수로 고른다.
- 기업 구분: 공기업 이름 목록 → 공기업·공공기관, 그 밖은 사업보고서 "중소기업 등 해당 여부"(중소기업 해당 → 중소기업, 중견기업 해당 → 중견기업, 모두 미해당 → 대기업, 못 찾으면 확인 안 됨).
- 규모: DART 단일회사 주요계정(매출액·영업이익·자산총계, 연결 우선)과 직원 현황.
- 풀 밖 회사(코스닥 등)는 회사 검색에서 DART로 바로 가져와 같은 방식으로 구분·분석한다.

## 실행

```bash
npm install
cp .env.local.example .env.local   # 키 입력
npm run build-pool                 # 후보 풀 생성 → data/  (DART 키 필요, 배포 전 1회, 약 20분, 끊기면 다시 실행해 이어서)
npm run dev                        # http://localhost:3000
```

| 명령 | 하는 일 |
| --- | --- |
| `npm test` | 단위 테스트 (전처리 Python 비교, 판정 규칙, Gemini 호출부, DART 추출) |
| `npm run check:fixture` | 정상 2·프롬프트 회귀: fixture로 실제 Gemini 호출, 프롬프트 1 v4·v5(RAG) 비교, 결과는 `tests/results/` (Gemini 키 필요) |
| `npm run build-pool` | DART 공시검색 → 원문 전처리·기업 구분·규모 → `data/pool.json`, `data/pool-text.json.gz`, `data/companies/`, `data/pool-report.md`. `-- --limit 20`(시험용), `-- --fresh`(처음부터), `-- --year 2026` |
| `npm run build-embeddings` | RAG 색인: 후보 풀 보고서 문장을 덩어리로 묶어 Gemini 임베딩(768차원) → `data/embeddings/<id>.bin`(int8). 한도에 걸리면 멈추고, 다시 실행하면 이어서. `-- --only dart-…`, `-- --limit 20` |
| `npm run golden` | `tools/preprocess.py`로 비교용 정답(`tests/golden/`) 다시 만들기 |

## 구조

| 경로 | 내용 |
| --- | --- |
| `lib/preprocess.ts` | 전처리 (SPEC 5절, `tools/preprocess.py`와 같은 결과) |
| `lib/judge.ts`, `lib/score.ts` | 판정 규칙 (SPEC 8절, 12/11부터 태그 단위 직무 수요 근거), 1차 거르기 점수 (단어 단위 × 희귀도, SPEC 7절에서 바꿈) |
| `lib/gemini.ts`, `lib/prompts.ts`, `lib/schemas.ts` | Gemini 호출, 프롬프트 0~4 (원문은 `prompts/*.txt`, 4는 회사 사업 정리), zod 스키마 |
| `lib/industry.ts`, `lib/region.ts`, `lib/overview.ts` | 희망 업종 묶음, 주소 → 지역, 사업 정리 번호 검증 |
| `lib/dart.ts`, `lib/github.ts`, `lib/pool.ts` | OpenDART, GitHub REST API, 후보 풀 읽기 (서버 전용) |
| `lib/flow.ts`, `lib/store.ts` | 화면 동작 순서, localStorage 저장 |
| `app/api/**` | 서버 라우트 (키는 여기서만 읽는다) |
| `components/*` | 화면 (`demo/index.html` 기준) |
| `tests/` | 단위 테스트, fixture(테스트 전용, 화면에서 쓰지 않음), golden |

배포(Vercel)는 저장소에 `data/`를 포함해 올리고, 환경변수 `GEMINI_API_KEY`, `DART_API_KEY`, `GITHUB_TOKEN`(선택), `DAILY_LLM_CAP`(선택), `GEMINI_MODEL`(선택)을 설정한다.
