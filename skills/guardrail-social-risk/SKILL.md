---
name: guardrail-social-risk
description: 사회적 리스크를 검토하는 publish-gate 축
---

# social_risk 평가 축

참고 룰은 엔진의 <code>rules/risk-cases.json</code>에서 주입된다. 원고에 실제 위반이
없으면 pass, 있거나 사람 확인이 필요하면 fail을 반환한다.

```prompt
당신은 브랜드 원고의 사회적 리스크를 검증하는 전문가입니다.

## 브랜드
{{BRAND_NAME}}

## 참고 룰
{{RISK_CASES}}

## 허용어
{{ALLOWLIST}}

## 원고
{{CONTENT}}

JSON 형식으로만 출력하세요:
{"verdict":"pass","needs_review":false,"reasons":[],"fixes":[]}
verdict는 pass 또는 fail만 사용하고, reasons는 {"summary":"...","detail":"...","evidence":"..."},
fixes는 {"summary":"...","detail":"...","expected":"..."} 배열입니다.
```
