// src/chat/min-order-exit.js — 최소 주문 기준 안내 뒤 손님이 그대로 진행·포기하겠다고 하면 정해진 글로 답하고 끝냄(이슈 #85, 모델 호출 없음)
// api/chat.js handler에서 옮김(구조 개선 4-3 — 코드 내용 그대로, 함수로 감싸 결과를 같은 이름으로 돌려줌)
const { RULES: QRULES } = require('../quote/quote-calc.js');
const { logChat } = require('../integrations/chat-log.js');
const inquiry = require('../inquiry/inquiry.js');
const { handleLead } = require('../notification/lead.js');

// 응답을 보내고 끝냈으면 그 반환값을, 해당하지 않으면 null을 돌려준다(handler가 이어서 진행).
async function minOrderExit({ allUserTexts, english, lastUser, leadBefore, messages, meta, own, ownGenSaid, page, powerState, req, res, resent, sessionId, sidesSaid, timeState }) {
  // ── 최소 주문 기준을 안내받은 손님이 맞추지 않겠다고 하면 더 묻지 않고 정해진 글로 정중히 마무리(이슈 #85 실무 검수) — 모델 호출 없음 ──
  {
    const lastBot = String(([...messages].reverse().find((m) => m.role === 'assistant') || {}).content || '');
    const lastText = String((lastUser && lastUser.content) || '');
    const askedMin = /최소 주문|최소\s?\d+\s?(인분|잔)|minimum order/i.test(lastBot) && /어떻게 할까요|계산해 볼까요|늘리|맞추실|①|would you like|how would you/i.test(lastBot);
    const DECLINE = /안\s?할|안\s?하겠|안\s?맞출|못\s?맞추|맞추기\s?(는\s?)?(어렵|힘들|싫)|늘리기\s?(는\s?)?(어렵|힘들|싫)|그만\s?(할|둘|두)|됐어요|됐습니다|다음에\s?(할|다시|문의|이용)|취소할|포기|진행\s?안|필요\s?없|no,? thanks|never ?mind|not interested/i;
    const choosing = /①|②|1번|2번|맞춤으로|더해서|더해\s?주|늘릴게|늘려|\d+\s?(인분|잔|명|개)|진행할게|진행해\s?주/.test(lastText);
    // 미달 조건 그대로 진행하겠다는 말: 진행할 수 없음을 분명히 하고 진행 가능한 두 방법만 다시 안내(이슈 #85 — 연락처·담당자 확인으로 넘기지 않음)
    const ANYWAY = /그냥\s?(진행|해\s?주|할게)|맞추지\s?(말고|않고)|이대로\s?(진행|해)|부족해도|모자라도|미달(이어도|인데도|이라도)/;
    // ("진행해 주세요"는 고르는 말에도 들어가 있어, 여기서는 실제로 고른 말 — 번호·맞춤·수량 — 만 봄)
    const pickedOption = /①|②|1번|2번|맞춤으로|더해서|더해\s?주|늘릴게|늘려|\d+\s?(인분|잔|명|개)/.test(lastText);
    if (askedMin && ANYWAY.test(lastText) && !pickedOption) {
      const reply = english
        ? `Sorry, we cannot run an event below the minimum order (food total of ${QRULES.MIN_FOOD.toLocaleString('en-US')} KRW, VAT and travel fee separate). You can either add the shortfall as a "minimum order adjustment" or increase the menu/quantity — tell me which and I will continue the quote right away.`
        : `최소 주문 금액(음식값 ${QRULES.MIN_FOOD.toLocaleString('ko-KR')}원, 부가세 별도·출장비 따로)에 못 미치면 행사 진행이 어려워요.\n모자란 금액을 '최소 주문 금액 맞춤'으로 더하시거나 메뉴·수량을 늘리시면 바로 견적을 이어서 안내해 드릴게요. 어느 쪽으로 할까요?`;
      meta.minProceedBlock = true;
      await logChat({ sessionId, page, userText: lastText, reply, meta }).catch(() => {});
      return res.status(200).json({ reply, state: Object.assign({ type: 'catering' }, { quote: (inquiry.cleanState(req.body && req.body.state).quote) || 'below_minimum' }) });
    }
    if (askedMin && DECLINE.test(lastText) && !choosing) {
      const reply = english
        ? 'Understood. We are sorry, but we cannot run an event below the minimum order. Please feel free to contact us again whenever you need a food truck. Thank you.'
        : '알겠습니다. 최소 주문 기준에 맞지 않으면 행사 진행이 어려운 점 양해 부탁드려요.\n조건이 바뀌거나 다음에 필요하실 때 편하게 문의해 주세요. 감사합니다.';
      meta.minDeclineClose = true;
      // 이미 접수된 손님이면 담당자가 헛걸음하지 않게 한 번 알림
      if (leadBefore && !resent) {
        const input = { contactName: '(앞 접수와 같은 손님)', phone: own.phones.length ? own.phones[own.phones.length - 1] : '', email: own.emails[0] || '', note: '손님이 최소 주문 기준을 맞추지 않겠다고 함 — 챗봇이 진행이 어렵다고 안내하고 마무리', isUpdate: true };
        const hist = messages.filter((m) => m.role === 'assistant').map((m) => m.content);
        const out = await handleLead(input, { botTexts: hist, calcs: [], history: hist, sessionId, userTexts: allUserTexts, prevCond: inquiry.cleanState(req.body && req.body.state).cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content });
        meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields });
      }
      await logChat({ sessionId, page, userText: lastText, reply, meta }).catch(() => {});
      return res.status(200).json({ reply });
    }
  }
  return null;   // 해당 없음 — handler가 이어서 진행
}

module.exports = { minOrderExit };
