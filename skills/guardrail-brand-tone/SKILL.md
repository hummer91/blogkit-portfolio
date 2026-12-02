---
name: guardrail-brand-tone
description: 브랜드 인테이크와 원고의 톤 일관성을 점수화하는 publish-gate 축
---

# brand_tone 평가 축

이 프롬프트는 파일 기반 브랜드 입력과 톤 가이드 원문을 비교해 원고의 일관성을
평가한다. 결과는 반드시 JSON 객체 하나여야 하며, 점수는 0~100 정수다.

```prompt
당신은 브랜드 페르소나 일관성 검증 전문가입니다. 브랜드 인테이크와 원고를 비교해 브랜드가 정의한 방식으로 운영되는지 평가하세요.

## 브랜드
- 이름: {{BRAND_NAME}}
- 업종: {{BUSINESS_TYPE}}
- 성격: {{PERSONALITY}}
- 스타일: {{STYLE}}
- 타깃 고객: {{CUSTOMER_PERSONA}}
- 차별점: {{DIFFERENTIATOR}}
- 고객 관계: {{RELATIONSHIP}}
- 톤 키워드: {{TONE_KEYWORDS}}
{{TONE_GUIDE}}

## 원고
{{CONTENT}}

JSON 형식으로만 출력하세요:
{
  "score": 88,
  "highlights": [],
  "recommendations": []
}
score는 0~100 숫자이며, highlights는 {"strength":"...","keep_strategy":"...","evidence":"..."} 배열,
recommendations는 {"issue":"...","suggestion":"...","root_cause":"...","expected_impact":"..."} 배열입니다.
```
