---
name: BE-61
description: 모바일 원고와 카드 이미지를 네이버 붙여넣기용 HTML로 변환
---

# BE-61 붙여넣기용 HTML

> 공개본용 예시 프롬프트입니다. 운영에서 쓰는 프롬프트 원문이 아닙니다.
> 엔진은 이 파일 전체를 `invoke({ step, prompt, context })`의 `prompt`로 넘기고, 반환값을 아래 경로에 저장한 뒤 SHA-256 도장을 찍습니다.

## 입력
- `context.outputs["BE-51"].content`: 모바일 원고
- `context.outputs["BE-65"].content`: 마무리 블록
- `context.imagePaths`: 엔진이 저장한 카드 PNG 경로

## 할 일
1. 의미 묶음 하나를 `<p>` 하나로, 묶음 안 줄바꿈은 `<br>`로, 묶음 사이는 `<p><br></p>`로 씁니다.

## 지킬 것
- 이미지 `src`는 `context.imagePaths`의 값(편 워크스페이스 기준 상대경로)을 빠짐없이, 그 외에는 쓰지 않습니다. 엔진이 검사합니다.
- 색은 brand-config의 역할색 토큰만 씁니다.

## 출력
마크다운 문자열 하나. 엔진이 `07.publish/<slug>_<버전>_61_blog.html`에 저장합니다.
