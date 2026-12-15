// 가스 사용 제한은 전기/발전기와 독립적인 행사 조건(12-03 실무 확정).
// 사용자 발화만 근거로 삼고 가상의 조건 질문은 실제 행사 조건으로 저장하지 않는다.
const GAS = /가스|\bgas\b/i;
const KO_NO = /가스(?:통)?\s*(?:를|을|는|은|가|이|도)?\s*(?:(?:사용|이용|설치|버너)\s*(?:이|가|은|는|을|를)?\s*)?(?:불\s*가(?:능)?|금지|제한(?:됨|돼|됩니다|있)|안\s*(?:되|돼|됩|쓰|써|사용)|못\s*(?:쓰|써|사용|해)|사용\s*못|없이\s*(?:진행|운영)|사용할\s*수\s*없)/;
const KO_YES = /가스(?:통)?\s*(?:를|을|는|은|가|이|도)?\s*(?:(?:사용|이용|설치)\s*(?:이|가|은|는|을|를)?\s*)?(?:가능|제한\s*없|금지\s*(?:아니|아닙|아님)|문제\s*없|불\s*가(?:능)?\s*(?:한\s*건\s*)?(?:아니|아닙|아님)|사용할\s*수\s*있|써도\s*돼)/;
const KO_UNKNOWN = /가스[^.!?\n,;]{0,32}(?:미정|확인\s*중|모르|몰라|아직\s*확인\s*못|여부\s*미확인)/;
const EN_NO = /(?:no gas(?!\s+(?:restrictions?|limits?))(?:\s+(?:allowed|use|is permitted))?|gas\s+(?:is\s+)?(?:not allowed|prohibited|unavailable|forbidden)|(?:cannot|can't|must not)\s+use\s+gas)/i;
const EN_YES = /no gas\s+(?:restrictions?|limits?)|gas\s+(?:is\s+)?(?:allowed|permitted|available)|(?:can|may)\s+use\s+gas/i;
const EN_UNKNOWN = /gas[^.!?\n,;]{0,40}(?:not sure|unknown|to be confirmed|checking)|(?:not sure|don't know)[^.!?\n,;]{0,40}gas/i;
const CONDITIONAL = /(?:불\s*가(?:능)?|금지|제한|안\s*되|안\s*돼|못\s*쓰|없)(?:하)?(?:면|다면|을\s*경우|인\s*경우|시)|(?:불\s*가(?:능)?|금지|제한)\s*(?:시|라면|일\s*경우)|\bif\b/i;
const QUESTION = /(?:인가요|건가요|되나요|돼요\?|가능할까요|가능한가요|불가능한가요|불가한가요|되겠죠|되는지요|되는지\s*궁금)|^\s*(?:is|can|could|would|do|does|what if)\b/i;
function gasTurn(text) {
  let status;
  for (const part of String(text || '').split(/[,;\n]+|(?<=[.!?])\s+/)) {
    if (!GAS.test(part) || CONDITIONAL.test(part)) continue;
    const explicitContext = /(?:불가(?:능)?|금지|안\s*되|안\s*돼|가능)(?:인데|라고|이며|이고|하지만)|(?:행사장|현장|건물)[^.?!]{0,15}(?:불가|금지)/.test(part);
    if (QUESTION.test(part) && !explicitContext) continue;
    if (KO_UNKNOWN.test(part) || EN_UNKNOWN.test(part)) status = 'unknown';
    else if (KO_YES.test(part) && !KO_NO.test(part) || /가스[^.!?\n]{0,24}(?:불\s*가(?:능)?|금지)\s*(?:한\s*건\s*)?(?:아니|아닙|아님)/.test(part) || EN_YES.test(part) && !EN_NO.test(part)) status = 'yes';
    else if (KO_NO.test(part) || EN_NO.test(part)) status = 'no';
  }
  return status;
}
function gasCondition(texts) {
  let result;
  for (const text of texts || []) { const s = gasTurn(text); if (s) result = s; }
  return result;
}
function gasChanged(texts) {
  const list = texts || [];
  const now = gasTurn(list.at(-1));
  return !!now && now !== gasCondition(list.slice(0,-1));
}
const GAS_NOTE = {
  no:'가스 사용 불가(고객 안내 조건) — 전기 방식만 검토, 메뉴·장비 및 전기 지원 확인 필요',
  yes:'가스 사용 가능(고객 안내 조건) — 가스 제한 해제 또는 사용 가능 확인',
  unknown:'가스 사용 여부 확인 중(고객 안내 조건) — 담당자 확인 필요',
};
const GAS_NOTICE = {
  ko:'가스 사용이 불가능한 경우 전기로만 진행하기 때문에 메뉴에 제한이 있을 수 있어요. 진행 가능한 메뉴와 장비는 담당자가 확인해 드릴게요.',
  en:'If gas cannot be used, only electric cooking equipment can be considered, so menu options may be limited. Our team will check the suitable menu and equipment.',
};
function withGasNotice(reply,texts,english=false,tail='') {
  const list = texts || [], latest = String(list.at(-1) || '');
  const state = gasCondition(list);
  // 실제 불가 안내 또는 가스 불가 가정에 관한 질문에만 추가한다.
  if (!GAS.test(latest) || (state !== 'no' && !KO_NO.test(latest) && !EN_NO.test(latest))) return reply;
  if (gasTurn(latest) === 'yes' || gasTurn(latest) === 'unknown') return reply;
  const notice = english ? GAS_NOTICE.en : GAS_NOTICE.ko;
  const s = String(reply || '');
  if (s.includes(notice)) return s;
  // 연락처 카드 안내는 항상 마지막에 유지.
  const end = tail && s.endsWith(tail) ? tail : '';
  const body = end ? s.slice(0,-end.length).trim() : s.trim();
  return [body,notice,end].filter(Boolean).join('\n\n');
}
// 전기 조건을 읽을 때 가스 이야기 구절은 뺌 — "가스 사용은 불가하고 전기는 있어요"의 '불가'를 전기 불가로 읽어
// 자가발전기 비용이 붙던 일(12-14 출시 전 시험 REQ-089). 구절은 연결 어미·쉼표로 나누고, 전기를 함께 말한 구절은 그대로 둠
const POWER_WORD_RE = /(?<!발)전기|220\s?V|콘센트|power|electric/i;
// 가스 구절을 빼고 남은 말에 전기 판정어가 없으면("전기, 가스 다 안 돼요"·"가스는 불가하고 전기도 마찬가지예요") 원문 그대로 —
// 서술어가 가스 쪽에만 붙은 말에서 전기 없음이 사라져 발전기 비용이 빠지지 않게(#302 독립 검수)
// 판정어 = 전기 상태를 읽는 쪽(conversation-state·multi-site-flow)이 쓰는 말과 같게 — "확인하니"처럼 판정에 안 쓰이는 말은 제외
const POWER_VERDICT_RE = /불가|없|안\s?(?:돼|되|들어|나와)|못\s?(?:써|쓰)|가능|됩니다|돼요|되요|돼\b|있(?:어|습|음|고|는데)|지원|쓸\s?수\s?있|몰라|모르|모름|미정|확인\s?(?:중|해\s?봐|해야|필요|안|전)|아직|not sure|don'?t know|no power|not available|\bok\b|available/i;
const withoutGasClauses = (s = '') => {
  const kept = String(s).split(/(?<=(?:하고|이고|지만|는데|인데|고))\s+|,\s*|;\s*|\s+(?:and|but)\s+/i)
    .filter((c) => !GAS.test(c) || POWER_WORD_RE.test(c)).join(' ');
  // "있냐고·있는지"·"가능 여부"는 판정어가 아님(판정 쪽과 같게 — #302 재검수)
  return POWER_VERDICT_RE.test(kept.replace(/발전기/g, '').replace(/가능\s?(?:여부|한지|할지)/g, '')) ? kept : String(s);
};

module.exports = { withoutGasClauses, gasTurn, gasCondition, gasChanged, GAS_NOTE, GAS_NOTICE, withGasNotice };
