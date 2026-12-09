// src/notification/slack-alert.js
// 운영 장애를 슬랙으로 바로 알림: 접수 문자 발송 실패, 손님에게 오류 답이 나간 경우.
// (11-23: 솔라피 잔액 0원으로 접수 문자가 몇 주간 안 나간 걸 아무도 몰랐음 — 주간 점검만으로는 늦음)
// 환경변수 SLACK_WEBHOOK_QUOTE(슬랙 Incoming Webhook)가 없으면 건너뜀. 실패·지연(3초)해도 예외를 던지지 않음.
// 장애 알림에는 손님 이름·번호를 넣지 않음(대화 id·요약만) — 원문은 보드 상담 기록에서 확인.
// 접수 알림(postLead): 환경변수 SLACK_WEBHOOK_LEAD가 있으면 담당자 문자와 같은 내용을 담당자 채널로 보냄(연락처 포함 — 담당자만 있는 채널에 연결할 것). 없으면 건너뜀.

// 슬랙은 & < > 를 특수 표기로 읽음 — 오류 문구가 <!channel> 전체 호출·가짜 링크가 되지 않게 바꿈
const slackSafe = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function postAlert(text, url = process.env.SLACK_WEBHOOK_QUOTE, max = 1500) {
  if (!url) return { ok: false, skipped: true };
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: slackSafe(String(text).slice(0, max)) }),   // 자른 뒤 바꿔야 &amp; 같은 표기가 중간에 안 잘림
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) console.warn('slack alert failed: HTTP', r.status);   // 주소는 남기지 않음
    return { ok: r.ok };
  } catch (e) {
    console.warn('slack alert failed:', (e && e.name) || 'error');
    // 시간 초과는 실제로 갔는지 모름 — 성공으로도 실패로도 단정하지 않게 표시(#248)
    return { ok: false, ...(e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? { timeout: true } : {}) };
  }
}

// 기존 호출부의 'sms'는 접수 알림 실패 의미로 호환 유지. 기본 Slack 전용.
const smsEnabled = () => process.env.LEAD_SMS_ENABLED === 'true';
// kind: 'sms'(접수 알림 실패) | 'error'(손님에게 오류 답)
function alertFailure(kind, { where, reason, sessionId, summary } = {}) {
  // Slack 없는 운영(#264): 장애 채널이 없고 직원 알림 모드면 손님에게 오류 답·저장 실패만 직원 번호로 짧은 문자(손님 정보 없음, 10분에 1건).
  // 접수 알림 실패('sms')는 같은 경로로 다시 보내 봐야 실패·중복이라 보내지 않음 — 보드 알림 상태로 확인
  if (!process.env.SLACK_WEBHOOK_QUOTE && require('./staff-notice.js').staffNoticeMode()) {
    return kind === 'error' || kind === 'store' ? require('./staff-notice.js').sendOpsAlert(kind, where) : Promise.resolve({ ok: false, skipped: true });
  }
  const head = kind === 'sms'
    ? (smsEnabled() ? '🚨 [견적 챗봇] 접수 문자 발송 실패 — 구글 시트·보드 상담 기록을 확인해 주세요' : '🚨 [견적 챗봇] Slack 접수 알림 실패 — 구글 시트·보드 상담 기록의 저장 여부를 확인해 주세요')
    : kind === 'store' ? '🚨 [간편 견적] 접수 알림은 갔지만 상담 기록 저장 실패 — 접수 채널 글로 보드·시트에 옮겨 주세요'   // #248
    : '🚨 [견적 챗봇] 손님에게 오류 답이 나감';
  const lines = [head, `경로: ${where || '-'}`, `이유: ${reason || '-'}`];
  if (sessionId) lines.push(`대화 id: ${sessionId}`);
  if (summary) lines.push(`내용: ${summary}`);
  return postAlert(lines.join('\n'));
}

// 새 접수를 담당자 슬랙 채널로(문자와 같은 내용)
// 주소가 없으면 null로 넘겨 건너뜀 — undefined로 넘기면 기본값(장애 채널)으로 가서 손님 연락처가 장애 채널에 올라가고 "전달됨"으로 잘못 셈(11-27 시험에서 발견)
const postLead = (text) => postAlert(text, process.env.SLACK_WEBHOOK_LEAD || null, 3000);

module.exports = { alertFailure, postLead, smsEnabled };
