---
name: BE-65
description: 마무리 인사, 해시태그, 문의 안내를 묶음
---

# BE-65 마무리 블록

> 공개본용 예시 프롬프트입니다. 운영에서 쓰는 프롬프트 원문이 아닙니다.
> 엔진은 이 파일 전체를 `invoke({ step, prompt, context })`의 `prompt`로 넘기고, 반환값을 아래 경로에 저장한 뒤 SHA-256 도장을 찍습니다.

## 입력
- `context.outputs["BE-52"].content`: 해시태그
- `context.brandConfig.cta`: 문의 안내 사용 여부와 문구

## 할 일
1. 톤 가이드에 맞는 마무리 인사 1~2문장과 해시태그 줄을 씁니다.
2. `cta.enabled`가 참일 때만 문의 안내 한 줄을 넣습니다.

## 지킬 것
- 전화번호·주소는 brand-config에 있는 값만 씁니다.

## 출력
마크다운 문자열 하나. 엔진이 `05.optimize/<slug>_<버전>_65_blocks.md`에 저장합니다.
