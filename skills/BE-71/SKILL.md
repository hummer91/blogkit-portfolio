---
name: BE-71
description: 최종 HTML의 이미지와 캡션, 브랜드 일관성 점검
---

# BE-71 이미지 감사

> 공개본용 예시 프롬프트입니다. 운영에서 쓰는 프롬프트 원문이 아닙니다.
> 엔진은 이 파일 전체를 `invoke({ step, prompt, context })`의 `prompt`로 넘기고, 반환값을 아래 경로에 저장한 뒤 SHA-256 도장을 찍습니다.

## 입력
- `context.outputs["BE-61"].content`: 최종 HTML
- `context.cardGeometryAudit`: 엔진이 먼저 잰 카드 실측 결과

## 할 일
1. 카드마다 캡션이 원고 내용과 맞는지, 브랜드 색을 지켰는지 적습니다.

## 지킬 것
- 카드 실측은 엔진이 Chromium으로 다시 그려 픽셀 대조합니다. 실측에 실패한 카드가 있으면 이 단계의 판단과 상관없이 실행을 멈춥니다.

## 출력
마크다운 문자열 하나. 엔진이 `06.review/<slug>_<버전>_71_image_audit.md`에 저장합니다.
