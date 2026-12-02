---
name: BE-73
description: BE-71·72 결과와 HTML 구조를 종합해 통과 여부 판단
---

# BE-73 최종 검수

> 공개본용 예시 프롬프트입니다. 운영에서 쓰는 프롬프트 원문이 아닙니다.
> 엔진은 이 파일 전체를 `invoke({ step, prompt, context })`의 `prompt`로 넘기고, 반환값을 아래 경로에 저장한 뒤 SHA-256 도장을 찍습니다.

## 입력
- `context.outputs["BE-71"].content`, `context.outputs["BE-72"].content`
- `context.outputs["BE-61"].content`

## 할 일
1. 이미지·팩트 감사 결과와 HTML 구조(문단, 이미지, 해시태그)를 보고 통과 여부를 정합니다.
2. 같은 폴더의 `check_*.js` 스크립트(AI 상투어, 캡션 중복, 페르소나 이탈 등)를 참고 도구로 쓸 수 있습니다.

## 지킬 것
- 애매하면 통과시키지 않습니다.

## 출력
`{ "passed": true, "report": "마크다운 보고서" }` — `passed`가 불리언이 아니면 엔진이 실행을 멈춥니다.

엔진이 `report`를 `06.review/<slug>_<버전>_73_final_qa.md`에 저장합니다.
