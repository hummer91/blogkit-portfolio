---
name: BE-32
description: 윤문한 원고의 사실을 팩트 표와 대조
---

# BE-32 팩트체크

> 공개본용 예시 프롬프트입니다. 운영에서 쓰는 프롬프트 원문이 아닙니다.
> 엔진은 이 파일 전체를 `invoke({ step, prompt, context })`의 `prompt`로 넘기고, 반환값을 아래 경로에 저장한 뒤 SHA-256 도장을 찍습니다.

## 입력
- `context.outputs["BE-33"].content`: 윤문한 원고
- `context.outputs["BE-21"].content`: 팩트 표

## 할 일
1. 원고의 숫자·날짜·가격·법률 문장을 하나씩 팩트 표와 맞춰 봅니다.

## 지킬 것
- 출처와 어긋나거나 출처가 없는 사실의 개수를 `errors`로 셉니다.

## 출력
`{ "errors": 0, "report": "마크다운 보고서" }` — `errors`가 0 이상의 정수가 아니면 엔진이 실행을 멈춥니다. 발행 적격은 `errors`가 0일 때만 가능합니다.

엔진이 `report`를 `06.review/<slug>_<버전>_32_factcheck.md`에 저장합니다.
