---
name: BE-52
description: 검색용 해시태그 5~7개 선정
---

# BE-52 해시태그

> 공개본용 예시 프롬프트입니다. 운영에서 쓰는 프롬프트 원문이 아닙니다.
> 엔진은 이 파일 전체를 `invoke({ step, prompt, context })`의 `prompt`로 넘기고, 반환값을 아래 경로에 저장한 뒤 SHA-256 도장을 찍습니다.

## 입력
- `context.theme.keyword`
- `context.outputs["BE-33"].content`

## 할 일
1. 핵심 키워드, 세부 키워드, 브랜드명을 섞어 5~7개를 한 줄로 씁니다.

## 지킬 것
- 검색량만 큰 일반어를 나열하지 않습니다.

## 출력
마크다운 문자열 하나. 엔진이 `05.optimize/<slug>_<버전>_52_hashtags.md`에 저장합니다.
