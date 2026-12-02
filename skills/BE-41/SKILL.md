---
name: BE-41
description: 원고에서 카드 한 장의 문구와 위치를 정함
---

# BE-41 인포그래픽 설계

> 공개본용 예시 프롬프트입니다. 운영에서 쓰는 프롬프트 원문이 아닙니다.
> 엔진은 이 파일 전체를 `invoke({ step, prompt, context })`의 `prompt`로 넘기고, 반환값을 아래 경로에 저장한 뒤 SHA-256 도장을 찍습니다.

## 입력
- `context.outputs["BE-33"].content`: 윤문한 원고
- `context.brandConfig`: 브랜드 역할색

## 할 일
1. 원고의 이미지 자리 중 하나를 골라 카드 제목과 핵심 문구 3~4줄을 씁니다.

## 지킬 것
- 엔진은 이 출력을 `generateImage`에 넘겨 PNG와 카드 원본 HTML을 함께 받습니다.
- 카드는 393px 정사각 `.capture > .card` 구조에 아래 `.bar`가 하나 있어야 합니다. 글자가 잘리거나 넘치면 BE-71 실측에서 막힙니다.

## 출력
마크다운 문자열 하나. 엔진이 `05.optimize/<slug>_<버전>_41_image_map.md`에 저장합니다.
