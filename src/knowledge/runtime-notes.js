// src/knowledge/runtime-notes.js — 요청마다 바뀌는 안내(오늘 날짜·연락 시간)
// api/chat.js에서 옮김(구조 개선 4단계 — 코드 내용 그대로)
const { koreaDay } = require('../utils/urgent-event.js');

// 한국 시간 오늘 날짜 (예: 오늘: 2026-11-06 (금))
function todayText(now) {
  const d = koreaDay(now);
  const w = '일월화수목금토'[d.getUTCDay()];
  return `오늘: ${d.toISOString().slice(0, 10)} (${w}) — 한국 시간`;
}

// 접수 뒤 연락 안내(사무실 답 11-20: 영업시간엔 몇 분 안에, 길어도 10~20분) — 영업시간 평일 09~18시(대표 확인 11-25), 공휴일은 모름
function contactWhen() {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  const day = d.getUTCDay(), h = d.getUTCHours();
  const weekday = day >= 1 && day <= 5;
  if (weekday && h >= 9 && h < 18) return '영업시간이라 보통 몇 분 안에(늦어도 20분 안팎) 담당자가 연락드려요.';
  if (weekday && h < 9) return '오늘 오전 9시 영업 시작 후 담당자가 바로 연락드려요.';
  const next = day === 5 || day === 6 ? '월요일' : '내일';   // 금 저녁·토 → 월, 일·평일 저녁 → 내일
  return `지금은 영업시간(평일 09~18시)이 아니라 ${next} 오전에 담당자가 연락드려요.`;
}

module.exports = { todayText, contactWhen };
