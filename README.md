# blogkit — 네이버 블로그 글감 추천·원고 작성 엔진

브랜드 프로필, 운영 목표, 톤 가이드를 읽고 매주 네이버 블로그 글감 후보를 추천합니다.
사람이 승인한 글감만 13단계로 처리해 원고, 인포그래픽, 네이버 붙여넣기용 HTML을 만들고, 발행 전에 승인·해시·카드 실측을 다시 확인합니다.

> **이 저장소는 포트폴리오용 공개본입니다.**
> 운영 중인 서비스 코드에서 엔진을 옮기고, 혼자서 실행되는 데모를 덧붙였습니다.
> 고객 데이터, 단계별 운영 프롬프트 원문, 내부 인프라 설정은 넣지 않았습니다. 데이터는 모두 가상의 값입니다.

**라이브 데모: https://blogkit.9204072.xyz** — 가상 브랜드의 한 주를 글감 정찰부터 발행 준비까지 돌린 결과입니다. 원고마다 완성 글, 인포그래픽 카드, 단계별 산출물과 SHA-256 도장을 열어 볼 수 있습니다.

![데모 실행 결과 첫 화면](docs/demo-home.png)

## 바로 실행

```bash
npm install
npm start          # http://127.0.0.1:3000 — 미리 만들어 둔 데모 실행 결과
npx playwright install chromium   # 처음 한 번: 테스트와 샘플 실행의 카드 렌더링·실측용
npm test           # 단위·통합 테스트 298개
npm run sample     # 파이프라인을 처음부터 다시 돌려 examples/sample-run/ 을 새로 만듦
```

API 키가 필요 없습니다. 바깥 호출 자리 세 곳에는 [`examples/demo-adapter.cjs`](examples/demo-adapter.cjs)가 들어 있습니다.

- **모델**: 단계마다 미리 써 둔 응답을 돌려줍니다. 실제 모델처럼 JSON 문자열로 돌려줘서 엔진의 파싱·검증 경로가 그대로 돕니다.
- **네이버 검색·데이터랩**: 키워드 12개의 문서 수, 상위글 날짜, 검색 추세를 오픈 API 응답 형식으로 돌려줍니다.
- **이미지 호스팅**: Cloudflare R2 대신 메모리에 저장합니다.

엔진 코드(`lib/`)는 그대로 실행됩니다. `npm run sample`은 키워드 정찰부터 발행 준비 검사까지 돌린 뒤, 최종 HTML을 한 글자 바꿔 발행 준비가 거부되는지도 확인합니다.
`npm start`는 그 결과를 보여 주는 정적 화면만 띄웁니다. 결과는 [`examples/sample-run/`](examples/sample-run/index.html)에 들어 있어서 파일로 바로 열어도 됩니다.

## 전체 흐름

```mermaid
flowchart LR
  A["브랜드 파일<br/>brand · goals · tone-guide"] --> B["scout<br/>키워드 발굴 → 네이버 정찰<br/>→ 규칙 채점 → 후보 제안"]
  B --> C{"사람 승인<br/>후보 버전 + digest"}
  C -->|승인| D["draft<br/>BE-11 → BE-73<br/>+ 3축 게이트"]
  C -.->|승인 없음| X["제작 거부<br/>모델 호출 0회"]
  D --> E{"고객 결정<br/>사용 · 보관 · 폐기"}
  E --> F["prepare<br/>승인·결정·해시·카드 실측·호스팅 재확인"]
```

1. **scout**: 모델이 키워드를 넓게 발굴하면, 엔진이 네이버 블로그 검색·데이터랩으로 정찰하고 규칙으로 채점합니다. 살아남은 후보만 모델이 승인용 테마로 묶고, 숫자 근거는 엔진이 정찰 데이터에서 다시 붙입니다.
2. **사람 승인**: 운영진이 후보를 고릅니다. 승인 기록에는 그 시점의 후보 버전과 digest를 함께 남깁니다. 엔진은 승인을 만들지 않습니다.
3. **draft**: 승인된 글감마다 수집 → 팩트 추출 → 초안 → 윤문 → 팩트체크 → 3축 게이트(브랜드 톤·사회적 리스크·업종 규제) → 인포그래픽 → 모바일 줄바꿈 → 해시태그 → 마무리 블록 → HTML → 이미지 감사 → 팩트 대조 → 최종 검수를 거칩니다.
4. **고객 결정**: 고객이 고른 글을 결정 당시의 버전·digest와 함께 기록합니다.
5. **prepare**: 위 기록이 지금 파일과 모두 맞을 때만 발행 준비 완료로 표시합니다. 게시는 사람이 합니다.

![글감 정찰 결과](docs/demo-scout.png)

## 글감 채점 규칙

모델은 키워드를 제안할 뿐이고, 탈락과 점수는 엔진이 규칙으로 정합니다. 같은 정찰 결과면 항상 같은 점수가 나옵니다.

| 구분 | 조건 | 처리 |
|---|---|---|
| 탈락: 중복 | 이미 발행했거나 발행 예정인 키워드와 정규화 후 겹침 | 후보에서 제외 |
| 탈락: 소스 부족 | 블로그 검색 결과 3건 미만 | 제외 (팩트를 모을 수 없음) |
| 탈락: 경쟁 과열 | 결과 10만 건 이상이면서 상위 5편 중 4편 이상이 최근 30일 글 | 제외 (신규 진입이 어려움) |
| 기준점 | | 50점 |
| 경쟁 여유 | 결과 수가 적을수록 | 최대 +20 |
| 빈틈 | 상위 5편 중 최근 30일 글이 4편 미만 | +10 |
| 검색 추세 | 데이터랩 추세의 뒤 절반 평균이 앞 절반보다 10% 이상 높음 / 낮음 | +15 / −10 |
| 독자 부합 | 목표 독자의 쓰는 말·예시 검색어와 맞음 / 안 맞음 | +15 / −10 |

정찰에 실패한 키워드는 0건으로 채우지 않고 `null`(미검증)로 남깁니다. 0으로 채우면 멀쩡한 후보가 "소스 부족"으로 잘못 탈락하고, 네이버 API가 장애일 때 그 주 글감이 통째로 사라지기 때문입니다.

구현: [`lib/topic-scoring.js`](lib/topic-scoring.js), [`lib/naver-recon.js`](lib/naver-recon.js), [`lib/theme-candidate-proposals.js`](lib/theme-candidate-proposals.js)

## 설계에서 신경 쓴 부분

**승인 전에는 모델을 부르지 않는다.**
`draft`는 시작하자마자 승인 기록을 확인합니다. 승인 기록의 후보 버전·digest가 지금 후보와 다르면, 즉 승인 뒤에 후보가 바뀌었으면 모델 호출 없이 거부합니다. 비싼 생성 작업이 승인 없이 돌거나, 승인하지 않은 내용으로 원고가 나오는 일을 막습니다.
→ [`lib/weekly-content-lifecycle.js`](lib/weekly-content-lifecycle.js), [`lib/weekly-proposal-drafts.js`](lib/weekly-proposal-drafts.js)

**산출물마다 SHA-256 도장을 찍고, 발행 전에 다시 잰다.**
13단계 산출물마다 바이트 수와 해시를 `.stamp.json`으로 남깁니다. 고객 결정에도 그때의 원고 digest를 기록해서, 결정 뒤 HTML이 공백 한 칸이라도 바뀌면 `prepare`가 거부합니다. 데모의 마지막 단계가 이것을 직접 보여 줍니다.
→ [`lib/step-stamp.js`](lib/step-stamp.js), [`lib/be-publish-prep.js`](lib/be-publish-prep.js)

**인포그래픽은 PNG만 믿지 않는다.**
이미지 생성기에게 PNG와 함께 카드 원본 HTML을 받습니다. 엔진이 그 HTML을 Chromium(393px, 4배율)으로 다시 그려 PNG와 픽셀 단위로 대조하고, 글자가 카드 밖으로 넘치거나 잘렸는지 DOM으로 잽니다. 모델이 "잘 그렸다"고 답해도 실측이 실패하면 실행을 멈춥니다.
→ [`lib/card-geometry.js`](lib/card-geometry.js), [`tests/unit/card-audit-demo.test.js`](tests/unit/card-audit-demo.test.js)

**발행 적격 조건을 코드에 명시한다.**
`eligible: true`는 3축 게이트 통과, 팩트체크 오류 0건, 최종 검수 통과가 모두 참일 때만 붙습니다. 모델 응답이 약속한 형식(`{errors: 정수}`, `{passed: 불리언}`)이 아니면 성공으로 추정하지 않고 실행을 멈춥니다. 실패한 원고도 `eligible: false`와 이유를 남겨 수정 작업에 씁니다.
→ [`lib/blog-draft-generator.js`](lib/blog-draft-generator.js), [`lib/guardrail-axes.js`](lib/guardrail-axes.js)

**바깥 의존은 어댑터로 분리한다.**
모델, 네이버 API, 이미지 호스팅을 모두 주입받습니다. 그래서 테스트가 네트워크와 API 키 없이 돌고, 이 공개본의 데모도 같은 엔진 코드로 돕니다. R2 업로드는 SDK 없이 S3 SigV4 서명을 직접 구현했고, AWS 공식 문서의 예시 값으로 서명을 검증합니다.
→ [`bin/blogkit.js`](bin/blogkit.js), [`lib/r2-image-host.js`](lib/r2-image-host.js)

![원고 제작 결과와 단계별 도장](docs/demo-drafts.png)

## 폴더 구조

| 경로 | 설명 | 출처 |
|---|---|---|
| `lib/` | 엔진: 정찰·채점, 후보 제안, 제작 오케스트레이션, 3축 게이트, 해시 도장, 카드 실측, R2 호스팅, 발행 준비 | 운영 코드 그대로 (주석의 작업 카드 번호·내부 서비스 이름, 브리프 프롬프트 속 고객 브랜드명만 지움) |
| `bin/blogkit.js` | CLI: `scout`, `draft`, `prepare`, `assets`, `images-host`, `images-unpublish` | 운영 코드 그대로 (주석만 정리) |
| `skills/BE-*/SKILL.md` | 단계별 프롬프트 13개 | 공개본용으로 새로 작성 (운영 프롬프트 아님, 엔진이 기대하는 입력·출력 계약만 따름) |
| `skills/guardrail-*/SKILL.md` | 3축 게이트 판정 틀 | 운영 코드 그대로 (자리표시자와 JSON 출력 형식만 있는 짧은 틀) |
| `skills/BE-73/*.js`, `skills/BE-51/*.js` | 최종 검수 보조 스크립트 (AI 상투어, 캡션 중복, 페르소나 이탈, 카드 문구, 모바일 줄 폭) | 운영 코드 그대로 |
| `rules/` | 사회적 리스크 사례 8건, 업종 규제 룰 (병원·부동산) | 운영 데이터 그대로 (공개 법령·정책 요약) |
| `examples/demo-adapter.cjs` | 가짜 모델·네이버 API·이미지 호스팅 | 공개본용으로 새로 작성 |
| `examples/brands/sample-bakery/` | 가상 브랜드 "샘플 베이커리" | 가짜 데이터 |
| `examples/sample-run/` | `npm run sample`이 만든 결과 화면 | 생성물 |
| `scripts/sample.js`, `scripts/build-site.js`, `server.js` | 전체 흐름 실행, 결과 화면 생성, 데모 서버 | 공개본용으로 새로 작성 |
| `tests/unit/` | 단위·통합 테스트 | 운영 테스트 그대로 (운영 프롬프트 문구를 검사하던 테스트만 뺌). `card-audit-demo`·`server`·`skill-contracts`는 공개본용으로 새로 작성 |
| `tests/fixtures/sample-bakery/` | 테스트용 가상 브랜드 | 가짜 데이터 (운영 테스트의 고객 브랜드 픽스처를 바꿔 넣음) |
| `docs/engine-reference.md` | 파일 계약, CLI 옵션, 이미지 호스팅 절차 | 운영 README에서 내부 운영 내용만 뺌 |

엔진 코드 안의 짧은 지시문(키워드 발굴·후보 제안·브리프 프롬프트)은 정찰 데이터를 싣는 코드와 얽혀 있어 그대로 두었습니다. 운영에서 엔진을 감싸는 승인 웹 화면, 작업 장부, 배포 설정은 이 저장소에 없습니다.

## 실제 모델로 돌리기

`--adapter`에 아래 함수를 내보내는 CommonJS 모듈을 넘깁니다. 자세한 계약은 [`docs/engine-reference.md`](docs/engine-reference.md)에 있습니다.

| 함수 | 역할 |
|---|---|
| `invoke(prompt)` | 글감 단계: 키워드 발굴, 후보 제안, 브리프 |
| `invoke({ step, prompt, context })` | 원고 단계 BE-11 ~ BE-73. BE-32는 `{ errors, report }`, BE-73은 `{ passed, report }` |
| `invoke(prompt, { axis })` | 3축 게이트. 브랜드 톤은 `{ score }`, 나머지는 `{ verdict }` |
| `generateImage({ step, prompt, context })` | `{ buffer: PNG, html: 카드 원본 }` |
| `imageHost` | 생략하면 환경 변수 `R2_*`로 Cloudflare R2에 올림 |

```bash
node bin/blogkit.js scout   --root ./brands --slug my-brand --week 2026-W50 --adapter ./my-adapter.cjs
# themes.json 의 approval 을 사람이 확정한 뒤
node bin/blogkit.js draft   --root ./brands --slug my-brand --week 2026-W50 --adapter ./my-adapter.cjs
node bin/blogkit.js prepare --root ./brands --slug my-brand --week 2026-W50
```

네이버 정찰은 `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET`이 있으면 실제 오픈 API를 부르고, 없으면 후보를 "미검증"으로 남긴 채 계속 진행합니다.

## 기술 스택

- **엔진**: Node.js 20.19 이상 (20.19·24에서 테스트 통과), 파일 기반 (DB·서버 없음), Node test runner
- **외부 연동**: 네이버 오픈 API (블로그 검색·데이터랩), Cloudflare R2 (S3 SigV4 직접 서명)
- **렌더링·검증**: Playwright Chromium (카드 재렌더·실측), sharp (PNG 디코딩·픽셀 대조)
- **모델**: 어댑터로 주입. 게이트의 기본 실행기는 Claude Code CLI(`claude --print`)
- **운영 서비스는** 이 엔진을 브랜드 콘텐츠 저장소와 승인 웹 화면에 붙여, 주차별로 후보 공개 → 승인 → 제작 → 고객 결정 순서로 돌립니다.
