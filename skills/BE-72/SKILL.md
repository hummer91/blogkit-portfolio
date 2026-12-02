---
name: BE-72
description: 최종 HTML의 사실을 원본 출처와 다시 대조
---

# BE-72 팩트 대조

> 공개본용 예시 프롬프트입니다. 운영에서 쓰는 프롬프트 원문이 아닙니다.
> 엔진은 이 파일 전체를 `invoke({ step, prompt, context })`의 `prompt`로 넘기고, 반환값을 아래 경로에 저장한 뒤 SHA-256 도장을 찍습니다.

## 입력
- `context.outputs["BE-61"].content`
- `context.outputs["BE-21"].content`

## 할 일
1. 최종 HTML에 남은 사실 문장을 `| 문장 | 출처 | 일치 여부 |` 표로 정리합니다.

## 지킬 것
- BE-32 이후 단계에서 숫자가 바뀌었는지 특히 봅니다.

## 출력
마크다운 문자열 하나. 엔진이 `06.review/<slug>_<버전>_72_fact_audit.md`에 저장합니다.
