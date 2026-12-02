# 엔진 레퍼런스

> 운영 저장소의 README에서 내부 운영 내용을 뺀 상세 계약 문서입니다. 처음 보신다면 루트 [README](../README.md)부터 보세요.

브랜드 파일에서 글감, 원고, 검수 결과, HTML·PNG와 `article.json`을 만드는
블로그 글쓰기 엔진입니다. 서버나 DB를 열지 않습니다.

## 실행

Node.js 20.19 이상에서 `npm install` 후 `npm test`로 독립 픽스처를 검증합니다.
`--root`는 브랜드 슬러그 폴더들의 **직접 부모**입니다. 예를 들어
`/content/brands/demo/brand.json`의 root는 `/content/brands`입니다.

```sh
node bin/blogkit.js scout --root /content/brands --slug demo --week 2026-W37 --adapter /path/adapter.cjs
node bin/blogkit.js draft --root /content/brands --slug demo --week 2026-W37 --adapter /path/adapter.cjs
node bin/blogkit.js prepare --root /content/brands --slug demo --week 2026-W37
node bin/blogkit.js assets --root /content/brands --slug demo
```

`scout`가 후보와 테마를 기록한 뒤 승인 주체가 `themes.json.approval`을 확정해야
`draft`를 실행할 수 있습니다. 엔진은 승인을 만들지 않습니다. `draft`는 승인된
테마를 처리하고, `prepare`는 `selection.slots`에 선택된 편만 검사해 발행 준비
목록을 JSON으로 반환합니다. 네이버에 게시하는 기능은 포함하지 않습니다.

`brand.json`, `goals.json`, `tone-guide.md`, 로고는 입력입니다. 필수 입력이 없거나
글감이 미승인이면 모델 호출과 원고 생성을 시작하지 않습니다. 실행마다 파생하는
설정·어휘 파일은 입력의 정본을 대체하지 않습니다.

## 모델·외부 효과 어댑터

CLI의 `--adapter`는 신뢰하는 로컬 CommonJS 모듈 경로입니다. 모델과 인증 설정은
호출자가 관리합니다. 엔진 안에서 특정 모델을 선택하거나 하위 CLI를 자동 실행하지
않습니다. 실제 서비스를 이용하는 어댑터는 그 서비스의 비용·접근 권한을 따릅니다.

- `invoke({ step, prompt, context })`: BE 단계 실행. `prompt`는 이식된 스킬 전문,
  `context`에는 브랜드·목표·톤가이드·테마·이전 단계 본문과 산출 경로가 있습니다.
  일반 단계는 문자열 또는 `{content}`를 반환합니다.
- BE-32는 `{errors: 정수, report: 문자열}`, BE-73은 `{passed: 불리언, report: 문자열}`을
  반환해야 합니다. 필드 누락을 성공으로 추정하지 않습니다.
- `guardrailInvoke(prompt, {axis, ...})`: 별도 3축 평가 함수입니다. 없으면 `invoke`를
  같은 인자 형태로 호출하므로, 공용 어댑터가 두 호출 형태를 처리해야 합니다.
- `generateImage({step, prompt, context})`: `{buffer: PNG Buffer, html: string}`을 반환합니다.
  HTML은 PNG와 같은 카드의 완전한 소스로 `.capture/.card/.bar`를 포함해야 합니다.
  BE-71이 Chromium 393px/4x에서 실측하며 PNG-only 응답은 거부합니다.
  잘못된 이미지나 빈 단계 응답이면 실행을 중단합니다.
- 스카우트는 `invoke(prompt)`로 키워드 발굴·후보 제안·브리프를 부르고, 네이버 정찰은 `fetch`(선택)로 주입받습니다.
  구현 예는 `examples/demo-adapter.cjs`입니다.

원고 흐름은 BE-11 → 21 → 31 → 33 → 32 → 3축 게이트 → 41 → 51 → 52 → 65 →
61 → 71 → 72 → 73입니다. BE-61 HTML에는 생성된 PNG의 워크스페이스 상대경로가
포함되어야 합니다. 공개본의 `skills/BE-*/SKILL.md`는 단계별 입력·출력 계약만 적은 예시 프롬프트입니다.

## 산출과 검증

산출은 `<root>/<slug>/weekly/<week>/<theme-slug>/`에 기록합니다. 한글 키워드도
결정적인 ASCII 슬러그를 사용하며, 재실행은 버전 스템의 revision을 올려 기존
산출을 보존합니다. `article.json`은 마지막으로 완성된 실행을 가리킵니다.

BE-71은 카드 HTML/PNG별 실측 JSON과 Markdown을 남기며 측정 실패는 BLOCK입니다.
카드 HTML과 감사 JSON도 stamp·content digest에 포함합니다. `prepare`는 이 증거가
누락되거나 HTML/PNG 해시가 달라지면 거부합니다. 기존 PNG-only 버전은 보존하지만
새 감사 증거를 갖춘 수정 버전이 있어야 발행 준비를 통과합니다.

각 단계 파일에 SHA-256·크기·단계명을 기록한 `.stamp.json`을 붙입니다.
`prepare`는 선택된 편의 승인 테마 일치 여부, 게이트 통과, 팩트 오류 0건,
발행 가능 여부 및 파일 도장을 검사합니다. 파일이 바뀌거나 누락되면 준비를 거부합니다.
검수 실패한 완성 원고도 `eligible:false`로 남겨 후속 수정에 사용할 수 있습니다.

테스트의 모델·검색·이미지 응답은 독립 픽스처입니다. 테스트 통과가 실제 모델의
문장 품질이나 네이버 게시 성공을 뜻하지는 않습니다.

## 최종본 이미지 게시

```bash
node bin/blogkit.js images-host --root /content/brands --slug demo --week 2026-W45 --article example
node bin/blogkit.js images-host --root /content/brands --slug demo --week 2026-W45 --article example --apply
node bin/blogkit.js images-host --root /content/brands --slug demo --week 2026-W45 --article example --check
```

기본은 HEAD로 올릴/건너뛸 객체 수와 바뀔 src 수를 확인하는 dry-run입니다.
`--apply`는 현재 `files.images`만 올려 공개 GET의 상태·PNG 타입·SHA-256을 검증하고,
원본 옆에 `_r2.html`·`_r2.json`과 `images-host` 도장을 만듭니다.
`--check`는 현재 버전의 로컬 파일·장부·도장·공개 바이트를 쓰기 없이 검사합니다.
원본 HTML과 PNG, 버전, digest, 이력, 고객 결정은 유지합니다.
게이트 통과·eligible 글만 가능하며 마지막 결정이 discarded면 생략하고 발행된 글은 거부합니다.
HTML의 img src는 `files.images`에 대응해야 합니다. HTML 위치 기준 상대경로를 먼저 보고, 대응이 없을 때만 편 워크스페이스 기준으로 봅니다(아래 `src` 해석).

설정은 환경 변수 또는 권한 600의 리포 밖 `~/.config/blogkit/r2.env`에서 읽습니다.
필수 키는 `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
`R2_BUCKET`, `R2_PUBLIC_BASE_URL`입니다. 환경 변수가 파일보다 우선합니다.
공개 주소는 HTTPS여야 하며 설정이 불완전하면 멈춥니다.
인증 값은 명령 인자·오류·장부에 기록하지 않습니다.

### 기존 주차 일괄 게시

```bash
node bin/blogkit.js images-host --root /content/brands --slug demo --week 2026-W45 --all
node bin/blogkit.js images-host --root /content/brands --slug demo --week 2026-W45 --all --apply
```

`--all`은 주차 폴더의 모든 글(`article.json`이 있는 슬러그 폴더)에 위 단일 글 게시를 차례로 적용합니다.
`--article`과 함께 쓸 수 없습니다. 표준 출력은 JSON(`articles[]`·`totals`), 표준 오류는 사람이 읽는 표입니다.
표 열: 글 · 상태 · 그림 수 · 바뀔 src 수 · 올릴 그림 · 이미 있는 그림 · 같음 증명 · 비고.
상태는 `would-host`(dry-run) · `hosted`(이번에 게시) · `current`(이미 맞음) · `skipped`
(`published`·`not-eligible`·`discarded`) · `failed`입니다. 실패가 하나라도 있으면 종료 코드 1입니다.

- 한 글의 같음 증명·업로드·공개 확인이 실패하면 그 글은 아무것도 쓰지 않고 `failed`로 남고, 다른 글은 계속합니다.
- 다시 실행하면 `current` 글은 공개 GET만 재확인하고 쓰지 않습니다. 남은 글만 게시합니다.
- R2 설정은 주차 시작 전에 한 번 읽습니다. 설정이 없으면 어떤 글도 처리하지 않고 멈춥니다.
- `article.json.stamp.json`: 도장이 읽은 바이트를 증명하면 저장 뒤 **같은 단계명**으로 다시 찍습니다(`resealed`).
  도장이 없으면 만들지 않고(`none`), 이미 어긋난 도장은 고치지 않고 그대로 둡니다(`stale-kept`).
  `--article --apply`도 같은 규칙입니다.
- 게시용 HTML 이름은 원본 이름 + `_r2.html`입니다(`x_v01.6_61_blog.html` → `x_v01.6_61_blog_r2.html`,
  `x_61_customer.html` → `x_61_customer_r2.html`). 같은 `article.json` 버전 항목의 `files.html`·`files.images`에서만
  만들어지므로, HTML과 그림 폴더의 버전 이름이 달라도(예: HTML v01.6·그림 v01.3 폴더) 버전 항목 단위 대응은 그대로입니다.

### 공용 함수 계약

`require('./lib/r2-image-host').hostArticleImages({workspace, article, imageHost, mode})`:

- `workspace`: 절대 경로 `<root>/<brand>/weekly/<week>/<article-slug>`.
- `article`: 현재 최종본 객체. 아직 article.json에 저장되지 않은 최종본도 허용합니다.
- `mode`: `apply`(함수 기본), `dry-run`(HEAD만), `check`(로컬 증명·공개 GET).
- `imageHost`: 생략 시 R2 설정을 읽는 실제 어댑터입니다. 테스트 주입 시
  `{provider:'cloudflare-r2', bucket, publicBase, head, host, verify}`를 제공합니다.
  `head({key}) → null | {bytes}`,
  `host({key,body:Buffer}) → {verified_at, uploaded_at? , skipped_existing:boolean}`,
  `verify({key,sha256}) → {verified_at}`이며 시각은 ISO 문자열입니다.
- 반환: `{article, manifest?, changed, mode, counts?, skipped?}`.
  `skipped:'discarded'`이면 게시 효과가 없습니다.
  `counts`에는 이미지 수, 변경 src 수, 고유 업로드 후보 수가 담기며
  dry-run에서는 HEAD 결과의 `upload`·`skipped_existing`도 담깁니다.
- 함수는 입력 객체를 변경하지 않습니다. 게시용 HTML·장부만 쓰고 새 article을 반환합니다.
  **article.json 저장 책임은 호출자**에게 있습니다. CLI는 변경된 경우에만 저장합니다.
  `changed:false`이면 article.json을 포함해 아무 파일도 다시 쓰지 않습니다.
- 공개 검증이나 HTML 원복 증명이 실패하면 throw합니다. 모든 공개 검증이 끝나야
  로컬 게시 파일을 씁니다. 업로드된 일부 객체는 실패 후 남을 수 있고 재시도 때 HEAD로 생략합니다.
- 네트워크 대기 중 article.json·themes.json·원본 HTML·PNG가 바뀌면 로컬 게시를 중단합니다.
  CLI도 저장 직전에 article.json을 다시 대조해 새 버전·결정을 덮어쓰지 않습니다.
- 역치환은 src 발생 위치마다 수행하므로 같은 그림이 여러 경로에 있어도 원본 바이트와 일치합니다.
  현재 버전의 장부·파일·도장이 일치하면 공개 GET만 재확인하고 쓰지 않습니다.
- `src` 해석: HTML 위치 기준이 우선입니다. 그 해석이 어떤 `files.images`에도 대응하지 않고
  `..`가 없을 때만 편 워크스페이스 기준(`05.optimize/…`, `runWeeklyDrafts` BE-61 검사 형식)으로 다시 대응시킵니다.
  어느 쪽이든 선언된 그림에만 대응하므로 게시 범위는 넓어지지 않습니다.
  같음 증명을 하는 다른 소비자도 이 순서·조건을 그대로 따라야 합니다.

### 폐기 글 그림 내리기 (`images-unpublish`)

```bash
node bin/blogkit.js images-unpublish --root /content/brands --slug demo [--week 2026-W45] [--apply]
```

`themes.json.customer_decisions`에서 그 자리의 마지막 결정이 `discarded`인 글만 대상입니다.
기본 dry-run은 ListObjectsV2로 찾은 키만 보여 주고, `--apply`는 `{slug}/{week}/{article}/`
접두사 객체를 모두 지운 뒤 HEAD 404를 확인해 글 폴더 `image-unpublish.json`(도장)에
`runs[{at,keys,verification,verified}]`를 덧붙입니다. 발행된 폐기 글이 있으면 전체를 거부하고,
`article.json`은 쓰지 않습니다. 공개 주소는 캐시 때문에 삭제 뒤 최대 4시간 더 보일 수 있습니다.
함수: `require('./lib/r2-image-unpublish').unpublishDiscardedImages({root,slug,week?,mode,imageHost})`,
`imageHost`는 `{bucket,list,delete,head}`가 필요합니다.

### 제작 흐름·발행 준비 연결

- `runWeeklyDrafts({..., imageHost})`: 새 편이 있으면 모델 호출 전에 어댑터를 확정합니다. 생략 시 실제 R2
  어댑터이며 설정이 없으면 어떤 산출도 만들기 전에 멈춥니다. 모든 게이트 뒤 `eligible:true`인 편만
  `article.json`을 쓰기 직전에 `hostArticleImages`로 게시합니다. 중단·부적격 편은 올리지 않습니다.
  수정본의 이전 `files`(게시 필드 포함)는 `version_history[].files`에 그대로 남습니다.
  CLI `draft`의 `--adapter` 모듈은 `imageHost` 객체를 줄 수 있습니다(테스트용).
- `verifyHostedArticle({workspace, article})`: 네트워크 없이 현재 버전 게시를 증명합니다(필드·도장·
  장부 sha256 = 로컬 PNG = 키 해시·게시용 HTML 같음 증명). `preparePublish`가 이 검사로 게시 없는
  현재 버전을 막고 `blogkit images-host … --apply` 명령을 안내합니다.

`createR2ImageHost()`는 위 어댑터와 `put({key,body})`, `delete({key})`,
`list({prefix}) → [{key,bytes}]`를 제공합니다. list는 ListObjectsV2 페이지를 모두 읽습니다.
키는 `{brand}/{week}/{article}/{sha256}.png`이며 글마다 분리됩니다.
`put`은 PNG·키 해시를 확인하여 서명 PUT하고, `host`가 HEAD·PUT 생략·공개 검증을 묶습니다.
테스트는 `config`, 로컬 `endpoint`, `fetchImpl`, `now`를 주입하여 실제 자격·버킷을 사용하지 않습니다.
