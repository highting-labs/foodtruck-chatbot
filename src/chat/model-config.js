// src/chat/model-config.js — 상담 모델 설정(모델 이름·생각 설정·요금표)
// api/chat.js에서 옮김(구조 개선 4단계 — 코드 내용 그대로)

// 상담용 모델. 환경변수 CHAT_MODEL로 바꿀 수 있음(기본 claude-haiku-5-5, 되돌리려면 claude-sonnet-5-5). Sonnet 5.5는 생각 설정(CHAT_THINKING·CHAT_EFFORT)을 같이 맞춤(Haiku는 기본값 그대로)
const MODEL = process.env.CHAT_MODEL || 'claude-haiku-5-5';   // 2026-11-23 Sonnet 5.5 → Haiku 5.5 (회귀 59대화·고정 세트 20명·24문항 비교: 품질 거의 같고 턴당 약 1/11~1/12 비용, docs/research/ai-research/MODEL_EVALUATION.md 5.6·5.7)
const IS_S55 = /^claude-sonnet-5-5/.test(MODEL);
const S55_THINKING = process.env.CHAT_THINKING || 'adaptive';   // adaptive(필요할 때만 짧게) / between_tools(생각 끔)
const S55_EFFORT = process.env.CHAT_EFFORT || 'low';
// 요금(달러, 100만 토큰당) — 대화 기록에 비용을 같이 남기기 위함. Sonnet 4.6은 공개 요금 기준, 바뀌면 여기만 고침
const PRICE = { 'claude-sonnet-4-6': { in: 3, out: 15, cw: 3.75, cr: 0.30 }, 'claude-sonnet-5-5': { in: 2, out: 10, cw: 2.5, cr: 0.10 }, 'claude-haiku-5-5': { in: 0.10, out: 0.50, cw: 0.125, cr: 0.01 } };   // Sonnet 5.5 캐시 읽기는 입력의 0.05배(다른 모델 0.1배와 다름). Haiku 5.5는 프롬프트 10만 토큰 이하 단가


module.exports = { MODEL, IS_S55, S55_THINKING, S55_EFFORT, PRICE };
