// api/chat.js
// 백엔드 프록시: 프론트에서 대화 내역을 받아 Claude API에 넘기고,
// AI가 견적 도구를 부르면 quote-engine으로 계산해 다시 넘긴 뒤, 최종 답변만 프론트로 돌려준다.
// ★ ANTHROPIC_API_KEY 는 Vercel 환경변수. 프론트엔드에 절대 노출하지 않는다.

const { calculateQuote } = require('../src/quote/quote-engine.js');
const { getMenuData, menuPromptText, seasonNote } = require('../src/menu/menu-source.js');
const { BASIC_MENU } = require('../src/menu/basic-menu.js');
const { SYSTEM_KNOWLEDGE, CLASSIC_DRINKS, VENUE_NOTICE_EN_SHORT, VENUE_NOTICE_EN_FULL } = require('../src/knowledge/knowledge.js');
const { VENUE_NOTICE_SHORT, VENUE_NOTICE_FULL, serveRange, RULES: QRULES } = require('../src/quote/quote-calc.js');
const { sendLeadAlert } = require('../src/notification/lead-notify.js');
const { logLead } = require('../src/integrations/sheet-log.js');
const { logChat } = require('../src/integrations/chat-log.js');
const { capacityCheck, capacityGuide } = require('../src/integrations/capacity.js');
const { checkRate, limitMessage } = require('../src/utils/rate-limit.js');
const { alertFailure } = require('../src/notification/slack-alert.js');
const { koreaDay, urgentEventDays, withUrgentEventGuidance, PROMPT: URGENT_EVENT_PROMPT } = require('../src/utils/urgent-event.js');

// 대화 크기 제한 (비용·악용 방지): 손님 말 40번 넘으면 전화 안내, 한 말은 2,000자까지
const MAX_USER_TURNS = Number(process.env.CHAT_MAX_TURNS) || 40;
const MAX_USER_CHARS = 2000, MAX_BOT_CHARS = 6000, MAX_MESSAGES = 100;

// 상담용 모델. 환경변수 CHAT_MODEL로 바꿀 수 있음(기본 claude-haiku-5-5, 되돌리려면 claude-sonnet-5-5). Sonnet 5.5는 생각 설정(CHAT_THINKING·CHAT_EFFORT)을 같이 맞춤(Haiku는 기본값 그대로)
const MODEL = process.env.CHAT_MODEL || 'claude-haiku-5-5';   // 2026-11-23 Sonnet 5.5 → Haiku 5.5 (회귀 59대화·고정 세트 20명·24문항 비교: 품질 거의 같고 턴당 약 1/11~1/12 비용, docs/research/ai-research/MODEL_EVALUATION.md 5.6·5.7)
const IS_S55 = /^claude-sonnet-5-5/.test(MODEL);
const S55_THINKING = process.env.CHAT_THINKING || 'adaptive';   // adaptive(필요할 때만 짧게) / between_tools(생각 끔)
const S55_EFFORT = process.env.CHAT_EFFORT || 'low';
// 요금(달러, 100만 토큰당) — 대화 기록에 비용을 같이 남기기 위함. Sonnet 4.6은 공개 요금 기준, 바뀌면 여기만 고침
const PRICE = { 'claude-sonnet-4-6': { in: 3, out: 15, cw: 3.75, cr: 0.30 }, 'claude-sonnet-5-5': { in: 2, out: 10, cw: 2.5, cr: 0.10 }, 'claude-haiku-5-5': { in: 0.10, out: 0.50, cw: 0.125, cr: 0.01 } };   // Sonnet 5.5 캐시 읽기는 입력의 0.05배(다른 모델 0.1배와 다름). Haiku 5.5는 프롬프트 10만 토큰 이하 단가

// AI에게 알려줄 도구 정의
const tools = [
  {
    name: 'calculate_quote',
    description: '고객 정보(메뉴·인분수·지역 등)가 충분히 모였을 때만 호출한다. 정확한 견적을 계산해 반환한다. 이 도구 없이 절대 금액을 말하지 않는다. 메뉴는 "현재 메뉴판"의 메뉴 이름 그대로, 인분과 함께만 넘긴다(단가는 넘기지 않는다 — 메뉴판에서 자동으로 찾음).',
    input_schema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: '주문 메뉴 항목들',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: '현재 메뉴판의 메뉴 이름 (예: 감자핫도그, 베이직세트(커피음료 7종))' },
              servings: { type: 'number', description: '인분 수' },
            },
            required: ['name', 'servings'],
          },
        },
        region: { type: 'string', description: '행사 지역·도시 (예: 수원, 판교, 부산)' },
        serviceHours: { type: 'number', description: '배식 시간(시간). 모르면 3' },
        startTime: { type: 'string', description: '배식 시작 시각 HH:MM (손님이 말했을 때만, 예: 10:00)' },
        endTime: { type: 'string', description: '배식 끝 시각 HH:MM (손님이 끝나는 시각을 말했을 때만, 예: 19:00. 자정을 넘기면 02:00처럼 그대로). 넣으면 배식 시간은 시작~끝으로 계산됨' },
        eventDate: { type: 'string', description: '행사 날짜 YYYY-MM-DD (손님이 날짜를 말했으면 오늘 날짜 기준으로 바꿔서 꼭 넣기. 모르면 비움)' },
        powerAvailable: { type: 'boolean', description: '220V 전기 연결 가능 여부. 고객이 "전기 없다/모른다"면 false, 말 안 했으면 넣지 않음' },
        ownGenerator: { type: 'boolean', description: '손님이 발전기를 직접 준비한다고 했으면 true(전기가 없어도 자가발전기 대여료를 붙이지 않음). 그 밖에는 넣지 않음' },
        venueStatus: { type: 'string', enum: ['확정', '미정', '허가필요'], description: '트럭 배치 장소: 정해짐 / 아직 미정(또는 섭외 없이 도로·공터에 세우려 함) / 손님이 허가·승인을 아직 못 받았다고 한 곳. 학교·회사 이름만 들었으면 넣지 않음. 말 안 했으면 넣지 않음' },
        sideBanners: { type: 'array', items: { type: 'string', enum: ['좌', '우'] }, description: '좌·우 옆면 현수막을 행사 문구로 따로 제작(유료): 따로 제작하면 ["좌","우"](한쪽만이면 그쪽), 기본 디자인으로 두거나 필요 없다고 했으면 [] 빈 배열, 아직 안 물어봤으면 넣지 않음 (상단·중앙은 항상 서비스라 넣지 않음, 좌·우는 요청이 없으면 기본 디자인)' },
        extras: {
          type: 'array',
          description: '고객이 원한 기타비용만: 발전기 / X배너 / 스티커(1,000장 단위 qty) / 섹터이동 / 모니터 / 실내부스. 여러 개면 qty',
          items: { type: 'object', properties: { name: { type: 'string' }, qty: { type: 'number' } }, required: ['name'] },
        },
        offMenu: { type: 'string', description: '메뉴판에 없는 요청(있으면 그대로)' },
        topUpAgreed: { type: 'boolean', description: "최소 주문 금액 맞춤 동의: 계산 결과가 below_minimum이어서 손님에게 물었고, 손님이 '모자란 금액을 더해 진행'에 동의했을 때만 true. 손님이 답하기 전에는 넣지 않음" },
      },
      required: ['items', 'region'],
    },
  },
  {
    name: 'submit_lead',
    description: '고객이 상담을 원하거나 연락처를 남겼을 때 호출한다. 담당자에게 상담 리드를 문자로 전달하고, 보드에서 행사·견적서를 만들 때 이 값을 그대로 쓴다. 연락처(전화번호)를 받으면 바로 호출한다. 성함(회사명)을 아직 모르면 contactName에 "미기재"로 넣고 호출한 뒤 성함을 한 번만 묻는다. 이후 견적서 정보(회사명·담당자·이메일·주소·결제방식 등)를 더 받으면 지금까지 받은 값 전부를 담아 isUpdate:true로 한 번 더 호출한다. 접수한 뒤 손님이 이미 말한 내용(행사 시간·날짜·장소·메뉴·수량 등)을 바꾸면 바뀐 값 전부를 담아 isUpdate:true로 호출하고 changes에 무엇이 어떻게 바뀌었는지 적는다.',
    input_schema: {
      type: 'object',
      properties: {
        contactName: { type: 'string', description: '담당자명 또는 회사명. 아직 모르면 "미기재"' },
        phone: { type: 'string', description: '연락처(전화번호). 이메일만 받았으면 비움(phone·email 중 하나는 꼭)' },
        region: { type: 'string', description: '행사 지역(있으면)' },
        menu: { type: 'string', description: '문의 메뉴·인분 요약(있으면)' },
        quote: { type: 'string', description: '안내한 견적 금액 요약(있으면)' },
        datetime: { type: 'string', description: '행사 날짜·시간(있으면)' },
        note: { type: 'string', description: '기타 문의·특이사항(있으면). 손님이 남긴 번호가 본인 번호가 아니라고 했으면 "본인 번호 아님(손님 말)"을 꼭 적음' },
        company: { type: 'string', description: '회사·기관명 = 견적서 상호/행사명 (예: 판교테크)' },
        contactPerson: { type: 'string', description: '담당자 이름·직함 (예: 김과장)' },
        email: { type: 'string', description: '견적서 받을 이메일' },
        address: { type: 'string', description: '행사 정확한 주소·장소 (예: 성남시 분당구 판교역로 235 광장)' },
        payMethod: { type: 'string', description: '결제 방식: 세금계산서 / 카드 / 현금영수증 / 계좌이체 중 고객이 그걸로 하겠다고 정한 것만. "카드 되나요?"처럼 묻기만 했으면 비우고 note에 "카드 결제 문의"' },
        eventDate: { type: 'string', description: '행사 날짜 YYYY-MM-DD (오늘 날짜 기준으로 바꿔서). 모르면 비움' },
        serveTime: { type: 'string', description: '배식 시간 HH:MM~HH:MM (예: 11:00~14:00). 모르면 비움' },
        drinkChoice: { type: 'string', description: '커피 세트 음료 구성. 베이직(7종): 손님이 고른 음료 / 기본으로 확정했으면 "기본 구성(확정): …" / 고르지 않았으면 "기본 구성(임시) · 담당자 확인". 실속(2종)·간편(4종): "기본 구성(확정): …". 간편 음료 변경 요청이나 5종·6종 같은 문의가 있었으면 "변경 문의: (내용) · 담당자 확인". 클래식(15종): 고른 음료 또는 "15종 미정 · 담당자와 정하기". 커피 세트가 없으면 비움' },
        callTime: { type: 'string', description: '손님이 먼저 말한 통화 편한 시간대(예: 오후 2~5시). 묻지 말고 손님이 말했을 때만' },
        isUpdate: { type: 'boolean', description: '이 대화에서 submit_lead를 이미 한 번 불렀고, 정보를 보태려고 다시 부르는 경우에만 true. 처음 부르면 넣지 않음' },
        changes: { type: 'string', description: '접수한 뒤 손님이 이미 접수된 내용을 바꿔 달라고 했을 때만. "무엇: 이전 → 변경" 모양으로, 여러 개면 쉼표로 (예: "배식 시작 시각: 14시 → 17시", "장소: 수원역 광장 → 수원시청 앞"). 이전 값을 모르면 "배식 시작 시각: 17시로 변경". 이름·이메일처럼 처음 보태는 정보는 여기에 넣지 않음' },
      },
      required: ['contactName'],
    },
  },
];

// 연락처 카드(금액 직전에 번호·이메일 받기) — 판단은 대화 기록만으로(서버는 상태를 따로 갖지 않음)
// 카드 문장·건너뛰기 말·제출 말은 화면과 같은 글자(바꾸면 index.html도 같이)
const CARD_LINE = { ko: '견적서를 받으실 연락처(휴대폰·회사번호 또는 이메일)를 아래에 남겨 주시면 항목별 금액을 바로 보여 드릴게요. 번호 없이 대략 금액만 보셔도 괜찮아요.', en: 'Leave a phone number or email below and I will show the itemized quote right away. You can also just see a rough total without it.' };
const RANGE_LINE = { ko: '항목별 금액과 견적서는 아래 [견적서 받기]로 번호나 이메일을 남겨 주시면 바로 보여 드릴게요.', en: 'For the itemized quote, tap [Get quote] below and leave a phone number or email.' };
// 행사 조건(이슈 #121): 손님 말에서 그 조건을 가리키는 말(COND_KW), 챗봇이 그 조건을 물은 말(COND_ASKED) — 이름은 상태 asked 목록과 같은 글자
const COND_KW = { '행사 날짜': /날짜|일자|며칠|언제|요일/, '행사 장소 정확한 주소': /장소|주소|지역|어디|위치/, '배식 시작 시각(기본 제공 3시간)': /시간|시각|몇\s?시|배식/, '전기(220V) 연결 가능 여부': /전기|220\s?V|콘센트/i };
const COND_ASKED = { '행사 날짜': /날짜|일자|며칠/, '행사 장소 정확한 주소': /주소|장소/, '배식 시작 시각(기본 제공 3시간)': /시작\s?시각|배식\s?시간|몇\s?시|시간/, '전기(220V) 연결 가능 여부': /전기|220V|콘센트/ };
// 미정으로 넘긴 조건을 다시 묻는 부분을 답에서 뺌: 그 조건의 목록 줄, 그 조건을 묻는 문장, "아래 N가지"·"아는 것부터" 같은 머리말
function stripCondAsk(text, conds) {
  const ASKQ = /알려|말씀해|주세요|주시겠|주시면|\?|가능한지|어떻게\s?되/;
  const hit = (s) => conds.some((a) => COND_KW[a].test(s));
  const out = String(text).split('\n').map((l) => (/^\s*([-·•*]|\d+\.)\s/.test(l) && hit(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !(hit(sn) && ASKQ.test(sn)) && !/(아래|다음)\s?\d*\s?가지|아는\s?것부터|모르시면\s?비워/.test(sn)).join(' ').trim() || null))
    .filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return out || text;
}
const SKIP_TEXT = /^\s*(번호 없이 대략 금액만 보기|나중에 할게요, 대략 금액만 볼게요|See a rough range without contact|Maybe later, just show me a rough range)\s*$/;
// 카드 버튼 대신 손님이 직접 "번호 남기기 싫어요, 금액만" 같이 쳐도 건너뛴 것으로 봄(같은 카드를 두 번 띄우지 않게)
const SKIP_SAID = /번호.{0,8}(싫|안\s?남|못\s?남|나중에|다음에|이따|있다가|말고|부담)|남기기\s?(싫|어렵|부담)|연락처\s?(없이|는\s?싫|싫|안\s?남|못\s?남)|(그냥|일단|대략)\s?(금액|가격)|(금액|가격)만\s?(알려|보여|볼게|궁금)|no (phone|contact)|without (my )?(phone|contact)|just (the )?(price|range)/i;
const { PHONE_RE, EMAIL_RE, ownContacts, vetContact } = require('../src/inquiry/contact.js');
const inquiry = require('../src/inquiry/inquiry.js');   // 문의 유형 판정·유형별 상담 재료(이슈 #80~82)   // 연락처 판정(남의 번호·자릿수·이메일 모양)
const man = (n, up) => (up ? Math.ceil(n / 10000) : Math.floor(n / 10000)) * 10000;   // 만 원 단위로
// 건너뛴 손님에게 보여 줄 대략 금액: 합계를 만 원 단위로 올린 한 금액(범위는 쓰지 않음 — 대표 결정 11-26). 항목별 금액은 연락처를 남긴 뒤에
const roughAmount = (c) => [man(c.subtotal, true)];

// 접수가 실제로 된 답 끝에 서버가 붙이는 정해진 한 줄 — 화면이 답 글을 그대로 다시 보내므로 다음 턴에 이 줄로 '이미 접수됨'을 안다
// (서버는 이전 턴의 도구 호출을 받지 못함. 모델이 "접수 안 됐다"고 단정하던 일 막기)
const LEAD_MARK = { ko: '✅ 상담 접수 완료 — 담당자에게 전달됐어요', koUpdate: '✅ 추가 정보 전달 완료 — 담당자에게 전달됐어요', koChange: '✅ 변경 요청 전달 완료 — 담당자가 확인 후 연락드려요', en: '✅ Your request has been sent to our staff.' };
// 담당자 알림(문자·슬랙)은 실패했지만 기록(구글 시트·보드 상담 기록)에는 남은 접수 — "전달됐어요"라고 하지 않음(11-27)
const LEAD_MARK_STORED = { ko: '✅ 상담 접수 완료 — 담당자가 확인 후 연락드려요', koUpdate: '✅ 추가 정보 접수 완료 — 담당자가 확인 후 연락드려요', koChange: '✅ 변경 요청 접수 완료 — 담당자가 확인 후 연락드려요', en: '✅ Your request has been received. Our staff will check and contact you.' };
// 알림도 기록도 모두 실패 — 접수됐다고 하지 않고 다시 보내 달라고 안내(다음 턴에 다시 접수할 수 있게 ✅ 표시를 붙이지 않음)
const LEAD_FAIL = { ko: '죄송해요, 지금 상담 신청이 담당자에게 전달되지 않았어요. 잠시 후 다시 보내 주시거나 대표번호 1877-6901로 연락 주세요.', en: 'Sorry, your request could not be delivered just now. Please send it again in a moment or call us at 1877-6901.' };
const leadMark = (state, kind, english) => { const M = state === 'stored' ? LEAD_MARK_STORED : LEAD_MARK; return english ? M.en : kind === 'change' ? M.koChange : kind === 'update' ? M.koUpdate : M.ko; };
// 이번 요청의 접수들이 어디까지 갔는지: delivered(모두 알림 감) / stored(알림은 실패, 시트에는 남음) / pending(시트도 안 됨 — 상담 기록 저장 결과로 정함)
const leadState = (ds) => (!ds.length ? null : ds.every((d) => d.alert === 'ok') ? 'delivered' : ds.every((d) => d.alert === 'ok' || d.sheet === 'ok') ? 'stored' : 'pending');
// 판단은 챗봇 답의 '마지막 줄'이 표시 줄과 정확히 같을 때만 — 모델이 문장 안에서 인용하거나 손님이 붙여 넣은 문구로 잘못 판단하지 않게
// (예전의 "접수됐어요" 같은 문장 판단은 모델이 접수 없이 말해도 걸려서 쓰지 않음)
const LEAD_MARKS = [...Object.values(LEAD_MARK), ...Object.values(LEAD_MARK_STORED)];
const endsWithLeadMark = (s) => { const ls = String(s || '').trim().split('\n'); return LEAD_MARKS.includes(ls[ls.length - 1].trim()); };
// 담당자 알림까지 간 접수 표시만(알림은 실패하고 기록에만 남은 'stored' 표시는 아님) — 실패 뒤 재전송을 막지 않으려고(테스터 G18)
const endsWithSentMark = (s) => { const ls = String(s || '').trim().split('\n'); return Object.values(LEAD_MARK).includes(ls[ls.length - 1].trim()); };
const LEAD_MARK_ANY = /✅\s*(?=상담 접수 완료|추가 정보 전달 완료|추가 정보 접수 완료|변경 요청 전달 완료|변경 요청 접수 완료|Your request has been sent|Your request has been received\. Our staff will check)/g;   // 모델이 직접 쓴 표시 문구는 ✅만 뗌(문장은 살리고, 표시 줄로는 못 보이게 — 서버만 붙임)

// 실내 행사·차량 배치 조건(이슈 #134·#136 — 실무 수정 요청 표 기준). 규격은 1톤 트럭 기준 '약' 값이고 차종별 적용은 담당자 확인, 경사 각도·안전 기준은 만들지 않음
const INDOOR_SAID = /실내\s?(에서|로|행사|부스|배식|진행|공간)|건물\s?(안|내부)|로비|강당|지하\s?\d\s?층|지하\s?(공간|행사장|광장)|팝업|pop\s?-?up|실내부스/i;
const BOOTH_N = /부스\s?(?:는|은|를|도|가|이)?\s?(\d{1,2})\s?(개|곳|동|대)/;
const SLOPE_SAID = /경사|비탈|언덕|오르막|내리막/;
const ENTRY_SAID = /지하\s?주차장|높이\s?제한|진입\s?(높이|제한|어려|안\s?돼|불가)|층고|천장\s?높이/;
const TRUCK_SPEC = '1톤 트럭 기준 길이 약 5m·폭 약 2m·높이 약 3m, 행사 때 윙(옆면)을 열면 약 5m';
const INDOOR_CHECK = ['행사장에서 트럭 세울 곳(주차장)까지 거리', '엘리베이터·카트(구르마)로 짐을 옮길 수 있는지', '높이 약 3m 탑차가 들어가 주차할 수 있는지(주차 지원 여부)', '실내 220V 전기 사용 가능 여부(실내에서는 발전기 소음·매연 때문에 발전기 사용이 어려움)'];
const SITE_MARK = '🚚 트럭 배치:';
const SITE_LINE = `${SITE_MARK} ${TRUCK_SPEC}이 들어갈 평평한 공간이 필요해요. 경사가 심하거나 진입 높이 제한(지하 주차장 등)이 있으면 미리 알려 주세요 — 현장 확인 후 안내드려요.`;

// 담당자 알림이 실제로 가지 않았는데 모델이 "담당자에게 전달했어요"라고 쓴 부분 → 기록에 남은 사실대로(5차 검수: 실제 전달 여부와 손님 답 일치)
const DELIVERED_CLAIM = /담당자(?:님)?(?:에게|께|한테)\s?(?:바로\s?|잘\s?|모두\s?)?(?:전달|전송)(?:했|됐|드렸|되었|해\s?드렸|해\s?두었|해\s?뒀)(?:어요|습니다|어|다)?/g;
const fixDeliveredClaim = (s) => String(s).replace(DELIVERED_CLAIM, '담당자가 확인할 수 있게 접수해 두었어요');

// 접수 뒤 손님이 이미 말한 내용을 바꿔 달라는 말인지(시간·날짜·장소·메뉴·수량) — 모델이 다시 전달하지 않았을 때 서버가 대신 전달하는 판단에만 씀
const CHANGE_VERB = /변경|바꿔|바꾸|바꿀|바뀌|바뀔|수정|옮겨|옮기|옮길|미뤄|미루|미룰|당겨|당길|앞당|늦춰|늦출|로\s*해\s*주세요|으로\s*해\s*주세요/;
const CHANGE_FIELD = /시간|시각|\d{1,2}\s*시|오전|오후|날짜|일정|\d{1,2}\s*월|\d{1,2}\s*일|요일|장소|주소|위치|메뉴|음료|\d{1,2}\s*종|수량|인분|인원|\d+\s*(명|잔|개)/;
const CHANGE_EN = /\b(change|reschedul\w*|move|switch|instead|postpone|push back|bring forward)\b/i;
const FIELD_EN = /\b(time|date|day|venue|address|location|place|menu|servings?|people|guests?|cups?|\d{1,2}\s?(am|pm)|\d{1,2}:\d{2})\b/i;
// 묻기만 하는 말("메뉴 바꿀 수 있나요?", "날짜 변경도 가능한가요?", "시간 변경하면 추가 비용 있나요?")은 변경 요청이 아님 — 바꿀 값(숫자·"○○(으)로")이 없는 질문은 뺌
// ("14시에서 17시로 변경 가능할까요?"처럼 바꿀 값이 있으면 질문 모양이어도 변경 요청)
const isQuestion = (s) => /[?？]\s*$|(나요|가요|까요|ㄹ까요|을까요|는지요?|can i|could i|is it possible|how much)[\s.!~]*$/i.test(String(s || '').trim());
const hasNewValue = (s) => /\d|[가-힣]\s?(으로|로)\s/.test(String(s || ''));
const looksLikeChange = (s) => { s = String(s || ''); if (isQuestion(s) && !hasNewValue(s)) return false; return (CHANGE_VERB.test(s) && CHANGE_FIELD.test(s)) || (CHANGE_EN.test(s) && FIELD_EN.test(s)); };
// 접수 뒤 옵션(좌·우 현수막·X배너·발전기 등)을 넣거나 빼 달라고 정한 말 — "넣으면 얼마예요?" 같은 비교 질문과 구분
const optionDecided = (s) => { s = String(s || ''); return !isQuestion(s) && /추가|넣어|빼\s?(주|줘|고)|제외|포함|할게요|해\s?주세요|\b(add|remove|include|without)\b/i.test(s); };
// 같은 말을 다시 보낸 것인지: 앞서 같은 글(공백·문장부호 빼고 10자 이상)을 보냈고 그 답이 '담당자에게 전달됨' 표시로 끝났으면 이미 전달된 내용
// (알림 실패로 기록에만 남은 답이면 아직 전달 전 — 다시 보냄)
const sameText = (s) => String(s || '').replace(/[\s.,!?~…·]/g, '');
function alreadyDelivered(messages) {
  const lastIdx = messages.map((m) => m.role).lastIndexOf('user');
  if (lastIdx < 0) return false;
  const key = sameText(messages[lastIdx].content);
  if (key.length < 10) return false;
  return messages.some((m, i) => i < lastIdx && m.role === 'user' && sameText(m.content) === key && messages[i + 1] && messages[i + 1].role === 'assistant' && endsWithSentMark(messages[i + 1].content));
}

// 메뉴판에 없는 가짓수의 커피 구성 요청(5종·6종 등)을 손님 글에서 찾음 — 견적은 가까운 세트로 임시 계산하므로, 손님이 실제로 원한 구성을 담당자 알림·기록에 빠짐없이 남기려고(이슈 #87)
// 반환: { count, names(음료 26종 중 손님 글에 나온 것), said(그 말이 나온 손님 글 그대로) } 또는 null
const STD_DRINK_COUNTS = [2, 4, 7, 15];
// 손님 희망 음료 목록(이슈 #87): 메뉴판 음료 목록과 따로, 손님 말을 차례대로 다시 읽어 최신 구성을 만듦
// - 메뉴판에 없는 음료(초코라떼·딸기라떼 등)도 손님 표현 그대로 보존(제공 가능 여부는 담당자 확인)
// - 여러 개를 한 번에 말하면 전체 재지정, "○○도 추가"는 추가, "○○ 빼고/빼 주세요"는 삭제, "○○ 대신 △△"·"○○를 △△로 바꿔"는 교체
// - 가격 기준만 바꾸는 말("베이직세트 가격 기준으로")은 목록을 바꾸지 않음
const DRINK_SUFFIX = /(라떼|티|차|에이드|아메리카노|커피|초코|스무디|주스|쥬스|모카|마끼아또|마키아토|코코아|에스프레소|프라페|쉐이크|셰이크|요거트|밀크티|캐모마일|아인슈페너|콜드브루|카푸치노|식혜|수정과|뱅쇼|레모네이드)$/;
const NOT_DRINK = /^(커피|음료|차|커피차|커피음료|세트|커피세트|티|녹차세트|분식|간식)$/;
const DRINK_SET = new Set(CLASSIC_DRINKS.map((d) => d.replace(/\(.*?\)/g, '')));
const PARTICLE = /(이랑|하고|까지|으로|에도|에서|이요|로|랑|와|과|도|를|을|는|은|이|가|만|요|고)$/;
function drinkTokens(t) {
  const out = [];
  for (let w of String(t || '').split(/[\s,，、·/()\[\]]+|그리고|및/)) {
    w = w.replace(/[.!?~"'“”‘’]/g, '').trim();
    for (let k = 0; k < 2 && w.length > 2 && !DRINK_SET.has(w) && !DRINK_SUFFIX.test(w); k++) w = w.replace(PARTICLE, '');
    if (!w || NOT_DRINK.test(w) || /세트$|\d/.test(w)) continue;
    if (DRINK_SET.has(w) || (w.length >= 3 && DRINK_SUFFIX.test(w)) || /^(녹차|홍차|식혜)$/.test(w)) { if (!out.includes(w)) out.push(w); }
  }
  return out;
}
// 메뉴판 세트의 기본 구성으로 돌아오는 말("베이직 7종 전체로 할게요", "기본 구성으로 해 주세요") — 비표준 희망 구성을 지움(5차 검수 #87)
const STD_SET_COUNT = { 실속: 2, 간편: 4, 베이직: 7, 클래식: 15 };
const DRINK_RESET = /(실속|간편|베이직|클래식)\s?(?:세트)?[^.?!\n]{0,15}?(?:기본|표준|원래|전체|전부|그대로|다\s?(?:넣|포함|해))|(?:기본|원래|표준)\s?(?:구성|음료|세트)\s?(?:으로|대로|그대로)|(\d{1,2})\s?종\s?(?:전체|전부|다|그대로|기본)/;
function drinkRequest(userTexts) {
  const texts = (userTexts || []).map((t) => String(t || ''));
  let count = 0, said = '', names = [], base = null, mods = [];   // base: 기본 구성으로 돌아온 세트, mods: 그 기본 구성에서 바꾼 것
  for (const t of texts) {
    const rs = t.match(DRINK_RESET);
    const resetSet = rs && !/빼|제외|대신|말고|바꿔|바꾸|변경|교체|추가|기준/.test(t) && (rs[1] || (rs[2] ? Object.keys(STD_SET_COUNT).find((k) => STD_SET_COUNT[k] === Number(rs[2])) : (count || names.length ? 'cur' : null)));   // "6종 다 넣어"처럼 비표준 가짓수는 복귀 아님
    if (resetSet) { base = resetSet === 'cur' ? base : resetSet; count = 0; names = []; mods = []; said = ''; continue; }
    const found = drinkTokens(t);
    // 기본 구성으로 돌아온 뒤 음료를 바꾸면 다시 희망 구성(기본 구성에서 바꾼 것만 기록 — 기본 구성 음료는 계절마다 달라 서버가 목록을 만들지 않음)
    if (base && !count && !names.length && found.length) {
      const sw = t.match(/(\S+?)\s?(?:대신(?:에)?|말고)\s?(\S+?)(?:으로|로)?(?:\s|$|[,.!?])/) || t.match(/(\S+?)(?:을|를)\s?(\S+?)(?:으로|로)\s?(?:바꿔|변경|교체)/);
      const a = sw ? drinkTokens(sw[1])[0] : null, b = sw ? drinkTokens(sw[2])[0] : null;
      if (a && b) { mods.push(`${a} → ${b}`); said = t; continue; }
      if (/빼\s?(고|주|줘|도|면)|빼요|제외|없이|빼서/.test(t)) { mods.push(...found.map((n) => `${n} 빼기`)); said = t; continue; }
      if (/추가|더\s?(넣|해)|넣어|포함/.test(t)) { mods.push(...found.map((n) => `${n} 추가`)); said = t; continue; }
    }
    // 이미 음료 요청이 있는 대화면 "6종으로 늘려 주세요"처럼 가짓수만 말해도 반영
    const hasCount = /음료|커피|세트|실속|간편|베이직|클래식|라떼|에이드|티\b|차\b|종류/.test(t) || found.length || (count || names.length);
    let countHere = false;   // 이 말에 가짓수가 들어 있는지 — 없으면 아래 삭제·추가·재지정 뒤 가짓수를 목록에 맞춤
    if (hasCount) for (const m of t.matchAll(/(\d{1,2})\s?(?:종|가지)/g)) { const n = Number(m[1]); if (n > 1 && n < 30 && !STD_DRINK_COUNTS.includes(n)) { count = n; said = t; countHere = true; } }
    if (!found.length) continue;
    // 손님이 가짓수 없이 목록만 줄이거나 늘리거나 다시 정하면 가짓수도 그 목록 수로(테스터 G10-112B·112D: "초코라떼는 빼 주세요" 뒤에도 '5종'·가짓수 확인 필요로 남음)
    const matched = count > 0 && names.length === count;
    const follow = () => { if (!countHere && count && (matched || !names.length)) count = names.length; };
    const swap = t.match(/(\S+?)\s?(?:대신(?:에)?|말고)\s?(\S+?)(?:으로|로)?(?:\s|$|[,.!?])/) || t.match(/(\S+?)(?:을|를)\s?(\S+?)(?:으로|로)\s?(?:바꿔|변경|교체)/);
    const swapFrom = swap ? drinkTokens(swap[1])[0] : null, swapTo = swap ? drinkTokens(swap[2])[0] : null;
    if (swapFrom && swapTo) { const i = names.indexOf(swapFrom); if (i >= 0) names[i] = swapTo; else if (!names.includes(swapTo)) names.push(swapTo); said = t; continue; }
    if (/빼\s?(고|주|줘|도|면)|빼요|제외|없이|빼서/.test(t)) { names = names.filter((n) => !found.includes(n)); follow(); said = t; continue; }
    if (/추가|더\s?(넣|해)|넣어|포함/.test(t) && names.length) { found.forEach((n) => { if (!names.includes(n)) names.push(n); }); follow(); said = t; continue; }
    if (found.length >= 2) { const had = names.length > 0; names = found; if (!countHere && count && had) count = names.length; said = t; continue; }   // 여러 개를 한 번에 말함 = 전체 재지정
    if (!names.length && count) { names = found; said = t; }
  }
  if (!count && base && mods.length) {   // 기본 구성에서 음료를 바꿈 — 가짓수는 기본 + 추가 − 빼기
    const n = STD_SET_COUNT[base] + mods.filter((m) => / 추가$/.test(m)).length - mods.filter((m) => / 빼기$/.test(m)).length;
    return { count: n, names: [], said, mismatch: false, base, mods };
  }
  if (!count) return null;
  // 손님이 말한 가짓수와 적은 음료 수가 다르면 임의로 채우거나 빼지 않고 그대로 두고 표시만(담당자 확인)
  return { count, names, said, mismatch: names.length > 0 && names.length !== count };
}

// 손님 말에 나온 추가 요청 메뉴(기본 메뉴판 밖) 이름들 — 접수 알림 표시용
// "꿀고구마라떼"(클래식 음료) 속 "고구마라떼"처럼 다른 말의 일부는 빼고, 기본 메뉴와 괄호 앞 이름이 같은 것("아츄(젤라또)")은 괄호 속 말도 같이 나와야 봄
function extrasSaid(extras, userTexts) {
  const out = [];
  const texts = (userTexts || []).map((t) => String(t || ''));
  for (const x of extras || []) {
    const full = x.name.replace(/\s+/g, ''), base = full.replace(/\(.*$/, ''), inner = (full.match(/\(([^)]*)\)/) || [])[1];
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // 메뉴 이름 글자 사이 띄어쓰기는 있어도 되고("떡어 세트"), 바로 앞은 한글이 아니어야 함(손님 글의 띄어쓰기 그대로 봄)
    const re = new RegExp('(?<![가-힣])' + [...base].map(esc).join('\\s?'));
    const sharedBase = BASIC_MENU.some((b) => b.replace(/\s+/g, '').replace(/\(.*$/, '') === base);   // 기본 메뉴(아츄(스쿱))와 괄호 앞 이름이 겹침
    const hit = texts.some((t) => (x.cat === '뷔페' ? /뷔페/.test(t) : re.test(t) && (!sharedBase || (inner && t.includes(inner)))));
    if (hit) out.push(x.cat === '뷔페' ? '출장뷔페' : x.name);
  }
  return [...new Set(out)];
}

// 손님이 넣은 값 정리 — 담당자 문자에 줄바꿈으로 가짜 머리글·"대표 승인 완료" 같은 줄이 끼던 일 막기
// 칸마다 줄바꿈을 공백으로, 길이 제한, 링크·머리글처럼 보이면 표시를 붙임
function cleanLeadValue(v, max) {
  let s = String(v).replace(/\s+/g, ' ').trim();   // \s는 줄바꿈·탭·줄 구분 문자(U+2028·2029)까지 포함
  // 꺾쇠는 전각으로 — 보드 화면에 이스케이프 없이 그리는 곳이 있어 태그가 되지 않게(문자는 HTML이 아니라 읽는 데 지장 없음)
  s = s.replace(/</g, '＜').replace(/>/g, '＞');
  if (s.length > max) s = s.slice(0, max) + '…';
  if (/https?:\/\/|www\.|\[[^\]]{0,40}\]/i.test(s)) s += ' (손님 글·확인 안 됨)';
  return s;
}
function cleanLead(input) {
  const out = {};
  for (const [k, v] of Object.entries(input || {})) out[k] = typeof v === 'string' ? cleanLeadValue(v, k === 'note' ? 500 : 200) : v;
  return out;
}
// 구글시트에서 =·+·-·@로 시작하는 값은 수식으로 실행될 수 있어 앞에 '를 붙임
const sheetSafe = (v) => (/^[=+\-@]/.test(String(v || '')) ? "'" + v : (v || ''));

// 지난 날짜면 다음 해로 — 모델이 연도를 틀리게 넣는 일(2027-01-15 → 2026-01-15)이 있어서. 담당자가 알 수 있게 표시를 남김
function fixPastDate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))) return { date: d, note: '' };
  const today = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  if (d >= today) return { date: d, note: '' };
  const next = (Number(d.slice(0, 4)) + 1) + d.slice(4);
  return next >= today ? { date: next, note: ' (연도 자동 보정, 확인 필요)' } : { date: d, note: ' (지난 날짜, 확인 필요)' };
}

// 현수막 적용 예시(이슈 #88) — 차량별 예시 4장(9호·12호 × 좌·우만 기본 디자인 / 4곳 모두 고객 행사 디자인). 사용자 정정(12-01): "전체"는 기본 디자인이 아니라 고객이 디자인한 실제 사진
// 원본: 좌우만 기본 = _reports\banner-draft\2026-12-01_기본현수막_레퍼런스\truck0N_sides-only_mockup.jpg, 전체 고객 디자인 = _archive\2026-12-01\바탕화면_기본현수막시안\N호(풀현수막).jpg
// 채팅에는 -chat.jpg(가로 800, 약 80KB), 누르면 -zoom.jpg(가로 1600) — index.html의 크게 보기가 -chat → -zoom으로 바꿔 엶
// 안내 문구는 실무자 확인 내용(별도 요청 없으면 기본 디자인, 샘플 시안 중 랜덤, 차량·디자인은 담당자 확인). 금액 이야기는 넣지 않음(견적 규칙은 그대로)
const BANNER_EX_MARK = '별도 디자인 요청이 없으시면 기본 현수막 디자인으로 준비해 드려요.';
const BANNER_EX_PICS = [
  ['9호 차량 예시 — 좌·우만 기본 디자인(상단·중앙은 행사 디자인)', '/images/banners/banner-ex-t09-sides-chat.jpg'], ['9호 차량 예시 — 4곳 모두 고객 행사 디자인', '/images/banners/banner-ex-t09-custom-chat.jpg'],
  ['12호 차량 예시 — 좌·우만 기본 디자인(상단·중앙은 행사 디자인)', '/images/banners/banner-ex-t12-sides-chat.jpg'], ['12호 차량 예시 — 4곳 모두 고객 행사 디자인', '/images/banners/banner-ex-t12-custom-chat.jpg'],
];
const BANNER_EX_BLOCK = `${BANNER_EX_MARK} 아래는 차량별 예시예요 — 좌·우만 기본 디자인인 경우(상단·중앙은 행사 디자인)와 4곳 모두 행사 디자인으로 따로 제작한 경우예요. 기본 디자인은 샘플 시안 중 랜덤으로 배치되고, 실제 배정 차량과 디자인은 담당자가 확인 후 정해요.\n`
  + `사진 순서: 9호 좌·우 기본 · 9호 전체 행사 디자인 · 12호 좌·우 기본 · 12호 전체 행사 디자인 (누르면 크게 볼 수 있어요)\n`
  + BANNER_EX_PICS.map(([alt, src]) => `![${alt}](${src})`).join(' ');
// 모델이 예시 사진·안내 문구를 직접 쓴 경우 빼냄(서버가 정한 때에만 한 번 붙이려고)
function stripBannerEx(text) {
  return String(text).split('\n').filter((l) => !/\/banner-ex-t\d+-(sides|full|custom)-chat\.jpg/.test(l) && !l.includes(BANNER_EX_MARK) && !/^사진 순서: 9호/.test(l.trim()))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// 답 속 "12월 20일(토)"의 요일을 달력대로 바로잡음 — 모델이 요일을 틀리게 쓰는 일(테스터 G10-110B: 2026-12-20은 일요일)
// 연도는 오늘(한국 시각) 기준, 이미 지난 날짜면 다음 해
function fixWeekdays(text, now = Date.now()) {
  const today = new Date(now + 9 * 3600 * 1000);
  const ty = today.getUTCFullYear(), tm = today.getUTCMonth() + 1, td = today.getUTCDate();
  const W = '일월화수목금토';
  // "12월 24일(수)", "12/24 수요일", "2026-12-24(수)" 모양 — 요일은 괄호 안이거나 "○요일"일 때만(5차 검수 #87: 접수 메모 "12/24 수요일" — 2026-12-24는 목요일)
  return String(text).replace(/(?:(20\d{2})[-./]\s?)?(\d{1,2})(?:월\s?|[-./])(\d{1,2})일?\s?(?:\(([일월화수목금토])(요일)?\)|([일월화수목금토])요일)/g, (all, yr, m, d, w1, yo, w2) => {
    const M = Number(m), D = Number(d), w = w1 || w2;
    if (M < 1 || M > 12 || D < 1 || D > 31) return all;
    const y = yr ? Number(yr) : M < tm || (M === tm && D < td) ? ty + 1 : ty;
    const dt = new Date(Date.UTC(y, M - 1, D));
    if (dt.getUTCMonth() !== M - 1) return all;
    const right = W[dt.getUTCDay()];
    if (right === w) return all;
    return w1 ? all.replace('(' + w + (yo || '') + ')', '(' + right + (yo || '') + ')') : all.replace(new RegExp(w + '요일$'), right + '요일');
  });
}

// 글 속 금액 → 숫자 목록 ("1,215,000~1,350,000원", "133만 1천 원")
function amounts(s) {
  const out = [];
  for (const m of String(s || '').matchAll(/(\d+(?:\.\d+)?)\s*만\s*(?:(\d)\s*천)?|\d{1,3}(?:,\d{3})+|\d{5,}/g)) {
    out.push(m[1] ? Math.round(Number(m[1]) * 10000 + (m[2] ? Number(m[2]) * 1000 : 0)) : Number(m[0].replace(/,/g, '')));
  }
  return out;
}

// 금액 숫자(1개=한 금액, 2개=범위) → 문자 견적 줄. withVat=false면 부가세 포함은 빼고 씀
function amountText(nums, withVat = true) {
  const won = (n) => Math.round(n).toLocaleString('ko-KR');
  const range = nums.length > 1, w = (xs) => (range ? '약 ' : '') + xs.map(won).join('~') + '원';
  return `${w(nums)} (부가세 별도${range ? ', 확정 전' : ''})` + (withVat ? ` · 부가세 포함 ${w(nums.map((n) => n * 1.1))}` : '');
}

// 모델 quote에 금액·기본 말 말고 다른 말("하루치", "제주 출장비 별도 안내" 등)이 있으면 원문을 뒤에 붙임 — 계산 결과로 바꿔 쓸 때 사라지지 않게
function quoteExtra(modelQuote, allowed) {
  // 계산 결과에 없는 금액이 섞인 설명("1,000,000원 아님" 등)은 붙이지 않음 — 견적 줄에 엉뚱한 금액이 보이던 일(이슈 #113)
  if (allowed && amounts(modelQuote).some((n) => !allowed.includes(n))) return '';
  const rest = String(modelQuote || '').replace(/(\d+(?:\.\d+)?)\s*만\s*(?:\d\s*천)?|\d{1,3}(?:,\d{3})+|\d{5,}/g, '')
    .replace(/합계|약|원|부가세\s*(별도|포함)|출장비\s*포함|확정\s*전|Total|KRW|[~()·,./:\s-]/gi, '');
  return rest ? ` / 챗봇 안내: ${modelQuote}` : '';
}

// 문자 견적 줄. 순서: ① 이번 요청의 calculate_quote 결과(접수가 이번 답보다 먼저 실행돼 대화 기록엔 아직 없음)
// ② 손님에게 보여 준 "**합계 …**" 줄(계산기 summaryLine) 중 모델 quote와 금액이 같은 것 ③ 모델 quote 그대로(영어 등 합계 줄 없음)
// 같은 게 없으면(메뉴를 바꿨는데 최소 미달, A·B 비교 등) 둘 다 적고 확인 필요 표시 — 이때 맞지 않는 줄의 부가세 포함은 빼서 확정처럼 안 보이게
function quoteLine(modelQuote, botTexts, calcs = []) {
  const q = amounts(modelQuote);
  const same = (nums) => nums.length > 0 && nums.every((n) => q.includes(n));
  if (calcs.length) {
    const last = calcs[calcs.length - 1];
    if (last.status !== 'ok') return modelQuote || '최소 금액 미달 · 수량 조정 상담 필요';
    const nums = (c) => [c.subtotal];
    const ok = calcs.filter((c) => c.status === 'ok');
    const pick = [...ok].reverse().find((c) => same(nums(c))) || last;   // 같은 요청에 A·B를 계산했으면 모델이 고른 쪽
    const allowed = [pick.subtotal, pick.total, pick.food, pick.foodValue, pick.vat, ...Object.values(pick.costs || {}), ...(pick.items || []).flatMap((x) => [x.amount, x.unitPrice])]
      .filter((n) => typeof n === 'number').flatMap((n) => [Math.round(n), Math.round(n * 1.1)]);
    // 출장비가 들어간 계산인데 모델 설명이 "출장비 미포함"이면(앞 턴 설명을 그대로 씀) 붙이지 않음 — 3차 검수 재현
    if (!pick.travelPending && /출장비\s?(미포함|미반영|빠|없|제외|별도\s?확인)/.test(String(modelQuote || ''))) return amountText(nums(pick));
    return amountText(nums(pick)) + quoteExtra(modelQuote, allowed);
  }
  const sums = [];
  for (const t of botTexts) for (const l of String(t || '').split('\n')) if (/^\s*(?:[-·•]\s*)?\*\*(합계|Total)/i.test(l)) sums.push(amounts(l.replace(/\(.*$/, '')).slice(0, 2));
  // 계산기 결과도, 손님에게 보여 준 합계 줄도 없는데 모델이 금액을 적었으면 모델이 직접 계산한 금액 → 확인 표시(S25-e: 172인분 702,000원)
  if (!sums.filter((s) => s.length).length) return q.length ? `${modelQuote} (계산기 결과 없음 — 견적 확인 필요)` : (modelQuote || '');
  for (let i = sums.length - 1; i >= 0; i--) if (modelQuote && same(sums[i])) return amountText(sums[i]) + quoteExtra(modelQuote);
  const last = amountText(sums.filter((s) => s.length).pop(), false);
  return modelQuote ? `${modelQuote} / 대화 마지막 합계: ${last} (견적 확인 필요)` : `${last} (견적 확인 필요)`;
}

// 상담 리드를 담당자에게 문자로 발송 (ctx: 날짜 보정 표시, 손님에게 보여 준 챗봇 글)
// 정규화된 상담 상태(중복 판단용 — PR #126 코드 검수): 서버가 정리한 칸 값과, 문의·바뀐 내용은 글 대신 주제 낱말 묶음
// 연락 정보는 원문 대신 지문(상태가 화면에 남으므로)
const NOTE_TOPICS = ['할인', '결제', '카드', '세금계산서', '계산서', '영수증', '주차', '전화', '통화', '삭제', '비교', '예산', '이메일', '시간', '날짜', '장소', '주소', '메뉴', '음료', '현수막', '배너', '전기', '발전기', '인원', '수량', '취소', '추가', '변경', '차량', '대수', '방문객', '운영', '설비'];
function leadSnapshot({ p, lc, inqT, when, power, banner, xSaid }) {
  const norm = (s) => String(s || '').replace(/\s+/g, '').slice(0, 200);
  const topicsOf = (s) => NOTE_TOPICS.filter((t) => String(s || '').includes(t)).join(',');
  const contactKey = [p.phone, p.email, p.contactName && p.contactName !== '미기재' && !/앞 접수와 같은 손님/.test(p.contactName) ? p.contactName : '', p.company, p.contactPerson, p.payMethod, p.callTime].map(norm).join('|');
  const slots = inqT && p.inquirySlots ? JSON.stringify(Object.keys(p.inquirySlots).sort().map((k) => [k, norm(p.inquirySlots[k])])) : '';
  return {
    type: inqT || 'catering',
    menu: lc ? (lc.items || []).map((i) => `${i.name}×${i.servings}`).join(',') : '',   // 계산 결과로만(모델 글 "베이직 200"은 비교하지 않음 — 없으면 직전 값)
    date: norm(p.eventDate), time: norm(p.serveTime),   // 날짜·배식 시간 따로(이번에 없는 쪽은 직전 값)
    place: norm(p.address || p.region),
    power: norm(power), banner: norm(banner), drink: norm(p.drinkChoice),
    total: lc ? String(lc.subtotal) : '',
    slots: slots ? require('crypto').createHash('sha1').update(slots).digest('hex').slice(0, 16) : '',
    contact: contactKey.replace(/\|/g, '') ? require('crypto').createHash('sha1').update(contactKey).digest('hex').slice(0, 16) : '',
    topics: [topicsOf(p.note), topicsOf(p.changes), (xSaid || []).join(',')].filter(Boolean).join('/'),
  };
}

// 계산기 결과(또는 상태에 남긴 직전 유효 견적)를 담당자 알림용 명세 줄로 — 메뉴별 단가·수량·금액, 출장비, 옵션별 비용, 부가세 별도·포함(5차 검수 #113)
const DRINK_SET_ITEM = /커피음료|음료\s?\d+종|라떼|에이드|아메리카노/;
const itemUnit = (name) => (DRINK_SET_ITEM.test(String(name || '')) ? '잔' : '인분');
function quoteSpec(q) {
  const won = (n) => Math.round(Number(n) || 0).toLocaleString('ko-KR');
  const c = q.costs || {}, ci = q._input || {}, ex = Array.isArray(ci.extras) ? ci.extras : [];
  const qtyOf = (re) => ex.filter((e) => re.test(String((e && e.name) || e))).reduce((s, e) => s + (Number(e.qty) || 1), 0);
  const L = (q.items || []).map((i) => `- ${i.name} ${won(i.unitPrice)}원 × ${i.servings}${itemUnit(i.name)} = ${won(i.amount)}원`);
  if (c.최소주문맞춤 > 0) L.push(`- 최소 주문 금액 맞춤: ${won(c.최소주문맞춤)}원`);
  L.push(q.travelPending ? '- 출장비: 미포함(행사 지역 확인 전)' : `- 출장비${q.regionGroup ? `(${q.regionGroup}${q.trucks > 1 ? ` · ${q.trucks}대` : ''})` : ''}: ${won(c.출장비)}원`);
  const sides = Array.isArray(ci.sideBanners) ? ci.sideBanners.length : 0;
  if (c.좌우현수막 > 0) L.push(`- 좌·우 현수막 따로 제작${sides ? ` ${sides * (q.trucks || 1)}장` : ''}: ${won(c.좌우현수막)}원`);
  if (c.자가발전기 > 0) L.push(`- 자가발전기 대여: ${won(c.자가발전기)}원`);
  if (c.추가시간 > 0) L.push(`- 추가 시간: ${won(c.추가시간)}원`);
  const OPT = [['X배너', /x\s?배너|엑스\s?배너/i, '개'], ['스티커', /스티커/, '개'], ['섹터이동', /섹터/, '회'], ['모니터', /모니터/, '대'], ['실내부스', /부스|팝업|pop\s?up/i, '회']];
  for (const [k, re, u] of OPT) if (c[k] > 0) { const n = qtyOf(re); L.push(`- ${k}${n ? ` ${n}${u}` : ''}: ${won(c[k])}원`); }
  const sub = Number(q.subtotal) || 0;
  L.push(`- 합계 ${won(sub)}원(부가세 별도) · 부가세 포함 ${won(sub + Math.round(sub * 0.1))}원`);
  return L;
}
// 상태(cond)에 남긴 직전 유효 견적을 계산기 결과 모양으로 — 이번 턴에 계산이 없어도 명세·전기·현수막이 빠지지 않게
const condQuote = (pc) => (pc && Array.isArray(pc.items) && pc.items.length && pc.sub ? { items: pc.items, costs: pc.costs || {}, subtotal: pc.sub, regionGroup: pc.rg || '', trucks: pc.trucks || 1, travelPending: !!pc.noRegion,
  _input: { extras: pc.extras || [], sideBanners: pc.sides, powerAvailable: pc.power === 'yes' ? true : pc.power === 'no' ? false : undefined } } : null);
// 직전 유효 견적 → 이번 견적에서 실제로 바뀐 항목(메뉴·수량·옵션·현수막) — 자동 견적 변경 알림의 '바뀐 내용'(5차 검수 #113: 단위·항목 설명 없이 '추가 정보'로 감)
function quoteDiff(prev, now) {
  if (!prev || !now) return '';
  const out = [];
  const pm = new Map((prev.items || []).map((i) => [i.name, i.servings])), nm = new Map((now.items || []).map((i) => [i.name, i.servings]));
  for (const [n, s] of nm) { if (!pm.has(n)) out.push(`메뉴 추가: ${n} ${s}${itemUnit(n)}`); else if (pm.get(n) !== s) out.push(`${n}: ${pm.get(n)}${itemUnit(n)} → ${s}${itemUnit(n)}`); }
  for (const [n, s] of pm) if (!nm.has(n)) out.push(`메뉴 제외: ${n} ${s}${itemUnit(n)}`);
  const exq = (q) => { const m = new Map(); for (const e of ((q._input || {}).extras || [])) { const k = String((e && e.name) || e).replace(/\s/g, ''); if (/발전기/.test(k)) continue; m.set(k, (m.get(k) || 0) + (Number(e.qty) || 1)); } return m; };
  const pe = exq(prev), ne = exq(now);
  for (const [k, v] of ne) { if (!pe.has(k)) out.push(`${k} ${v}개 추가`); else if (pe.get(k) !== v) out.push(`${k}: ${pe.get(k)}개 → ${v}개`); }
  for (const [k, v] of pe) if (!ne.has(k)) out.push(`${k} ${v}개 제외`);
  const ps = (prev._input || {}).sideBanners, ns = (now._input || {}).sideBanners;
  const SL = (a) => (!a.length ? '좌·우 기본 디자인' : a.length === 1 ? `${a[0]}측 따로 제작` : '좌·우 따로 제작');
  if (Array.isArray(ps) && Array.isArray(ns) && [...ps].sort().join() !== [...ns].sort().join()) out.push(`현수막: ${SL(ps)} → ${SL(ns)}`);
  if (!!prev.travelPending !== !!now.travelPending || (prev.regionGroup && now.regionGroup && prev.regionGroup !== now.regionGroup)) out.push(`출장비: ${prev.travelPending ? '미포함(지역 확인 전)' : prev.regionGroup || '-'} → ${now.travelPending ? '미포함(지역 확인 전)' : now.regionGroup || '-'}`);
  return out.join(' / ');
}

async function handleLead(input, ctx = {}) {
  const p = input || {};
  // 모델이 쓴 날짜 옆 요일을 달력대로(5차 검수 #87: 접수 메모 "12/24 수요일")
  for (const k of ['note', 'datetime', 'changes', 'drinkChoice']) if (typeof p[k] === 'string') p[k] = fixWeekdays(p[k]);
  const calcs = ctx.calcs || [], history = ctx.history || [];
  // 케이터링이 아닌 문의(일반판매·렌탈·밥차): 견적·메뉴 칸 대신 유형과 모은 정보를 알림·기록에 남김(이슈 #80~82)
  const inqT = p.inquiryType && p.inquiryType !== 'catering' ? p.inquiryType : null;
  const won = (n) => Math.round(n).toLocaleString('ko-KR');
  // 손님에게 마지막으로 보여 준 합계(이번 요청 전) — 추가 접수의 견적 줄·변경 줄에 씀
  // 합계가 나온 가장 최근 답의 합계 줄 전부(손님이 두 안을 비교한 답이면 둘 다) — 마지막 줄 하나만 보면 고르지 않은 안을 이전 견적으로 잡던 일
  let lastSums = [];
  // 변경 전 금액은 접수된 답(접수 표시 줄이 붙은 답)의 합계 기준 — 접수 없이 비교로만 보여 준 금액("발전기 넣으면 얼마?" 850,000원)을 이전 견적으로 잡던 일(테스터 G12-CHG, 예전 C-1)
  for (let i = history.length - 1; i >= 0 && !lastSums.length; i--) {
    if (!endsWithLeadMark(String(history[i] || ''))) continue;
    lastSums = String(history[i] || '').split('\n').filter((x) => /^\s*(?:[-·•]\s*)?\*\*(합계|Total)/i.test(x))
      .map((l) => amounts(l.replace(/\(.*$/, '')).slice(0, 2)).filter((n) => n.length);
  }
  for (let i = history.length - 1; i >= 0 && !lastSums.length; i--) {   // 접수된 답에 합계가 없으면 예전처럼 가장 최근 합계
    lastSums = String(history[i] || '').split('\n').filter((x) => /^\s*(?:[-·•]\s*)?\*\*(합계|Total)/i.test(x))
      .map((l) => amounts(l.replace(/\(.*$/, '')).slice(0, 2)).filter((n) => n.length);
  }
  const lastSum = lastSums.length ? lastSums[lastSums.length - 1] : null;
  // 다시 계산하지 않은 추가 접수(이메일만 보탬·삭제 요청 등): 챗봇이 적은 금액과 맞는 합계가 있으면 그대로, 없을 때만 마지막 합계 — "견적 확인 필요"가 잘못 붙던 일
  const baseQuote = quoteLine(p.quote, ctx.botTexts || [], calcs);
  let quote = inqT ? '' : p.isUpdate && !calcs.length && lastSum && /견적 확인 필요/.test(baseQuote) ? amountText(lastSum) : baseQuote;
  // 배식 시간은 이번 견적의 범위와 맞춤(이슈 #86): 모델이 시작 시각만 넣었거나 견적과 다른 범위를 넣었으면 계산 결과의 범위로
  { const q = [...calcs].reverse().find((c) => c && c.status === 'ok' && c.serveTime); if (q && p.serveTime !== q.serveTime) p.serveTime = q.serveTime; }
  // 접수 뒤 손님이 배식 시작 시각만 바꿨으면(끝 시각·길이를 말하지 않음) 기본 3시간으로 범위를 다시 잡음: 14시 → 17시면 17:00~20:00(이슈 #86 실무 검수)
  if (p.isUpdate && p.changes && !calcs.some((c) => c && c.status === 'ok' && c.serveTime)) {
    const src = String(p.changes).replace(/손님 말 그대로:/, '');
    const explicitEnd = /~|까지|\d\s*시간/.test(src);
    const times = [...src.matchAll(/(\d{1,2})\s*(?::\s*(\d{2})|시(?:\s*(\d{1,2})\s*분)?)/g)].map((m) => String(Number(m[1])).padStart(2, '0') + ':' + String(Number(m[2] || m[3] || 0)).padStart(2, '0')).filter((t) => Number(t.slice(0, 2)) <= 24);
    // "14시 → 미정"처럼 시간을 미정으로 바꾼 경우는 새 시작 시각이 아님(PR #126 코드 검수 — 예전 시각으로 범위를 다시 만들던 일)
    const toUnknown = /(→|->)\s*[^/;,\n]{0,6}(미정|모름|몰라|확인\s?중|미확인)/.test(src) || ctx.timeState === 'unknown';
    if (toUnknown && p.serveTime) delete p.serveTime;
    if (!toUnknown && !explicitEnd && times.length && /시간|시각|시작|배식|\d\s*시/.test(src)) {
      const start = times[times.length - 1], range = serveRange(start, QRULES.BASE_HOURS);
      const cur = String(p.serveTime || ''), [cs, ce] = cur.split('~');
      if (range && (!cur.includes('~') || cs !== start || cs === ce)) { p.serveTime = range; p.serveTimeBasis = 'default3h'; }
      else if (range && cur === range) p.serveTimeBasis = 'default3h';
    }
  }
  // 변경 요청 글 다듬기(이슈 #113) — 모델이 쓴 '바뀐 내용'·'문의'는 서버가 아는 사실과 맞춤
  const pc = ctx.prevCond || {};
  const TOPIC = { banner: /현수막|배너/, drink: /라떼|에이드|아메리카노|초코|유자|음료|\d+\s?종/, time: /\d\s?시(?!간)|시작\s?시|배식\s?시|\d:\d{2}/, power: /전기|발전기|220\s?V/, qty: /\d+\s?(잔|인분|개)|수량/, date: /\d+\s?월|\d+\s?일\b|날짜/, place: /주소|장소|지역/ };
  const topics = (s) => Object.keys(TOPIC).filter((k) => TOPIC[k].test(s));
  // 변경 접수의 '바뀐 내용'에서 모델이 쓴 "합계 A원 → B원"은 뺌 — 직전 금액을 틀리게 쓰는 일이 있고(3차 검수 TC-07: 1,440,000 대신 1,420,000), 금액 변화는 서버 '변경:' 줄이 계산 결과로 적음
  if (p.isUpdate && p.changes) {
    const noAmt = String(p.changes).replace(/\s*\(?\s*(?:합계|견적|금액|총액)?\s*:?\s*[\d,]{5,}\s*원\s*(?:→|->|에서)\s*[\d,]{5,}\s*원(?:으로)?\s*\)?/g, '').replace(/\s*[,/]\s*(?=[,/]|$)/g, '').replace(/\(\s*\)/g, '').trim();
    if (noAmt) p.changes = noAmt;
  }
  if (p.isUpdate && ctx.lastUserText && !/^손님 말 그대로:/.test(p.changes || '')) {
    // 문의(note)도 이번 손님 말과 관계없는 앞선 변경 이야기는 뺌(3차 검수 TC-07: 전기 변경 알림에 예전 12→15시 변경이 다시 나옴)
    const saidN = topics(ctx.lastUserText);
    if (p.note) {
      const sns = String(p.note).split(/(?<=[.!?])\s+|\s+·\s+/).filter(Boolean);
      const keepN = sns.filter((s) => { const t = topics(s); return !t.length || (saidN.length ? t.some((k) => saidN.includes(k)) : !(t.length === 1 && t[0] === 'time')); });
      if (keepN.length < sns.length) p.note = keepN.join(' ');   // 모두 이번 말과 무관하면 비움(앞선 변경 이야기만 남은 메모)
    }
    // 전기 변경은 서버가 아는 직전 값 → 지금 값으로 바로잡음(3차 검수 재현: 모델이 "미확인 → 미확인"으로 씀)
    const PL = { yes: '있음', no: '없음(자가발전기 필요)', unknown: '미정(손님 확인 중)' };
    if (p.changes && ctx.powerState && pc.power && ctx.powerState !== pc.power && /전기/.test(ctx.lastUserText)) {
      const fixed = String(p.changes).split(/\s*(?:\/|;|\n)\s*|,\s+/).filter(Boolean).map((sn) => (topics(sn).includes('power') ? `전기: ${PL[pc.power]} → ${PL[ctx.powerState]}` : sn));
      if (!fixed.some((sn) => /^전기:/.test(sn))) fixed.push(`전기: ${PL[pc.power]} → ${PL[ctx.powerState]}`);   // 다른 변경과 함께 말해 모델이 전기 변경을 빠뜨린 경우(4차 검수 재현: "전기 모름 + 300잔으로")
      p.changes = [...new Set(fixed)].join(' / ');
    }
    // 현수막 변경도 서버가 아는 직전 → 지금 값으로(4차 검수 TC-04: 우측만 추가했는데 "좌우 모두 기본 → 맞춤"으로 설명)
    const lcB = [...calcs].reverse().find((c) => c && c.status === 'ok' && c._input);
    const nowSides = lcB && Array.isArray(lcB._input.sideBanners) ? lcB._input.sideBanners : (Array.isArray(ctx.sidesSaid) ? ctx.sidesSaid : null);
    const SL = (a) => (!a.length ? '좌·우 기본 디자인' : a.length === 1 ? `${a[0]}측 따로 제작 · ${a[0] === '좌' ? '우' : '좌'}측 기본 디자인` : '좌·우 따로 제작');
    if (p.changes && nowSides && Array.isArray(pc.sides) && [...pc.sides].sort().join() !== [...nowSides].sort().join()) {
      const segs2 = String(p.changes).split(/\s*(?:\/|;|\n)\s*|,\s+/).filter(Boolean);
      if (segs2.some((sn) => topics(sn).includes('banner'))) p.changes = [...new Set(segs2.map((sn) => (topics(sn).includes('banner') ? `현수막: ${SL(pc.sides)} → ${SL(nowSides)}` : sn)))].join(' / ');
    }
  }
  // 행사 장소(학교·건물·행사장 이름)를 회사명 칸에 넣은 경우 뺌 — 손님 소속으로 잘못 기록되던 일(4차 검수 TC-05: 서울대학교가 회사명으로)
  if (p.company && /(대학교|학교|캠퍼스|공원|광장|센터|홀|타워|빌딩|시청|구청|군청|체육관|운동장|역)$/.test(String(p.company).trim())
    && [p.address, p.region, p.datetime, p.note, ...(ctx.userTexts || [])].some((t) => String(t || '').includes(String(p.company).trim()))
    && !(ctx.userTexts || []).some((t) => new RegExp('(회사|소속|저희|우리)[^.?!\\n]{0,10}' + String(p.company).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(String(t)))) {
    p.company = ''; if (p.contactPerson === undefined && p.contactName && /(대학교|학교)$/.test(p.contactName)) p.contactName = '미기재';
  }
  // 자동 변경 접수처럼 음료 구성이 빠진 접수는 직전에 전달한 음료 구성을 이어 씀(4차 검수 TC-04: 자동 수량 변경에 음료 구성 줄 없음)
  if (!p.drinkChoice && pc.drink && !inqT) p.drinkChoice = pc.drink;
  // 비표준 구성을 원했다가 세트 기본 구성으로 돌아왔으면 예전 희망 구성·변경 문의를 지우고 기본 구성으로(5차 검수 #87: 표준 7종 선택에도 '음료 구성 확인 필요'·빈 칸이 남음)
  if (!inqT && !drinkRequest(ctx.userTexts) && /손님 희망|변경 문의/.test(p.drinkChoice || '')) {
    let set = null;
    for (const t of ctx.userTexts || []) { const rs = String(t).match(DRINK_RESET); if (rs && !/빼|제외|대신|말고|바꿔|바꾸|변경|교체|추가|기준/.test(t)) set = rs[1] || Object.keys(STD_SET_COUNT).find((k) => STD_SET_COUNT[k] === Number(rs[2])) || set; }
    if (set) p.drinkChoice = `기본 구성(확정) — ${set}세트 ${STD_SET_COUNT[set]}종`;
  }
  if (p.isUpdate && p.changes && !/^손님 말 그대로:/.test(p.changes) && ctx.lastUserText) {
    // ① 이번 손님 말과 관계없는 항목(앞서 이미 처리한 현수막 제거 등)은 뺌. 다 빠지면 원문 그대로
    const said = topics(ctx.lastUserText);
    const segs = String(p.changes).split(/\s*(?:\/|;|\n)\s*|,\s+/).filter(Boolean);   // 주제가 없는 조각(음료 이름 나열 등)은 아래에서 그대로 남음
    // 손님 말에 주제어가 있으면 그 주제만, 없으면("원래대로 할게요") 시간 조각만 뺌 — 시간은 손님이 말하지 않으면 서버가 직전 값을 유지하므로(테스터 G12-CHG)
    const keep = said.length ? segs.filter((s) => { const t = topics(s); return !t.length || t.some((k) => said.includes(k)); })
      : segs.filter((s) => !(topics(s).length === 1 && topics(s)[0] === 'time'));
    if (keep.length && keep.length < segs.length) p.changes = keep.join(' / ');
  }
  if (p.isUpdate && pc.start) {
    // ② "14시 → 15시"처럼 바뀌기 전 시각을 틀리게 쓴 경우 서버가 아는 직전 시작 시각으로(6차 변경에 12시 대신 14시가 기록된 일)
    const prevH = Number(pc.start.slice(0, 2)), prevM = pc.start.slice(3);
    const fixFrom = (s) => String(s || '').replace(/(\d{1,2})(?::(\d{2})|\s?시)(\s*(?:→|->|에서)\s*(?:오후\s*|오전\s*)?)(\d{1,2})(?=\s?시|:)/g, (all, h, m, mid, to) => {
      const from = Number(h), toH = Number(to) + (/오후/.test(mid) && Number(to) < 12 ? 12 : 0);
      if (from === prevH || toH === prevH) return all;
      return (all.includes(':') && m ? `${prevH}:${prevM}` : `${prevH}시`) + mid + to;
    });
    if (p.changes) p.changes = fixFrom(p.changes);
    if (p.note) p.note = fixFrom(p.note);
  }
  // 행사 날짜를 빠뜨린 접수(자동 전달 등)는 이번 계산 입력 → 직전 견적 조건의 날짜로 채움(3차 검수 TC-02: 날짜·시간 줄에 14:00~17:00만)
  if (!p.eventDate && !inqT) {
    const lcIn = ([...calcs].reverse().find((c) => c && c.status === 'ok' && c._input) || {})._input || {};
    const d = lcIn.eventDate || pc.date;
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))) p.eventDate = fixPastDate(d).date;
  }
  const when = [p.eventDate, p.serveTime].filter(Boolean).join(' ') + (p.serveTimeBasis === 'default3h' && p.serveTime ? '(끝 시각은 기본 3시간 기준)' : '');
  const org = [p.company, p.contactPerson].filter(Boolean).join(' ');
  const who = [org, p.contactName && !org.includes(p.contactName) ? p.contactName : ''].filter(Boolean).join(' / ');   // 회사명이 있어도 손님 이름이 빠지지 않게
  const auto = p.contactName === '(앞 접수와 같은 손님)';

  // 담당자가 문자 첫머리만 보고 무슨 건인지·무엇을 조심할지 알게(페르소나 시험: 삭제 요청·남의 번호가 문의 줄에 묻힘)
  const nth = history.filter((h) => endsWithLeadMark(h)).length;   // 이 대화에서 앞서 접수된 횟수
  // 직전 유효 견적(상태) — 이번 턴에 계산이 없으면 명세·전기·현수막에, 계산이 있으면 실제 바뀐 항목 비교에 씀(5차 검수 #113)
  const lc0 = [...calcs].reverse().find((c) => c && c.status === 'ok');
  const pcq = inqT ? null : condQuote(pc);
  // 메뉴·수량·옵션이 실제로 바뀐 추가 접수인데 바뀐 내용이 없거나 손님 말 그대로뿐이면 서버가 비교한 내용(단위 포함)으로 — '추가 정보'로 분류되던 일
  if (p.isUpdate && lc0 && pcq) { const d = quoteDiff(pcq, lc0); if (d && (!p.changes || /^손님 말 그대로:/.test(p.changes))) p.changes = d + (p.changes ? ` (${p.changes})` : ''); }
  const isChange = !!(p.isUpdate && p.changes);   // 접수 뒤 손님이 이미 접수된 내용을 바꿈 — '추가 정보'와 구분(12-01)
  const tags = [auto ? (isChange && !calcs.some((c) => c && c.status === 'ok') ? '변경 요청(자동 전달)' : '견적 변경(자동 전달)') : isChange ? '변경 요청' : p.isUpdate ? '정보 추가' : '신규'];
  if (p.contactName === '미기재' && !org) tags.push('이름 미확인');
  // 간편세트 음료 변경 요청, 5종·6종 같은 문의 — 챗봇은 "담당자가 확인해서 알려 드린다"고만 답했으므로 담당자가 답해야 함(사용자 결정 11-27)
  if (/변경 문의/.test(p.drinkChoice || '')) tags.push('음료 구성 문의 — 담당자 확인');
  // 5종·6종처럼 메뉴판에 없는 가짓수를 원한 손님: 견적은 가까운 세트로 임시 계산한 것 — 손님이 원한 구성(음료 이름 전부·손님 말 그대로)을 음료 구성 칸에 보태고, 알림 맨 위에 확인 표시(이슈 #87)
  const dr = inqT ? null : drinkRequest(ctx.userTexts);
  let drinkWarn = '';
  const warnTop = [];
  if (dr) {
    if (!tags.includes('음료 구성 문의 — 담당자 확인')) tags.push('음료 구성 문의 — 담당자 확인');
    const wish = `손님 희망 ${dr.count}종${dr.names.length ? `: ${dr.names.join(', ')}` : ''}${dr.mods ? ` (${dr.base}세트 기본 구성에서 ${dr.mods.join(', ')})` : ''}${dr.mismatch ? ` (적어 주신 음료 ${dr.names.length}개 — 가짓수 확인 필요)` : ''}`;
    const missingNames = dr.names.filter((n) => !String(p.drinkChoice || '').replace(/\s/g, '').includes(n));
    if (!p.drinkChoice || missingNames.length || !new RegExp(dr.count + '\\s?종').test(p.drinkChoice)) {
      p.drinkChoice = [p.drinkChoice, `${wish} (손님 말: ${cleanLeadValue(dr.said, 120)})`].filter(Boolean).join(' / ');
    }
    // 임시 견적이 이번 턴(이 구성)으로 계산됐을 때만 '임시 계산'이라고 씀 — 앞서 다른 구성으로 낸 견적을 이 구성의 견적처럼 쓰지 않음(이슈 #87)
    const quotedNow = calcs.some((c) => c && c.status === 'ok'), quotedBefore = (ctx.botTexts || []).some((t) => /\*\*(합계|Total)/i.test(String(t || '')));
    // 가짓수는 그대로고 음료만 바꾼 경우(딸기 → 바닐라 교체 등): 앞선 임시 견적의 세트 기준이 그대로라 '견적 전'이 아님 — 손님 답("베이직 기준 임시 1,200,000원 그대로")과 알림을 맞춤(3차 검수 #87 TC-02 4차)
    const prevDr = drinkRequest((ctx.userTexts || []).slice(0, -1));
    const sameBasis = !quotedNow && quotedBefore && prevDr && prevDr.count === dr.count;
    // 손님이 세트를 견적 기준으로 직접 골랐으면(예: "베이직세트 가격 기준으로") 음료를 빼거나 바꿔도 그 세트 기준 임시 견적이 그대로(4차 검수 #87 TC-05: 6→5종 삭제에 '아직 견적 전'이 함께 표시)
    const chosenSet = (() => { let s = null; for (const t of ctx.userTexts || []) { const m = String(t).match(/(실속|간편|베이직|클래식)\s?(세트)?[^.?!\n]{0,12}(기준|가격으로|으로\s?(계산|해|할))/); if (m) s = m[1]; } return s; })();
    drinkWarn = quotedNow ? `⚠ 음료 구성 확인 필요 — ${wish} · 견적은 기존 세트 기준 임시 계산(제공 여부·금액 미확정)` : (chosenSet && quotedBefore) ? `⚠ 음료 구성 확인 필요 — ${wish} · 손님이 고른 ${chosenSet}세트 기준 임시 견적 그대로(제공 여부·금액 미확정)` : sameBasis ? `⚠ 음료 구성 확인 필요 — ${wish} · 가짓수는 같고 음료만 바뀜 — 앞서 안내한 세트 기준 임시 견적 그대로(제공 여부·금액 미확정)` : quotedBefore ? `⚠ 음료 구성 확인 필요 — ${wish} · 이 구성으로는 아직 견적 전(앞서 안내한 견적은 이전 구성 기준)` : `⚠ 음료 구성 확인 필요 — ${wish} · 임시 견적 없음(가격 기준 미정 — 담당자가 금액과 함께 안내하기로 함)`;
  } else if (/변경 문의/.test(p.drinkChoice || '')) drinkWarn = '⚠ 음료 구성 확인 필요 — 손님이 음료 변경을 문의함(아래 음료 구성 칸) · 견적은 기존 세트 기준';   // 모델이 '기본 구성(확정): … / 변경 문의: …'처럼 뒤에 붙여 쓰기도 함
  // 손님이 기본 메뉴판 밖의 추가 요청 메뉴(보드에만 있는 메뉴·출장뷔페)를 말했으면 담당자가 바로 알게 표시(사용자 결정 12-01)
  const xSaid = inqT ? [] : extrasSaid((await getMenuData()).extras, ctx.userTexts);
  if (xSaid.length) { tags.push('추가 요청 메뉴 — 담당자 확인'); warnTop.push(`⚠ 추가 요청 메뉴 문의: ${xSaid.join(', ')} — 기본 메뉴판 밖이라 챗봇은 금액을 안내하지 않음, 가능 여부·금액 담당자 확인`); }
  if (/최소 금액 미달/.test(quote)) tags.push('최소 금액 미달');
  const allText = Object.values(p).filter((v) => typeof v === 'string').join(' ');
  // 사무실 답(11-20 질문 9): "그냥 전화 주세요" 손님은 정보와 함께 담당자에게 → 상태 줄에 표시
  // 모델이 메모를 "전화 연락을 원함"·"손님이 전화 요청"처럼 여러 모양으로 써서 단어 조합으로 봄(11-23 시험에서 두 번 빠짐)
  const callNote = String(p.note || '');
  if (p.callTime || (/전화|통화/.test(callNote) && /원|요청|연락|부탁|주세요|희망/.test(callNote))) tags.push('전화 요청');
  const warn = [...warnTop];
  if (drinkWarn) warn.push(drinkWarn);
  if (/개인정보\s*삭제|삭제\s*요청|번호\s*(지워|삭제)/.test(p.note || '')) warn.push('⚠ 개인정보 삭제 요청 — 연락 전 처리 여부 확인');
  if (/본인 번호 아님/.test(p.note || '')) warn.push('⚠ 본인 번호 아님(손님 말) — 이 번호로 연락해도 되는지 확인');
  if (!p.phone && p.email) tags.push('이메일만');
  if (/^\s*0(2|[3-6]\d)/.test(p.phone || '')) tags.push('회사 유선(문자 불가)');
  if (/손님 글·확인 안 됨/.test(allText)) warn.push('⚠ 손님이 쓴 링크·머리글 포함 — 내용 확인');
  if (ctx.dateNote) warn.push('⚠ 행사 날짜 연도 확인');
  if (/계산기 결과 없음/.test(quote)) warn.push('⚠ 계산기로 계산하지 않은 금액 — 견적 다시 계산');
  else if (/견적 확인 필요/.test(quote)) warn.push('⚠ 챗봇이 적은 금액과 계산 결과가 다름 — 견적 확인');
  // 추가 접수에서 견적이 바뀌었으면 이전 → 지금
  const lc = [...calcs].reverse().find((c) => c && c.status === 'ok');
  // 행사 지역을 몰라 출장비 없이 계산한 견적은 그렇다고 표시(출장비가 포함된 총액처럼 보이지 않게 — 이슈 #121)
  if (lc && lc.travelPending && quote) { quote += ' · 출장비 미포함(행사 지역 확인 전)'; warn.push('⚠ 출장비 미포함 — 행사 지역 확인 뒤 출장비 더해야 함'); }
  // 음식값이 60만 원보다 적어 모자란 금액을 더한 견적 → 담당자가 견적서에 같은 줄로 옮기게(대표 확정 11-25)
  if (lc && lc.costs && lc.costs.최소주문맞춤 > 0) tags.push(`최소 주문 금액 맞춤 +${won(lc.costs.최소주문맞춤)}원(음식값 ${won(lc.foodValue || 0)}원, 손님 동의)`);
  // 최소 주문 금액에 못 미쳤는데 손님이 맞춤/수량 늘리기를 고르기 전에 접수된 건 → 담당자가 첫 연락에서 물어보게(11-27)
  if (!lc) {
    const lastAny = calcs[calcs.length - 1];
    let short = lastAny && lastAny.status === 'below_minimum' && lastAny.short ? `${won(lastAny.short)}원` : '';
    if (!short && !calcs.length) {
      const bt = ctx.botTexts || [];
      for (let i = bt.length - 1; i >= 0; i--) {
        const t = String(bt[i] || '');
        if (/\*\*(합계|Total)/i.test(t)) break;
        const m = /최소 주문/.test(t) && t.match(/(\d[\d,]*\s?만?\s?원)\s*(?:이|가)?\s*모자라/);
        if (m) { short = m[1]; break; }
      }
    }
    if (short) tags.push(`최소 주문 금액 미달(${short} 모자람) · 손님 선택 전(맞춤/수량 늘리기)`);
  }
  const nowNums = lc ? [lc.subtotal] : null;
  const fmt = (ns) => (ns.length > 1 ? '약 ' : '') + ns.map(won).join('~') + '원';
  // 이번 견적이 앞서 보여 준 안 중 하나와 같으면 변경 아님(날짜만 고친 추가 접수 등)
  const sameAsShown = nowNums && lastSums.some((n) => fmt(n) === fmt(nowNums));
  const change = p.isUpdate && lastSum && nowNums && !sameAsShown ? `변경: 견적 ${lastSums.length > 1 ? '(앞서 비교한 안 중) ' : ''}${fmt(lastSum)} → ${fmt(nowNums)}` : '';
  if (change && !auto) tags[0] = isChange ? '변경 요청 · 견적 변경' : '견적 변경';
  // 견적서 칸 중 전기·출력물은 계산에 넣은 조건으로 고정 칸(손님이 말 안 했으면 확인 필요)
  const ci = (lc && lc._input) || {};
  // 이번 턴에 계산이 없으면(시간만 바꾼 변경 등): 전기는 손님의 최근 말, 현수막은 직전 유효 견적의 조건으로 이어 씀 — 빈 칸으로 되돌아가던 일(이슈 #113)
  const pw = inqT ? null : ctx.powerState || pc.power || (pcq ? 'calc' : null);   // 케이터링이 아닌 문의는 전기를 상담 칸(slots)으로만. 직전 견적이 전기 확인 없이 계산됐으면 그 기준(5차 검수: 할인 추가 정보에 전기 줄 없음)
  // 손님이 발전기를 직접 준비하면 '없음(손님 발전기 — 대여료 없음)'(사용자 결정 12-01)
  const OWN_GEN = '없음(손님이 발전기 직접 준비 — 대여료 없음)';
  const power = !lc ? (pw === 'yes' ? '있음' : pw === 'no' ? (ctx.ownGenSaid ? OWN_GEN : '없음(자가발전기 포함)') : pw === 'unknown' ? '확인 필요(손님 미정)' : pw === 'calc' ? '확인 필요(있다고 보고 계산)' : '')
    : lc.ownGenerator ? OWN_GEN : ci.powerAvailable === false || (lc.costs && lc.costs.자가발전기 > 0) ? '없음(자가발전기 포함)' : ci.powerAvailable === true ? '있음' : '확인 필요(있다고 보고 계산)';
  const sideCost = lc ? Number((lc.costs || {}).좌우현수막) || 0 : 0;
  // 현수막 표시(12-01 정책): 상단·중앙은 서비스, 좌·우는 요청이 없으면 기본 디자인, 행사 문구로 따로 제작하면 1장당 과금 — '상단·중앙만'은 좌·우가 없는 것처럼 읽혀 바꿈(3차 검수 #113)
  const sideLabel = (arr) => (arr.length === 1 ? `${arr[0]}측 따로 제작 · ${arr[0] === '좌' ? '우' : '좌'}측 기본 디자인` : '좌·우 따로 제작');
  const BASIC_SIDES = '상단·중앙 서비스 · 좌·우 기본 디자인';
  // 계산 없는 턴에 손님이 "좌우는 기본으로" 같이 정했으면 그 값(테스터 G13-B1·G14-BNPH: 알림 빈 칸에 '출력물(현수막)'이 남음)
  const sidesNow = !lc && ctx.sidesSaid !== undefined ? ctx.sidesSaid : pc.sides;
  // 계산 없는 턴이고 좌·우를 정한 적이 없어도 직전 유효 견적이 있으면 그 견적의 표시(확인 필요)를 이어 씀 — 시간 미정 변경·할인 문의 알림에 현수막 줄이 빠지던 일(5차 검수 #113)
  const banner = !lc ? (Array.isArray(sidesNow) ? (sidesNow.length ? `상단·중앙 서비스 · ${sideLabel(sidesNow)}` : BASIC_SIDES) : pcq ? '확인 필요(상단·중앙 서비스 · 좌·우 기본 디자인 예정)' : '') : Array.isArray(ci.sideBanners) ? (ci.sideBanners.length ? `상단·중앙 서비스 · ${sideLabel(ci.sideBanners)}${sideCost ? `(${ci.sideBanners.length * (lc.trucks || 1)}장 ${sideCost.toLocaleString('ko-KR')}원)` : ''}` : BASIC_SIDES) : '확인 필요(상단·중앙 서비스 · 좌·우 기본 디자인 예정)';
  // 행사 장소와 상세 주소 구분(5차 검수 #121): 손님이 말하지 않은 도로명·번지가 든 주소는 지어낸 것으로 보고 뺌, 학교·건물 이름만이면 상세 주소는 아직 확인 전
  const DETAIL = /\S+(?:로|길)\s?\d+(?:-\d+)?|\d+\s?-\s?\d+|\d+\s?번지|\d+\s?(?:동|호)(?=\s|$)/g;
  if (p.address && !inqT) {
    const said = (ctx.userTexts || []).join(' ').replace(/\s/g, '');
    const toks = String(p.address).match(DETAIL) || [];
    if (toks.some((t) => !said.includes(t.replace(/\s/g, '')))) { p.address = ''; warn.push('⚠ 챗봇이 적은 상세 주소가 손님 말에 없어 뺌 — 상세 주소 확인'); }
  }
  const venueOnly = !!p.address && !inqT && !String(p.address).match(DETAIL);
  // 실내 행사·배치 조건(이슈 #134·#136): 담당자가 진행 가능 여부와 현장 조건을 확인하게 표시(챗봇은 확약하지 않음)
  const uAll = (ctx.userTexts || []).join(' ');
  if (!inqT && INDOOR_SAID.test(uAll)) warn.push(`⚠ 실내 행사 — 진행 가능 여부 담당자 확인 · 실내부스 세팅 비용은 ${(() => { const m = [...uAll.matchAll(new RegExp(BOOTH_N, 'g'))].pop(); return m ? Number(m[1]) : 1; })()}회 기준으로 반영(부스 수·여러 날 적용 단위 확인) · 확인할 것: ${INDOOR_CHECK.join(' / ')}`);
  if (!inqT && (SLOPE_SAID.test(uAll) || ENTRY_SAID.test(uAll))) warn.push(`⚠ 배치 조건 언급(${[SLOPE_SAID.test(uAll) && '경사', ENTRY_SAID.test(uAll) && '진입 높이·지하'].filter(Boolean).join('·')}) — 현장 확인 필요(${TRUCK_SPEC})`);
  const missing = [];
  if (!p.company) missing.push('행사명·회사');
  if (!p.email) missing.push('이메일');
  if (!p.eventDate && !p.datetime) missing.push('날짜');
  if (!p.serveTime) missing.push('시간');
  if (!p.address || venueOnly) missing.push(lc && lc.travelPending ? '주소(출장비 지역)' : venueOnly ? '상세 주소' : '주소');
  if (!p.payMethod) missing.push('결제방식');
  if (!p.menu && !lc) missing.push('메뉴·인분');
  if (!power || power.startsWith('확인')) missing.push('전기');
  if (!banner || banner.startsWith('확인')) missing.push('출력물(현수막)');
  if (drinkWarn) missing.push('음료 구성');
  if (!inqT) missing.push('배치 공간(경사·진입 높이)');   // 챗봇이 확인하지 않는 현장 조건 — 담당자 확인(이슈 #136)
  if (inqT) { missing.length = 0; missing.push(...inquiry.missingSlots(inqT, p.inquirySlots)); }

  const lines = [
    p.isUpdate ? `[푸드트럭하우스 챗봇 상담 · ${isChange || change ? '변경 요청' : '추가 정보'}${nth ? ` ${nth}차` : ''}${inqT ? ` · ${inquiry.LABEL[inqT]}` : ''}]` : `[푸드트럭하우스 챗봇 상담 신청${inqT ? ` · ${inquiry.LABEL[inqT]}` : ''}]`,
    `상태: ${tags.join(' · ')}`,
    ...(inqT ? [`문의 유형: ${inquiry.LABEL[inqT]} — 케이터링 견적 아님(챗봇은 가격을 안내하지 않음)`] : []),
    ...(isChange ? [`바뀐 내용: ${p.changes}`, '※ 앞서 접수된 상담 건의 변경 요청(새 상담 아님) — 같은 연락처의 최초 접수와 함께 확인'] : []),
    ...warn,
    ...(change ? [change] : []),
    ...(missing.length ? [`${inqT ? '확인 안 된 정보' : '견적서 빈 칸'}: ${missing.join(', ')}`] : []),
    `담당자/회사: ${who || '-'}`,
    `연락처: ${p.phone || '-'}`,
  ];
  if (p.email) lines.push(`이메일: ${p.email}`);
  if (inqT) lines.push(...inquiry.slotLines(inqT, p.inquirySlots));
  if (when) lines.push(`날짜·시간: ${when}${ctx.dateNote || ''}`);
  if (p.address) lines.push(venueOnly ? `장소: ${p.address} (상세 주소 확인 전)` : `주소: ${p.address}`);
  if (p.callTime) lines.push(`손님이 말한 통화 시간: ${p.callTime}`);
  if (p.payMethod) lines.push(`결제: ${p.payMethod}`);
  if (p.region) lines.push(`지역: ${p.region}`);
  if (p.menu) lines.push(`메뉴/인분: ${p.menu}`);
  if (p.drinkChoice) lines.push(`음료 구성: ${p.drinkChoice}`);
  // 이번 요청에 계산이 없으면(견적 다음 턴에 접수) 앞서 보여 준 답의 "차량 N대"로
  const prevTrucks = Number(((ctx.botTexts || []).join('\n').match(/차량\s?(\d)대/g) || []).map((s) => s.replace(/\D/g, '')).pop() || 1);
  const trucks = lc ? lc.trucks || 1 : prevTrucks;
  if (trucks > 1) lines.push(`차량: ${trucks}대 기준 계산(출장비 ${trucks}대분)`);
  // 일반 견적은 차량 1대 기준(이슈 #83). 규모가 큰 견적은 증차 여부를, 차량 1대 매출 기준에 든 견적은 할인 여부를 담당자가 확인하게 표시
  if (lc && trucks === 1 && lc.large) lines.push('차량: 1대 기준 계산 — 증차 필요 여부 운영 확인');
  if (lc && lc.discountable) lines.push('할인: 검토 대상(차량 1대 매출 기준) — 손님에게는 "담당자가 확인해 안내"라고만 함, 약속 안 함');
  if (power) lines.push(`전기: ${power}`);
  if (banner) lines.push(`현수막: ${banner}`);
  if (quote) lines.push(`견적: ${quote}`);
  // 견적 명세(계산기 결과 — 이번 계산, 없으면 직전 유효 견적): 모든 접수 경로가 같은 모양(5차 검수 #113: 자동 수량 변경 알림에 X배너 2개 40,000원이 빠짐)
  if (!inqT && (lc || pcq)) lines.push(`견적 명세${lc ? '' : '(직전 견적 기준)'}:`, ...quoteSpec(lc || pcq));
  // 연락처 카드로 들어온 접수: 손님이 무엇을 봤고 무엇을 안내받았는지(첫 통화에서 "어디까지 보셨어요?"를 묻지 않게 — 페르소나 시험 11-24)
  // 숫자로: 건너뛴 손님이 처음 본 대략 금액 → 이번에 본 항목별 금액(부가세 별도). 카드 없이 번호를 준 접수에도 같은 줄(경로마다 문자 모양이 다르지 않게)
  const cf = ctx.card || {};
  if (inqT && !p.isUpdate) lines.push('안내한 것: 담당자가 검토 후 연락(가격·차량 배정은 약속 안 함)');
  if (!inqT && !p.isUpdate && !auto) {
    const roughs = [...(ctx.botTexts || []).join('\n').matchAll(/대략\s*\**\s*(\d[\d,]*)만/g)];
    const rough = roughs.length ? `연락처 전 대략 ${roughs[roughs.length - 1][1]}만 원 → ` : '';
    const seen = nowNums ? `항목별 ${fmt(nowNums)}` : lastSum ? `항목별 ${fmt(lastSum)}` : '아직 금액 안 봄';
    lines.push(`손님이 본 금액: ${rough}${seen} (부가세 별도)`);
    lines.push(`안내한 것: ${!p.phone && p.email ? '견적서는 메일로 보내 드린다고 함(전화번호 없음)' : '담당자가 견적서 보내고 확인 연락'}${cf.shown ? ' · 연락처 카드로 받음' : ''} (할인·차량 확보는 약속 안 함)`);
  }
  const norm = (s) => String(s).replace(/\s/g, '').replace(/\d{4}-/g, '');   // 연도 보정으로 연도만 달라진 건 같은 글로 봄
  if (p.datetime && (!when || norm(p.datetime) !== norm(when))) lines.push(`일정: ${p.datetime}`);   // 날짜·시간 줄과 같은 글일 때만 생략(여러 날 일정 등은 남김)
  if (p.note) lines.push(`문의: ${p.note}`);
  if (ctx.sessionId) lines.push(`상담 번호: ${String(ctx.sessionId).slice(0, 8)}`);   // 최초 접수와 변경 요청·추가 정보를 같은 건으로 묶어 보게(같은 대화면 같은 번호)

  // 정규화된 상담 상태(서버가 정리한 값 — 모델 글 그대로가 아님): 마지막으로 '전달에 성공한' 상태와 칸별로 같으면 추가 정보·변경 알림을 다시 보내지 않음(PR #126 코드 검수)
  // 이번 접수에 없는 칸(계산 없는 턴의 메뉴·금액 등)은 직전 전달 상태의 값으로 봄. 문의·바뀐 내용은 글 대신 주제 낱말로(할인 문의처럼 새 주제가 생기면 보냄)
  const snap = leadSnapshot({ p, lc, inqT, when, power, banner, xSaid });
  const prevSnap = ctx.prevSnap || null;
  if (prevSnap) for (const k of Object.keys(snap)) if (!snap[k] && prevSnap[k]) snap[k] = prevSnap[k];
  if (p.isUpdate && prevSnap && Object.keys(snap).every((k) => (snap[k] || '') === (prevSnap[k] || ''))) {
    // 앞서 '실제로 전달된' 상태와 같음(전달 실패한 상태는 남기지 않으므로 실패 뒤 재전송은 막히지 않음)
    return { status: 'submitted', message: '담당자에게 이미 같은 내용이 전달돼 있어요.', delivery: { alert: 'ok', sheet: 'skip', channel: 'already' }, fields: null, snap: prevSnap, sameAsSent: true };
  }

  const res = await sendLeadAlert(lines.join('\n'));

  // 구글시트에도 영구 기록(문자를 놓쳐도 리드를 잃지 않기 위함). 시트 칸은 Apps Script에 고정돼 있어 음료 구성은 note에 붙임
  const sheet = await logLead({
    source: '대화형챗봇',
    contactName: sheetSafe(p.contactName),
    phone: sheetSafe(p.phone || (p.email ? `이메일 ${p.email}` : '')),
    region: sheetSafe(p.region),
    menu: sheetSafe(p.menu),
    quote: sheetSafe(quote),
    datetime: sheetSafe(when ? when + (ctx.dateNote || '') : p.datetime),
    note: sheetSafe([inqT && `[${inquiry.LABEL[inqT]} 문의] ${inquiry.slotLines(inqT, p.inquirySlots).join(' · ')}`, drinkWarn && '[음료 구성 확인 필요]', xSaid.length && `[추가 요청 메뉴] ${xSaid.join(', ')}`, isChange && `[변경 요청${nth ? ` ${nth}차` : ''}] ${p.changes}`, p.note, p.drinkChoice && `음료 구성: ${p.drinkChoice}`].filter(Boolean).join(' / ')),
  });
  const delivery = { alert: res.ok ? 'ok' : 'fail', channel: res.channel || (res.ok ? 'sms' : undefined), sheet: sheet.ok ? 'ok' : sheet.skipped ? 'skip' : 'fail' };
  if (delivery.sheet === 'fail') console.warn('sheet log failed:', sheet.status || sheet.error || 'error');
  // 문자·슬랙이 안 나가면 담당자가 접수를 모름 → 장애 채널로 바로 알림(손님 이름·번호는 빼고). 시트 기록 결과도 같이 적음
  if (!res.ok) await alertFailure('sms', { where: '챗봇 접수', reason: `${res.reason || '-'} / 구글 시트 기록: ${delivery.sheet === 'ok' ? '됨' : delivery.sheet === 'skip' ? '설정 없음' : '실패'}`, sessionId: ctx.sessionId, summary: [p.menu, p.region, isChange ? '변경 요청' : p.isUpdate ? '추가 정보' : '신규'].filter(Boolean).join(' · ') });

  // 값의 출처 구분(보드 상담 기록 meta에만 덧붙임 — 기존 칸은 그대로): 손님이 말한 값 / 계산기가 낸 값 / 챗봇이 기본으로 둔 값 / 담당자가 확인할 것
  const said = {};
  ['contactName', 'company', 'contactPerson', 'phone', 'email', 'eventDate', 'serveTime', 'address', 'region', 'menu', 'payMethod', 'callTime'].forEach((k) => { if (p[k] && p[k] !== '미기재' && !auto) said[k] = p[k]; });
  if (p.drinkChoice && !/^기본 구성\(임시\)/.test(p.drinkChoice)) said.drinkChoice = p.drinkChoice;
  const assumed = [];
  if (power.startsWith('확인')) assumed.push('전기 220V 연결 가능');
  if (banner.startsWith('확인')) assumed.push('현수막 좌·우 기본 디자인');
  if (/^기본 구성\(임시\)/.test(p.drinkChoice || '')) assumed.push('음료 기본 구성');
  if (lc && (lc.serveHoursDefault !== undefined ? lc.serveHoursDefault : !ci.serviceHours)) assumed.push('배식 3시간');
  const lastAnyCalc = calcs[calcs.length - 1];
  const computed = lc ? { subtotal: lc.subtotal, foodValue: lc.foodValue, travel: (lc.costs || {}).출장비, topUp: (lc.costs || {}).최소주문맞춤, trucks: lc.trucks || 1 }
    : lastAnyCalc && lastAnyCalc.status === 'below_minimum' ? { status: 'below_minimum', minimum: lastAnyCalc.minimum, short: lastAnyCalc.short } : null;
  const fields = { said, computed, assumed, needsCheck: missing };

  // 모델에게: 알림이 갔을 때만 "전달됨". 알림이 실패했으면 "접수됨(담당자 확인 예정)"까지만 말하게
  return res.ok
    ? { status: 'submitted', message: '담당자에게 상담 신청이 전달되었습니다.', delivery, fields, snap }
    : { status: 'received', message: '상담 신청이 접수되었습니다. (담당자 확인 예정) [봇에게] "담당자에게 전달됐다"·"몇 분 안에 연락드린다"고 하지 말고, "접수됐고 담당자가 확인 후 연락드린다"고만 말하세요.', delivery, fields };   // 전달 실패: 상태를 남기지 않음 — 다음에 같은 내용이 와도 다시 보냄(PR #126 코드 검수)
}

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

// 커피 세트(2·4·7종) 견적에서 음료 구성을 묻는 답 → { kind:'drinks', count, defaults, options }
function drinkPicker(reply) {
  const t = String(reply || '');
  if (!/음료는 기본 구성|바꾸고 싶은 음료|원하시는 음료로|음료를 골라|음료 구성/.test(t) || !/\?|말씀해 주세요|정하셔도/.test(t)) return null;
  const m = t.match(/\(커피음료\s*(7)종\)[^\n]*\n\s*└\s*([^\n]+)/);   // 베이직(7종)만 — 2종은 변경 불가, 4종은 담당자 확인(사용자 결정 11-27)
  if (!m) return null;
  const count = Number(m[1]);
  const base = (x) => x.replace(/\(아이스\)/g, '').trim();
  const line = m[2].includes('기본') ? m[2].split(/기본[:：]?/).pop() : m[2];   // "15종 중 7가지 선택 (기본: …)" → 기본 뒤만
  const defaults = line.replace(/[()*]/g, ' ').split(/[·,/]/).map((x) => x.trim()).filter((x) => x && x.length <= 14)
    .map((x) => (base(x) === '아이스티' ? '복숭아아이스티' : x))   // 아이스티는 복숭아 하나뿐이라 합침(레몬 등이 생기면 따로 구분)
    .map((x) => CLASSIC_DRINKS.find((c) => base(c) === base(x)) || x);   // "아샷추" → 목록 이름 "아샷추(아이스)"
  const options = [...new Set([...defaults, ...CLASSIC_DRINKS])];
  return { kind: 'drinks', count, defaults: defaults.slice(0, count), options };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'POST only' });
  }
  try {
    const { messages: rawMessages, sessionId, page } = req.body || {};
    if (!Array.isArray(rawMessages)) {
      return res.status(400).json({ error: 'messages 배열이 필요합니다.' });
    }
    // 손님 화면이 보내는 건 글자 대화뿐 — 그 외 모양은 버리고, 너무 긴 말은 자름
    const messages = rawMessages
      .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .slice(-MAX_MESSAGES)
      .map(m => ({ role: m.role, content: m.role === 'user' && m.content.length > MAX_USER_CHARS
        ? m.content.slice(0, MAX_USER_CHARS) + '\n\n(손님 말이 너무 길어 뒷부분이 잘렸어요. 놓친 내용이 있을 수 있으니 필요한 건 다시 여쭤보세요.)'   // 잘린 걸 챗봇이 알게
        : m.content.slice(0, m.role === 'user' ? MAX_USER_CHARS : MAX_BOT_CHARS) }));
    while (messages.length && messages[0].role !== 'user') messages.shift();
    if (!messages.length) return res.status(400).json({ error: '메시지가 비어 있어요.' });

    // 호출 횟수 제한 — 걸리면 AI를 부르지 않고 안내만 (손님 화면엔 보통 답처럼 보임)
    const rate = await checkRate('chat', req);
    if (!rate.ok) return res.status(200).json({ reply: limitMessage(rate.why), limited: rate.why });
    const lastSaysPhone = /010[-\s.]?\d{4}[-\s.]?\d{4}|01[16789][-\s.]?\d{3,4}[-\s.]?\d{4}/.test(messages[messages.length - 1].content) || EMAIL_RE.test(messages[messages.length - 1].content);   // 연락처를 남기는 말은 길어도 받아서 접수
    if (messages.filter(m => m.role === 'user').length > MAX_USER_TURNS && !lastSaysPhone) {
      return res.status(200).json({ reply: '대화가 길어져서 여기부터는 담당자가 직접 도와드리는 게 정확해요. 대표번호 1877-6901로 전화 주시거나, 성함과 연락처를 남겨 주시면 담당자가 연락드릴게요. 새로 상담하시려면 위의 ↺ 새로 시작을 눌러 주세요.', limited: 'turns' });
    }

    const convo = [...messages];
    const lastUser = [...messages].reverse().find(m => m && m.role === 'user' && typeof m.content === 'string');
    const requestTime = Date.now();
    const urgentDays = urgentEventDays(lastUser && lastUser.content, requestTime);
    const urgentNote = urgentDays === null ? [] : [{ type: 'text', text: URGENT_EVENT_PROMPT }];
    const meta = { tools: [] };   // 이번 답에서 쓴 도구 요약 → 대화 기록에 같이 남김
    const usage = { model: MODEL, calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };   // 이번 답에 쓴 토큰(여러 번 부르면 합산)
    const menuData = await getMenuData();
    const menuText = menuPromptText(menuData);   // 보드 견적 메뉴판 → 챗봇이 아는 메뉴·가격
    // 커피 세트 4종 중 지금 메뉴판(보드 견적 메뉴판의 '사용' 항목)에 없는 것이 있으면 모델에게 알림 — 없는 세트를 소개하거나 "가격이 없다"고 말하던 일(12-01: 실속세트가 보드에서 꺼져 있었음)
    // 가격·구성은 메뉴판에서만 읽는다(코드에 가격을 적지 않음). 메뉴판에 다시 켜지면 이 안내는 저절로 사라짐
    const SET_KEYS = [['실속', '실속세트(2종)'], ['간편', '간편세트(4종)'], ['베이직', '베이직세트(7종)'], ['클래식', '클래식세트(15종)']];
    const setsOff = SET_KEYS.filter(([k]) => !(menuData.menus || []).some((m) => new RegExp('^' + k + '세트').test(m.name))).map(([, l]) => l);
    const setsOn = SET_KEYS.filter(([k]) => (menuData.menus || []).some((m) => new RegExp('^' + k + '세트').test(m.name))).map(([, l]) => l);
    const setNote = setsOff.length ? [{ type: 'text', text: `[봇에게] 지금 메뉴판에 있는 커피 세트는 ${setsOn.join(' · ') || '없음'}뿐이에요. ${setsOff.join(' · ')}는 지금 메뉴판에 없으니 세트를 소개할 때 넣지 말고, 손님이 그 세트를 원하면 "${setsOff[0].replace(/\(.*$/, '')}는 지금 진행 여부를 담당자가 확인해서 안내드려요"라고 답한 뒤 메뉴판에 있는 세트로 견적을 이어 가세요. "가격이 없다"·"메뉴판에 없다"는 말은 손님에게 쓰지 않습니다.` }] : [];
    if (setsOff.length) meta.setsOff = setsOff;

    const preTexts = [];   // 도구를 부르기 전에 쓴 글(예: "네, 카드 결제 가능해요!") — 예전엔 마지막 답만 보내서 이 글이 빠졌음
    const calcs = [];   // 이번 요청에서 돌린 calculate_quote 결과(차례대로)
    const askedNow = [];   // 이번 답에서 서버가 손님에게 물으라고 한 행사 조건(상태로 돌려줌)
    let leadKind = null;   // 이번 요청에서 접수했으면 'new'(새 접수) / 'update'(추가 정보)
    // 글자가 있는 가장 최근 손님 말이 외국어(영어·일본어·중국어 등)면 외국어 손님("300"처럼 숫자만 있는 말은 건너뜀)
    // 장소 안내·접수 표시 줄은 정해 둔 영어 문구를 씀(일본어·중국어 문구는 따로 없어 영어로)
    // 메뉴명·이름·지명만 한글로 섞어 쓰는 외국 손님이 있어 "한글이 없을 때만"이 아니라 양으로 판단:
    // 일본어 가나가 한 글자라도 있으면 외국어 / 아니면 한자 수 + 영문자 수÷2(한글 1글자≈영문 2글자) ≥ 한글 수이면 외국어
    const FOREIGN = /[A-Za-z]{2,}|[぀-ヿ一-鿿]/;
    // 이메일 주소의 영문자는 언어 판단에서 뺌(연락처 카드로 이메일만 남긴 한국 손님에게 영어 안내가 나가던 일)
    const langText = (s) => String(s).replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ' ');
    const lastWords = [...messages].reverse().map((m) => ({ role: m.role, content: langText(m.content) })).find((m) => m.role === 'user' && (/[가-힣]/.test(m.content) || FOREIGN.test(m.content)));
    const count = (s, re) => (String(s).match(re) || []).length;
    const english = !!lastWords && FOREIGN.test(lastWords.content) && (/[぀-ヿ]/.test(lastWords.content)
      || count(lastWords.content, /[一-鿿]/g) + count(lastWords.content, /[A-Za-z]/g) / 2 >= count(lastWords.content, /[가-힣]/g));
    // 이 대화에서 현수막 위치를 이미 물었으면(앞선 챗봇 답에 그 질문) 계산기의 "현수막 한 번 물어보세요" 안내를 빼고 넘김 — 매번 다시 묻던 일
    const askedBanner = messages.some((m) => m.role === 'assistant' && /좌·우 옆면|X배너에도/.test(m.content));
    let leadSent = messages.some((m) => m.role === 'assistant' && endsWithLeadMark(m.content));   // 이미 접수한 대화면 다음 접수는 '추가 정보'로
    const leadBefore = leadSent;   // 이번 요청 전에 이미 접수된 대화인지(견적 변경 자동 전달 판단용)
    // 가장 최근 접수가 기록에만 남고 담당자 알림은 실패했으면 이번 턴에 다시 전달(테스터 G18: 실패 뒤 같은 말을 다시 보내도 알림 0)
    const lastMarked = [...messages].reverse().find((m) => m.role === 'assistant' && endsWithLeadMark(m.content));
    const alertPending = !!lastMarked && !endsWithSentMark(lastMarked.content);
    // 알림이 한 번도 안 갔으면 다시 보낼 때도 '신규 상담 신청'으로(담당자는 아직 이 손님을 모름)
    const retryAsNew = alertPending && !messages.some((m) => m.role === 'assistant' && endsWithSentMark(m.content));
    // 이미 접수한 대화면 모델에게도 알림(앞 턴의 도구 호출은 모델에 가지 않아 "접수 안 됐다"고 단정하던 일)
    const leadNote = alertPending ? [{ type: 'text', text: '[봇에게] 이 대화의 앞선 접수는 상담 기록에는 남았지만 담당자 알림 전달에 실패했어요. 이번 답에서 지금까지 받은 내용 전부(연락처·메뉴·수량·날짜·장소·시간·전기 등)를 담아 submit_lead를 다시 부르세요. 손님에게 실패·재전송 사정을 길게 말하지 말고, 접수 표시 줄은 서버가 붙입니다. 내부 도구 이름은 말하지 않습니다.' }] : leadSent ? [{ type: 'text', text: '[봇에게] 이 대화에서는 이미 상담 접수가 됐어요(담당자에게 전달됨). 손님이 접수 여부를 물으면 "네, 접수돼 있어요"라고 답하고, 정보를 보태면 submit_lead로 추가하세요. 손님이 이미 말한 시간·날짜·장소·메뉴·수량을 바꾸면 submit_lead(isUpdate:true)에 바뀐 값 전부와 changes("무엇: 이전 → 변경")를 담아 다시 전달하고, "변경 요청을 담당자에게 전달했어요. 담당자가 확인 후 연락드려요"라고만 답하세요 — "변경됐어요"·"변경 가능해요"처럼 확정된 것처럼 말하지 않습니다(그 시간에 차량이 되는지는 담당자가 확인). 내부 도구 이름은 말하지 않습니다.' }] : [];
    const resent = leadSent && alreadyDelivered(messages);   // 같은 말을 다시 보냄 — 이미 전달된 내용이라 알림을 또 보내지 않음
    // 앞서 견적에 쓴 지역(출장비 줄)을 알려 줌 — 메뉴를 바꾸면 이미 받은 지역을 다시 묻던 일(운영 시험 11-23: 커피 → 핫도그로 바꾸자 "수원"을 다시 물음)
    const regionHits = [...messages.filter((m) => m.role === 'assistant').map((m) => String(m.content || '')).join('\n')
      .matchAll(/(?:출장비|Travel fee)\s?\(([^),]+)/gi)].map((m) => m[1].trim());
    const knownRegion = regionHits.length ? regionHits[regionHits.length - 1] : '';
    const regionNote = knownRegion ? [{ type: 'text', text: `[봇에게] 이 대화에서 이미 받은 행사 지역: ${knownRegion} — 메뉴·인분을 바꿔도 지역은 다시 묻지 말고 이 지역으로 계산하세요(손님이 지역을 바꾸면 그때만 새 지역).` }] : [];
    // 앞선 견적이 행사 지역 없이(출장비 빠짐) 계산됐으면: 손님이 지역·장소를 알려 준 턴에는 수량이 같아도 다시 계산하게(이슈 #121: 강남대학교를 알려 줘도 출장비가 안 붙던 일)
    const noRegionBefore = !!(inquiry.cleanState(req.body && req.body.state).cond || {}).noRegion
      || (!(req.body && req.body.state) && messages.some((m) => m.role === 'assistant' && /출장비는 행사 지역을 알려 주시면/.test(String(m.content || ''))));
    const travelNote = noRegionBefore ? [{ type: 'text', text: '[봇에게] 앞선 견적은 행사 지역 없이 계산돼 출장비가 빠져 있어요. 이번 말에 행사 장소·지역이 있으면 메뉴·수량이 같아도 그 지역을 region에 넣어 calculate_quote를 다시 부르고 출장비가 들어간 견적으로 답하세요(접수된 대화면 바뀐 견적을 submit_lead로 전달). 학교·건물·행사장 이름만 있어도 그 이름을 region에 그대로 넣어 먼저 계산하세요(출장비 권역은 계산기가 정함). 계산 결과에 출장비가 없을 때만(권역을 못 정함) 시·구를 물어보세요 — 지역을 직접 추측해 바꿔 넣지 마세요.' }] : [];
    // 연락처 카드: 연락처(번호·이메일)를 받기 전에는 금액을 주지 않음(ask), 손님이 카드를 건너뛰었으면 대략 금액만(range)
    const userAll = messages.filter((m) => m.role === 'user').map((m) => m.content).join(' ');
    // 실내 행사·차량 배치 조건(이슈 #134·#136): 손님 말에서 실내 진행·경사·진입 높이 이야기를 찾아 모델에게 확인할 것을 알리고, 실내면 실내부스 비용을 계산에 넣음
    const indoorSaid = INDOOR_SAID.test(userAll);
    const boothRefused = /부스\s?(는|은)?\s?(빼|필요\s?없|안\s?(해|할|써)|없이)|트럭\s?(에서|으로)\s?(바로\s?)?(배식|판매)|밖에서\s?(배식|진행)/.test(userAll);
    const boothQty = (() => { const m = [...userAll.matchAll(new RegExp(BOOTH_N, 'g'))].pop(); const n = m ? Number(m[1]) : 1; return n >= 1 && n <= 20 ? n : 1; })();
    const prevBooth = ((inquiry.cleanState(req.body && req.body.state).cond || {}).extras || []).find((e) => /부스/.test(String(e.name || '')));
    const boothChanged = indoorSaid && !boothRefused && BOOTH_N.test(String((messages.filter((m) => m.role === 'user').pop() || {}).content || '')) && (!prevBooth || Number(prevBooth.qty) !== boothQty);
    const slopeSaid = SLOPE_SAID.test(userAll), entrySaid = ENTRY_SAID.test(userAll);
    const boothFee = ((await getMenuData()).fees || {}).booth;
    const siteNote = [
      ...(indoorSaid ? [{ type: 'text', text: `[봇에게] 손님 행사는 실내 진행이에요(이슈 #134). 견적은 실내부스 세팅 비용(메뉴판 실내부스 1회${boothFee ? ` ${Math.round(boothFee).toLocaleString('ko-KR')}원` : ''})을 넣어 계산합니다(extras에 실내부스 — 빠뜨려도 서버가 넣음).${boothChanged ? ` ★ 손님이 이번 말에서 부스 수를 ${boothQty}개로 정했어요 — 다른 조건은 그대로 두고 calculate_quote를 다시 불러(extras 실내부스 qty ${boothQty}) 바뀐 금액으로 답하세요(접수된 대화면 바뀐 견적을 submit_lead로 전달).` : ''} 부스가 여러 개거나 여러 날이면 비용 적용 단위는 담당자가 확인한다고 하세요. 아직 묻지 않았다면 아래를 한 번에 짧게 물어보세요: ${INDOOR_CHECK.join(' / ')}. 실내 진행 가능 여부·현장 안전은 확약하지 말고 담당자가 확인한다고 하세요. 실내 사례 사진은 준비돼 있지 않으니 보내거나 있다고 말하지 마세요.` }] : []),
      ...(slopeSaid || entrySaid ? [{ type: 'text', text: `[봇에게] 손님이 ${[slopeSaid && '경사', entrySaid && '진입 높이·지하'].filter(Boolean).join('·')} 이야기를 했어요(이슈 #136). 트럭 규격은 "${TRUCK_SPEC}(차종에 따라 다를 수 있어 담당자 확인)"로만 안내하고, 경사가 심한 곳은 배치가 어려울 수 있어 현장 확인이 필요하다고 하세요. 경사 각도·높이 기준이나 "가능해요" 같은 안전 확약은 만들지 마세요.` }] : []),
    ];
    // 손님이 전기를 모른다·미정이라고 했는지(그 뒤에 된다고 하지 않았으면) — 전기를 '가능'으로 확정해 기록·안내하지 않게(2차 실무 검수 TC-02)
    const allUserTexts0 = messages.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content);
    // 전기 상태는 손님이 전기에 대해 마지막으로 분명히 한 말 기준(가능 → 몰라요면 미정, 몰라요 → 가능하면 가능, 가능 → 없어요면 불가 — 리뷰 #107-1)
    // "전기 가능 여부는 확인 중"처럼 '가능 여부'는 가능으로 보지 않음
    let powerState = (() => {
      let st = null;
      for (const t of allUserTexts0) for (const sn of String(t).split(/(?<=[.?!])\s+|\n|,\s*(?=[^,]*전기)/)) {
        if (!/전기|220\s?V|콘센트|power|electric/i.test(sn)) continue;
        const s2 = sn.replace(/가능\s?(여부|한지|할지)/g, '');
        if (/몰라|모르|모름|미정|확인\s?(중|해\s?봐|해야|필요|안|전)|아직|not sure|don'?t know/i.test(s2)) st = 'unknown';
        else if (/없|안\s?(돼|되|들어|나와)|불가|못\s?(써|쓰)|no power|not available/i.test(s2)) st = 'no';
        else if (/가능|됩니다|돼요|되요|돼\b|있어요|있습니다|있음|쓸\s?수\s?있|ok|available/i.test(s2)) st = 'yes';
      }
      return st;
    })();
    // 배식 시간에 대해 손님이 마지막으로 한 말: 시각을 말함(given) / 모른다·미정(unknown) — 앞서 시각을 말했다가 나중에 미정이라고 하면 미정(PR #126 코드 검수)
    const timeState = (() => {
      let st = null;
      for (const t of allUserTexts0) for (const sn of String(t).split(/(?<=[.?!])\s+|\n|,\s*/)) {
        if (!/시간|시각|몇\s?시|\d\s?시|:\d{2}|오전|오후/.test(sn)) continue;
        if (/몰라|모르|모름|미정|아직|정해지지|안\s?정해|확인\s?(중|전)/.test(sn)) st = 'unknown';
        else if (/\d\s?시|:\d{2}|정오|자정/.test(sn)) st = 'given';
      }
      return st;
    })();
    // 손님이 발전기를 직접 준비한다고 했는지(가장 최근에 발전기를 말한 문장 기준 — 나중에 "발전기 빌려 주세요"면 취소)
    const ownGenSaid = (() => {
      let st = false;
      for (const t of allUserTexts0) for (const sn of String(t).split(/(?<=[.?!])\s+|\n/)) {
        if (!/발전기/.test(sn)) continue;
        if (/(저희|우리|자체|직접|회사|따로|가져|챙겨|준비할|준비해\s?(갈|올)|있어서|있어요|있습니다|보유)/.test(sn) && !/(빌려|대여|필요해요|넣어\s?주|추가해)/.test(sn)) st = true;
        else if (/(빌려|대여|넣어\s?주|추가해|필요해요)/.test(sn)) st = false;
      }
      return st;
    })();
    // 이번 손님 말이 좌·우 현수막을 정하는 말인지: 기본 디자인으로 두기 → [], 따로 제작 → ['좌','우'] 등, 아니면 undefined(계산 없는 턴의 알림·상태에 씀)
    const sidesSaid = (() => {
      const t = String((messages.filter((m) => m.role === 'user' && typeof m.content === 'string').pop() || {}).content || '');
      if (!/현수막|좌\s?·?\s?우|옆면|좌측|우측/.test(t)) return undefined;
      if (/기본|안\s?(해|만들|할)|필요\s?없|없어도|빼|취소|됐어요|괜찮/.test(t)) return [];
      if (/따로|제작|만들어|추가|넣어|해\s?주/.test(t)) return /좌\s?·?\s?우|양쪽|둘\s?다/.test(t) ? ['좌', '우'] : /좌/.test(t) ? ['좌'] : /우/.test(t) ? ['우'] : undefined;
      return undefined;
    })();
    // 행사 조건별로 손님이 "모른다·미정"이라고 답했는지(이슈 #121): 그 조건 말을 하며 모른다고 했거나, 바로 앞 질문에 "둘 다 몰라요"처럼 조건 말 없이 답한 경우
    // 물어본 사실만으로는 답한 것으로 보지 않음 — 메뉴만 말한 손님에게 첫 안내의 질문 목록 때문에 카드가 뜨던 일
    const condUnknown = (() => {
      const UNKNOWN = /몰라|모르|모름|미정|아직|정해지지|안\s?정해|못\s?정|확인\s?(중|해\s?봐|전|이\s?필요)|미확정/;
      const out = new Set();
      messages.forEach((m, i) => {
        if (m.role !== 'user' || typeof m.content !== 'string' || !UNKNOWN.test(m.content)) return;
        const prevBot = String(((messages.slice(0, i).reverse().find((x) => x.role === 'assistant')) || {}).content || '');
        for (const sn of m.content.split(/(?<=[.?!])\s+|\n|,\s*/)) {
          if (!UNKNOWN.test(sn)) continue;
          const named = Object.keys(COND_KW).filter((k) => COND_KW[k].test(sn.replace(/가능\s?(여부|한지|할지)/g, '')));
          if (named.length) named.forEach((k) => out.add(k));
          else Object.keys(COND_ASKED).forEach((k) => { if (COND_ASKED[k].test(prevBot)) out.add(k); });   // "둘 다 몰라요" — 바로 앞에서 물은 조건
        }
      });
      if (powerState === 'unknown') out.add('전기(220V) 연결 가능 여부');
      return out;
    })();
    // 전기를 따로 말한 적은 없지만 전기를 묻는 질문에 "둘 다 몰라"처럼 답했으면 전기도 미정(테스터 G14-TC03: '전기'라는 말이 없어 전기 '있음'으로 접수)
    if (!powerState && condUnknown.has('전기(220V) 연결 가능 여부')) powerState = 'unknown';
    const powerUnknownSaid = powerState === 'unknown';
    const allUserTexts = messages.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content);   // 접수 알림에서 손님이 원한 음료 구성을 찾는 데 씀
    const isCard = (m) => m.role === 'assistant' && (m.content.includes(CARD_LINE.ko) || m.content.includes(CARD_LINE.en));
    const cardShown = messages.some(isCard);
    // 직접 친 거절 말은 카드를 한 번 본 뒤에만 건너뛰기로 봄("금액만 알려 주세요"로 시작한 손님도 카드는 한 번 보게)
    const cardSkipped = messages.some((m, i) => m.role === 'user' && (SKIP_TEXT.test(m.content) || (SKIP_SAID.test(m.content) && messages.slice(0, i).some(isCard))));
    // 남의 번호로 말한 것(관리실·친구 번호 등)은 손님 연락처로 보지 않음(11-27) — src/inquiry/contact.js
    const own = ownContacts(messages);
    const hasContact = own.phones.length > 0 || own.emails.length > 0 || leadSent;
    const emailOnly = own.emails.length > 0 && !own.phones.length;
    const leadDeliveries = [];   // 이번 요청에서 보낸 접수들의 전달·기록 결과
    // 모델이 부른 접수(submit_lead)는 바로 보내지 않고 이번 요청 안에서 모아 합친 뒤, 답을 마칠 때 최종 내용으로 한 번만 보냄(PR #126 코드 검수)
    // — 첫 접수를 바로 보내고 뒤의 정정을 막으면 같은 요청에서 바로잡은 실제 조건(메뉴·날짜·시간·옵션)이 사라짐
    let leadDraft = null, leadDraftCtx = null, leadDraftCalls = 0, leadCapLevel;
    const queueLead = (input, ctxFn) => {
      leadDraftCalls++;
      if (!leadDraft) leadDraft = Object.assign({}, input);
      else for (const [k, v] of Object.entries(input)) {
        if (k === 'isUpdate' || v === undefined || v === null) continue;
        if (v === '' && !['serveTime', 'datetime'].includes(k)) continue;   // 빈 값은 앞 값을 지우지 않음(배식 시간은 '미정' 정정이라 지움)
        leadDraft[k] = v;   // 뒤에 부른 값이 정정한 값
      }
      leadDraftCtx = ctxFn;
    };
    const flushLead = async () => {
      if (!leadDraft) return null;
      const input = leadDraft, ctxFn = leadDraftCtx; leadDraft = null; leadDraftCtx = null;
      const full = await handleLead(input, Object.assign({ sessionId, userTexts: allUserTexts, prevCond: inquiry.cleanState(req.body && req.body.state).cond, powerState, ownGenSaid, sidesSaid, timeState,
        prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content }, ctxFn ? ctxFn() : {}));
      leadDeliveries.push(full.delivery); if (full.snap) meta.leadSnap = full.snap;
      meta.tools.push(Object.assign({ name: 'submit_lead', input, status: full.status, delivery: full.delivery, fields: full.fields }, leadCapLevel ? { capacity: leadCapLevel } : {}, leadDraftCalls > 1 ? { merged: leadDraftCalls } : {}, full.sameAsSent ? { sameAsSent: true } : {}));
      return full;
    };
    const LEAD_QUEUED = '[봇에게] 접수 내용을 받았어요. 이 답을 마치면 마지막 내용으로 담당자에게 한 번 전달돼요(같은 답에서 내용을 고치려면 submit_lead를 다시 부르면 그 값으로 바뀜). 손님에게는 "접수했어요"까지만 말하고, 전달 결과는 서버가 답 끝에 표시해요.';
    const gate = hasContact ? null : cardSkipped ? 'range' : 'ask';
    const quoteBefore = messages.some((m) => m.role === 'assistant' && /\*\*(합계|Total)/.test(m.content));
    // 카드 없이 번호를 먼저 준 손님도 앞 턴 계산이 유효(ok·wait)했으면 다시 계산해 금액을 보여 줌(테스터 G10-107-PWR: 번호를 줘도 금액 안 나오고 알림 '아직 금액 안 봄')
    const prevQuote = inquiry.cleanState(req.body && req.body.state).quote;
    const cardNote = hasContact && (cardShown || cardSkipped || prevQuote === 'ok' || prevQuote === 'wait') && !quoteBefore && !leadSent
      ? [{ type: 'text', text: '[봇에게] 손님이 견적서 받을 곳(연락처)을 남겼어요. calculate_quote로 앞서 받은 조건을 다시 계산해 항목별 견적을 보여 주고, 같은 답에서 submit_lead로 접수하세요(이메일만 받았으면 phone은 비우고 email에).' }] : [];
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
          ? 'Sorry, we cannot run an event below the minimum order (food total of 600,000 KRW, VAT and travel fee separate). You can either add the shortfall as a "minimum order adjustment" or increase the menu/quantity — tell me which and I will continue the quote right away.'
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
    // ── 문의 유형(이슈 #80): 화면이 돌려준 상태가 있으면 유지, 목적이 바뀌는 말이 있거나 처음이면 분류 호출 1회. 케이터링이 아닐 단서가 전혀 없으면 호출 없이 케이터링 ──
    const callModel = async (body) => {
      const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body) });
      const d = await r.json();
      if (d && d.usage) { const u = d.usage; usage.calls++; usage.input += u.input_tokens || 0; usage.output += u.output_tokens || 0; usage.cacheWrite += u.cache_creation_input_tokens || 0; usage.cacheRead += u.cache_read_input_tokens || 0; }
      return d;
    };
    const textOf = (d) => ((d && d.content) || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    let inqType = 'catering';
    const stateType0 = inquiry.stateType(req.body && req.body.state);
    // 화면이 돌려준 상담 상태 중 견적 상태(최근 계산 결과)와 이미 물은 행사 조건 — 허용된 값만 받음(리뷰 #107-2·4)
    const inState = inquiry.cleanState(req.body && req.body.state);
    {
      const pl = inquiry.plan(allUserTexts, req.body && req.body.state);
      inqType = pl.keep || 'catering';
      if (pl.need) {
        const d = await callModel(inquiry.classifyRequest(MODEL, messages)).catch(() => null);
        const t = d && !d.error ? inquiry.parseType(textOf(d)) : null;
        meta.inquiry = { classified: t || 'fail', before: pl.keep || null };   // (규칙으로 정한 경우는 아래 else)
        // 분류에 실패하면 지금 유형을 유지(없으면 케이터링 — 기존 흐름). 이미 정해진 유형을 '모호'로 되돌리지는 않음
        if (t && !(t === 'unclear' && pl.keep && pl.keep !== 'unclear')) inqType = t;
      }
      if (pl.rule) meta.inquiry = { rule: pl.rule, before: stateType0 };
      if (inqType !== 'catering') meta.inquiryType = inqType;
    }
    if (inqType !== 'catering') {
      const T = inqType, lang = english ? 'en' : 'ko';
      const prevBot = messages.filter((m) => m.role === 'assistant').map((m) => String(m.content || ''));
      let reply = '', card = null;
      const INQ_CARD = { ko: '담당자가 검토 후 연락드릴 수 있게 연락처(휴대폰·회사번호 또는 이메일)를 아래에 남겨 주세요.', en: 'Please leave a phone number or email below so our staff can review and contact you.' };
      const sysOpts = IS_S55 ? { thinking: { type: S55_THINKING }, output_config: { effort: S55_EFFORT } } : {};
      const fail = async (d) => { await alertFailure('error', { where: 'AI 호출(문의 유형)', reason: (d && d.error && d.error.message) || 'API 오류', sessionId }); return res.status(500).json({ error: (d && d.error && d.error.message) || 'API 오류' }); };
      if (inquiry.CLOSED.includes(T)) {
        // 진행하지 않는 범위: 처음에는 정해진 글로 분명히 안내(모델 호출 없음), 그 뒤 말에는 도구·메뉴판 없이 짧게 답함
        const fixed = inquiry.CLOSE_TEXT[T][lang];
        if (!prevBot.some((t) => t.includes(fixed.split('\n')[0]))) reply = fixed;
        else {
          const d = await callModel({ model: MODEL, max_tokens: 2048, ...sysOpts, system: inquiry.CLOSED_SYSTEM(T), messages: convo });
          if (!d || d.error) return fail(d);
          reply = inquiry.stripCatering(textOf(d), T).reply || fixed.split('\n')[0];
        }
      } else if (T === 'unclear') {
        const q = inquiry.ASK_PURPOSE[lang];
        if (!prevBot.some((t) => t.includes(q.split('\n')[0]))) reply = q;
        else {
          const d = await callModel({ model: MODEL, max_tokens: 2048, ...sysOpts, system: inquiry.UNCLEAR_SYSTEM, messages: convo });
          if (!d || d.error) return fail(d);
          reply = inquiry.stripCatering(textOf(d), T).reply || q;
        }
      } else {
        // 정보를 모아 담당자 상담 접수로 마무리하는 유형(일반판매·행사 렌탈·밥차): 가격 도구·메뉴판 없이, 모은 정보와 접수 도구만
        const itools = inquiry.inquiryTools(T, tools.find((t) => t.name === 'submit_lead'));
        // 모델이 묻지도 않은 칸을 "미정"으로 채우면 정보가 모인 것으로 보여 연락처 칸이 일찍 뜸(리뷰 #107 실제 모델 확인) — "미정"류 값은 손님이 모른다·미정이라고 말한 적이 있을 때만 받음
        const UNDECIDED = /^\s*(미정|모름|모르겠|확인\s?(필요|중|전)|추후|아직|미확인|정해지지\s?않|tbd|unknown)/i;
        const saidUnknown = /몰라|모르|미정|아직|정해지지|정해진\s?게\s?없|확인\s?중|나중에\s?(정|알려)/.test(userAll);
        const clean = (o) => { const out = {}; Object.entries(o || {}).forEach(([k, v]) => { if (inquiry.SLOTS[T].some(([sk]) => sk === k) && typeof v === 'string' && v.trim() && (!UNDECIDED.test(v) || saidUnknown)) out[k] = cleanLeadValue(v, 200); }); return out; };
        let slots = {}, noted = false;
        // 분류되기 전 턴에 손님이 말한 숫자 정보도 칸에 넣음 — 모델이 note_inquiry에 빠뜨려 같은 것을 다시 묻던 일(테스터 G08-02-S: 1턴의 "방문객 1,000명"을 3~5턴에 다시 물음)
        if (T === 'sales') {
          // "1,000명 정도 되는 규모"처럼 규모로 말한 것도(테스터 G16·G17-TC02: 3턴에 방문객 수를 다시 물음)
          const vis = userAll.match(/(?:방문객|관람객|유동\s?인구|인원|손님)[^\d\n]{0,12}(?:약\s?)?([\d,]+\s?(?:만\s?)?명)|(?:약\s?)?([\d,]+\s?(?:만\s?)?명)\s?(?:정도|가량|내외|예상|쯤|이상)?[^\n]{0,6}(?:방문|올|오|예상)|(?:약\s?)?([\d,]+\s?(?:만\s?)?명)\s?(?:정도|가량|내외|쯤)?\s?(?:되는\s?)?(?:의\s?)?(?:규모|행사)/);
          if (vis) slots.visitors = (vis[1] || vis[2] || vis[3]).replace(/\s/g, '') + (/정도|가량|내외|쯤/.test(vis[0]) ? ' 정도' : '');
          const tr = userAll.match(/(?:트럭|푸드트럭|차량)\s?(\d+)\s?대|(\d+)\s?대\s?(?:정도\s?)?(?:희망|섭외|필요|정도)/);
          if (tr) slots.trucks = (tr[1] || tr[2]) + '대 희망';
        }
        const history = prevBot;
        const sys = [{ type: 'text', text: inquiry.systemFor(T) }, { type: 'text', text: todayText(requestTime) }, ...urgentNote, ...leadNote];
        const ROUNDS = 3;
        for (let i = 0; i <= ROUNDS; i++) {
          const d = await callModel({ model: MODEL, max_tokens: 4096, ...sysOpts, system: sys, tools: itools, ...(i === ROUNDS ? { tool_choice: { type: 'none' } } : {}), messages: convo });
          if (!d || d.error) { await flushLead(); return fail(d); }   // 모델 오류로 끝나도 모아 둔 접수는 보냄
          if (d.stop_reason !== 'tool_use') { reply = textOf(d); break; }
          convo.push({ role: 'assistant', content: d.content });
          const results = [];
          for (const tu of d.content.filter((b) => b.type === 'tool_use')) {
            let out;
            if (tu.name === 'note_inquiry') {
              slots = Object.assign({}, slots, clean(tu.input)); noted = true;
              const miss = inquiry.missingSlots(T, slots);
              meta.tools.push({ name: 'note_inquiry', input: slots, missing: miss });
              out = { missing: miss, next: miss.length
                ? `[봇에게] 아직 없는 정보만 물어보세요(이미 들은 것은 다시 묻지 말 것, 한 번에 세 가지까지): ${miss.join(' / ')}. 연락처는 아직 묻지 마세요.`
                : hasContact ? (leadSent ? '[봇에게] 필요한 정보가 모두 모였고 이미 접수돼 있어요. 손님이 바꾼 내용이 있으면 submit_lead(isUpdate:true)로 다시 전달하세요.' : '[봇에게] 필요한 정보가 모두 모였어요. submit_lead로 접수하세요.')
                : '[봇에게] 필요한 정보가 모두 모였어요. 받은 내용을 두세 줄로 확인만 하고 끝내세요. 연락처를 묻는 문장은 쓰지 마세요(화면이 연락처 칸을 띄움). 아직 접수 전이라 "접수"라는 말도 쓰지 마세요.' };
            } else if (tu.name === 'submit_lead') {
              const vet = vetContact(tu.input, messages);
              if (vet.status) {
                out = { status: vet.status, message: '[봇에게] 연락처가 없거나 맞지 않아 접수하지 않았어요. 연락처를 다시 확인해 달라고 하고, 접수했다고 말하지 마세요.' };
                meta.tools.push({ name: 'submit_lead', input: cleanLead(Object.assign({}, tu.input, { phone: undefined, email: undefined })), status: vet.status });
              } else if (resent && leadSent) {
                out = { status: 'already_sent', message: '[봇에게] 앞서 보낸 것과 같은 내용이라 다시 전달하지 않았어요. "이미 담당자에게 전달돼 있어요"라고 답하세요.' };
                meta.tools.push({ name: 'submit_lead', input: cleanLead(tu.input), status: 'submitted', duplicate: true, resent: true });
              } else {
                const input = cleanLead(tu.input);
                if (vet.dropPhone) input.phone = ''; if (vet.dropEmail) input.email = '';
                input.isUpdate = leadSent && !retryAsNew; leadSent = true;
                const fd = fixPastDate(input.eventDate); input.eventDate = fd.date;
                input.inquiryType = T; input.inquirySlots = slots;
                delete input.quote; delete input.drinkChoice; delete input.menu;   // 케이터링 견적 칸은 쓰지 않음(메뉴 유형은 모은 정보 줄에 있음)
                input.inquirySlots = Object.assign({}, slots);
                queueLead(input, () => ({ dateNote: fd.note, botTexts: [...history, ...preTexts], calcs: [], history }));   // 답을 마칠 때 한 번만 보냄
                meta.lead = true; leadKind = leadKind === 'new' || !input.isUpdate ? 'new' : input.changes ? 'change' : 'update';
                out = { status: 'accepted', message: LEAD_QUEUED };
              }
            } else out = { error: 'unknown tool' };
            results.push({ type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(out) });
          }
          convo.push({ role: 'user', content: results });
        }
        await flushLead();   // 모아 둔 접수를 최종 내용으로 한 번 전달
        const lastText = String((lastUser && lastUser.content) || '');
        // 연락처를 줬는데 모델이 접수를 빠뜨리면 서버가 대신 접수(접수 손실 막기) — 케이터링과 같은 안전장치
        // 앞 접수의 담당자 알림이 실패했는데 모델이 다시 접수하지 않았으면 서버가 다시 보냄(테스터 G18)
        if ((!leadBefore || alertPending) && !meta.lead && (own.phones.length || own.emails.length)) {
          const input = { contactName: '미기재', phone: own.phones.length ? own.phones[own.phones.length - 1] : '', email: own.emails[0] || '', note: alertPending ? '앞 접수 때 담당자 알림 전달이 실패해 서버가 다시 보냄 — 세부 내용은 상담 기록에서 확인' : '챗봇이 접수를 빠뜨려 서버가 대신 접수함 — 세부 내용은 상담 기록에서 확인', isUpdate: alertPending && !retryAsNew, inquiryType: T, inquirySlots: slots };
          const out = await handleLead(input, { botTexts: history, calcs: [], history, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content });
          leadDeliveries.push(out.delivery); if (out.snap) meta.leadSnap = out.snap; meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields });
          meta.lead = true; leadKind = input.isUpdate ? 'update' : 'new'; if (alertPending) meta.alertRetry = true;
        }
        // 접수 뒤 손님이 내용을 바꿔 달라고 했는데 모델이 다시 전달하지 않았으면 손님 말 그대로 전달(#79와 같은 안전장치)
        if (leadBefore && !meta.lead && !resent && looksLikeChange(lastText)) {
          const input = { contactName: '(앞 접수와 같은 손님)', phone: own.phones.length ? own.phones[own.phones.length - 1] : '', email: own.emails[0] || '', note: '손님이 접수 뒤 내용을 바꿔 달라고 함(챗봇이 손님 말 그대로 자동 전달)', changes: cleanLeadValue(`손님 말 그대로: ${lastText}`, 200), isUpdate: true, inquiryType: T, inquirySlots: slots };
          const out = await handleLead(input, { botTexts: history, calcs: [], history, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content });
          leadDeliveries.push(out.delivery); if (out.snap) meta.leadSnap = out.snap; meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields });
          meta.lead = true; leadKind = 'change';
        }
        const st = inquiry.stripCatering(reply, T); reply = st.reply; if (st.hit) meta.cateringLeakGuard = true;
        { const SYS = /제가\s?임의로|임의로\s?(말씀|안내|정해|드리)|정해진\s?기준이\s?없어/; if (SYS.test(reply)) { reply = reply.split('\n').map((l) => (!SYS.test(l) ? l : l.split(/(?<=[.?!])\s+/).filter((sn) => !SYS.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim() || reply; meta.sysWordingGuard = true; } }
        // 연락처 칸은 필요한 정보가 다 모였을 때만(서버가 정함). 그 전에는 모델이 쓴 연락처 요청 문장도 뺌
        const complete = noted && inquiry.missingSlots(T, slots).length === 0;
        const ASK_CONTACT = /(연락처|전화번호|휴대폰|번호|이메일)[^.?!\n]{0,30}(남겨|알려|주시|주세요|부탁)|성함[^.?!\n]{0,12}연락처|(phone|contact|email)[^.?!\n]{0,30}(leave|share|provide)/i;
        if (!hasContact && !meta.lead) {
          reply = reply.split('\n').map((l) => (ASK_CONTACT.test(l) ? l.split(/(?<=[.?!])\s+/).filter((sn) => !ASK_CONTACT.test(sn)).join(' ').trim() || null : l)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
          if (complete) { card = 'ask'; reply = (reply ? reply + '\n\n' : '') + INQ_CARD[lang]; }
        }
        if (noted) meta.inquirySlots = slots;
        if (urgentDays !== null) reply = withUrgentEventGuidance(reply, english);
      }
      reply = reply.replace(LEAD_MARK_ANY, '').replace(/^([ \t]*)✅\s*/gm, '$1').replace(/\n{3,}/g, '\n\n').trim();
      if (!reply) { reply = english ? 'Got it. Could you tell me a little more about your request?' : '확인했어요. 문의하신 내용을 조금 더 알려 주시겠어요?'; meta.emptyReplyGuard = true; }
      const lstate = leadKind ? leadState(leadDeliveries) : null;
      if (leadKind && lstate !== 'delivered' && !english) { const fx = fixDeliveredClaim(reply); if (fx !== reply) { reply = fx; meta.deliveredClaimGuard = true; } }   // 알림이 안 갔는데 모델이 '담당자에게 전달했어요'라고 쓴 문장(5차 검수)
      if (leadKind) reply += '\n\n' + leadMark(lstate === 'delivered' ? 'delivered' : 'stored', leadKind, english);
      if (lstate) meta.leadState = lstate;
      const pr = PRICE[MODEL.replace(/-\d{8}$/, '')];
      if (pr) usage.usd = Math.round(((usage.input * pr.in + usage.output * pr.out + usage.cacheWrite * pr.cw + usage.cacheRead * pr.cr) / 1e6) * 1e5) / 1e5;
      meta.usage = usage;
      const lg = await logChat({ sessionId, page, userText: lastUser && lastUser.content, reply, meta }).catch(() => ({ ok: false }));
      if (lstate === 'pending' && (!lg || !lg.ok)) {
        await alertFailure('error', { where: '챗봇 접수(알림·시트·상담 기록 모두 실패)', reason: '손님에게 접수 실패를 안내함', sessionId });
        return res.status(200).json({ reply: english ? LEAD_FAIL.en : LEAD_FAIL.ko, usage, leadFailed: true, state: { type: T } });
      }
      return res.status(200).json(Object.assign({ reply, usage, state: { type: T } }, card ? { card, cardKind: 'inquiry' } : {}));   // cardKind: 화면이 '견적서 받을 곳' 대신 '연락받을 곳' 칸을 띄움
    }
    // 도구 호출이 나오면 실행하고 다시 물어보는 루프 (최대 4회 — Haiku는 계산 2번 + 접수를 한 답에서 해 3회를 다 쓰는 일이 있었음)
    // 도구는 4번까지, 그래도 끝나지 않으면 마지막 한 번은 도구 없이 지금까지 결과로 답하게 함
    // (운영 시험 11-23: 50명 음식 조합을 계속 계산하다 한도를 다 써서 "잠시 후 다시 시도해 주세요"로 끝남)
    const TOOL_ROUNDS = 4;
    for (let i = 0; i <= TOOL_ROUNDS; i++) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': process.env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 4096,   // Haiku 5.5는 생각이 기본으로 켜져 1024면 답이 문장 중간에서 잘렸음(24문항 중 2개)
          ...(IS_S55 ? { thinking: { type: S55_THINKING }, output_config: { effort: S55_EFFORT } } : {}),
          // 프롬프트 캐싱: 고정 지식(system)에 캐시 지점을 두면 tools+system이 함께 캐시된다.
          // 반복 요청 시 이 부분은 재계산하지 않고 캐시에서 읽어 비용·속도를 크게 줄인다(답변 품질은 동일).
          system: [
            { type: 'text', text: SYSTEM_KNOWLEDGE },
            { type: 'text', text: menuText, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: todayText(requestTime) },   // 날짜는 캐시 지점 뒤에(매일 바뀜)
            ...urgentNote,
            // 이메일만 받은 손님에게 "몇 분 안에 연락"은 지킬 수 없는 약속 → 메일로 보낸다고만(페르소나 재시험 11-24)
            { type: 'text', text: emailOnly ? '[봇에게] 이 손님은 전화번호 없이 이메일만 남겼어요. 접수 뒤 안내는 "담당자가 확인해서 견적서를 메일로 보내 드릴게요."로 하고, 몇 분 안에 연락드린다는 시간 약속이나 전화 이야기는 하지 마세요.' : `[봇에게] 접수 뒤 담당자 연락 안내는 "곧 연락드릴게요" 대신 이 문장을 그대로 쓰세요: "${contactWhen()}"` },
            ...leadNote,
            ...setNote,
            ...regionNote,
            ...travelNote,
            ...siteNote,
            ...cardNote,
            ...(i === TOOL_ROUNDS ? [{ type: 'text', text: '[봇에게] 이번 답에서는 도구를 더 쓸 수 없어요. 지금까지의 계산 결과와 대화만으로 손님에게 바로 답하세요. 계산하지 않은 새 금액은 말하지 말고, 더 계산이 필요하면 무엇을 정해 주시면 계산해 드린다고만 하세요. 빈 답은 안 됩니다.' }] : []),
          ],
          tools,
          ...(i === TOOL_ROUNDS ? { tool_choice: { type: 'none' } } : {}),
          messages: convo,
        }),
      });

      const data = await r.json();
      if (data && data.usage) { const u = data.usage; usage.calls++; usage.input += u.input_tokens || 0; usage.output += u.output_tokens || 0; usage.cacheWrite += u.cache_creation_input_tokens || 0; usage.cacheRead += u.cache_read_input_tokens || 0; }
      if (data.error) {
        await alertFailure('error', { where: 'AI 호출', reason: data.error.message || 'API 오류', sessionId });
        await flushLead();   // 모델 오류로 끝나도 모아 둔 접수는 보냄
        return res.status(500).json({ error: data.error.message || 'API 오류' });
      }

      if (data.stop_reason === 'tool_use') {
        const toolUses = data.content.filter((b) => b.type === 'tool_use');
        convo.push({ role: 'assistant', content: data.content });
        // 단, "잠깐만요, 계산해 볼게요!" 같은 빈말 줄은 빼고(바로 뒤에 "견적 나왔어요"가 와서 같은 말을 두 번 하는 것처럼 보임)
        const FILLER = /^(잠깐만?요?|잠시만?요?|네)?[,!~ ]*[^.?!]{0,40}(계산|확인|정리|반영|접수)[^.?!]{0,12}(볼게요|드릴게요|할게요|하겠습니다|해 볼게요)[!.~ 🙂😊]*$|^let me (calculate|check)/i;
        const pre = data.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
          .split('\n').filter((l) => !FILLER.test(l.trim())).join('\n').trim();
        if (pre) preTexts.push(pre);

        const runTool = async (tu) => {
          let out;
          if (tu.name === 'calculate_quote') {
            const cin = Object.assign({}, tu.input, tu.input && tu.input.eventDate ? { eventDate: fixPastDate(tu.input.eventDate).date } : {});   // 지난 날짜면 다음 해로(날짜 여유 조회용)
            // 최소 주문 금액 맞춤은 손님 동의가 있어야 함: 앞선 답에서 맞춤을 물어본 적이 없으면 동의로 보지 않음(모델이 혼자 true를 넣는 것 막기)
            // 현수막을 물은 적도, 손님이 말한 적도 없는데 모델이 넣은 좌·우 현수막 값은 뺌 → 담당자 알림에 "확인 필요"로 남고 챗봇이 한 번 묻게(11-27: 묻지 않고 "상단·중앙만"으로 접수됨)
            // 손님이 허가·승인·미정 이야기를 한 적이 없는데(예: 학교 이름만 말함) 모델이 넣은 '허가필요'는 뺌 — 학교라는 이유만으로 허가 안내가 반복되던 일(이슈 #86)
            if (cin.venueStatus === '허가필요' && !/허가|승인|신고|협의\s?(중|전|안)|아직|미정|안\s?정해|못\s?정|공원|도로|길가|공터|노상|permit|permission|approval/i.test(userAll)) { delete cin.venueStatus; meta.venueGuard = true; }
            if (Array.isArray(cin.sideBanners) && !/현수막|배너|banner|출력물|인쇄물|옆면/i.test(userAll) && !messages.some((m) => m.role === 'assistant' && typeof m.content === 'string' && /좌·우 옆면|X배너에도|banner/i.test(m.content))) delete cin.sideBanners;
            if (cin.topUpAgreed && !messages.some((m) => m.role === 'assistant' && typeof m.content === 'string' && /최소 주문 금액 맞춤|minimum order/i.test(m.content))) cin.topUpAgreed = false;
            // 비표준 음료 구성(이슈 #87 실무 검수): 5종 요청은 간편 4종 기준 임시 견적으로 고정(모델이 임의로 베이직 7종으로 올리지 않게).
            // 6종 등 그 밖의 가짓수는 임시 가격 기준이 정해지지 않음 — 손님이 직접 고른 세트가 없으면 임의 세트로 계산하지 않음
            const dreq = drinkRequest(allUserTexts);
            const isSet = (n) => /(실속|간편|베이직|클래식)\s?세트|커피음료\s?\d+종/.test(String(n || ''));
            let drinkBasis = '', basisBlocked = false;
            if (dreq && (cin.items || []).some((it) => isSet(it.name))) {
              // 손님이 말한 세트 중 가장 나중에 말한 것(앞에서 간편을 말했다가 "베이직으로"라고 바꾼 경우)
              const lastPos = ([k, n]) => Math.max(userAll.lastIndexOf(k), ...[...userAll.matchAll(new RegExp('(^|\\D)' + n + '\\s?종', 'g'))].map((m) => m.index));
              const userSet = [['실속', '2'], ['간편', '4'], ['베이직', '7'], ['클래식', '15']].map((s) => [s, lastPos(s)]).filter(([, p]) => p >= 0).sort((a, b) => b[1] - a[1]).map(([s]) => s)[0];
              if (dreq.count === 5 && (!userSet || userSet[0] === '간편')) {
                cin.items = cin.items.map((it) => (isSet(it.name) && !/간편/.test(it.name) ? Object.assign({}, it, { name: '간편세트(커피음료 4종)' }) : it));
                drinkBasis = '간편세트(4종)'; meta.drinkBasisGuard = true;
              } else if (userSet) {
                // 손님이 세트를 직접 골랐으면(예: "베이직으로 5종만") 그 세트가 기준 — 모델이 5종 규칙에 끌려 간편으로 요청해도 손님이 고른 세트로 맞춤(테스터 G03-103C·G06-103C)
                const SET_FULL = { 실속: '실속세트(커피음료 2종)', 간편: '간편세트(커피음료 4종)', 베이직: '베이직세트(커피음료 7종)', 클래식: '클래식세트(커피음료 15종+)' };
                cin.items = cin.items.map((it) => (isSet(it.name) && !it.name.startsWith(userSet[0]) ? Object.assign({}, it, { name: SET_FULL[userSet[0]] }) : it));
                drinkBasis = userSet[0] + '세트(' + userSet[1] + '종)'; meta.drinkBasisGuard = true;
              }
              else if (STD_DRINK_COUNTS.includes(dreq.count) && dreq.count !== 2) {
                // 손님이 목록을 줄이거나 늘려 메뉴판 가짓수(4·7·15종)가 됐으면 같은 가짓수 세트 기준(테스터 G10-112B: 5종에서 하나 빼 4종)
                const SAME = { 4: ['간편', '간편세트(커피음료 4종)'], 7: ['베이직', '베이직세트(커피음료 7종)'], 15: ['클래식', '클래식세트(커피음료 15종+)'] }[dreq.count];
                cin.items = cin.items.map((it) => (isSet(it.name) && !it.name.startsWith(SAME[0]) ? Object.assign({}, it, { name: SAME[1] }) : it));
                drinkBasis = SAME[0] + '세트(' + dreq.count + '종)'; meta.drinkBasisGuard = true;
              }
              else basisBlocked = true;
            }
            // 희망 음료는 서버가 drinkWish로 따로 다룸 — 모델이 같은 내용을 offMenu에 넣으면 '메뉴판에 없는 요청'으로 보고 금액을 숨기던 일(테스터 G10-112RB)
            if (drinkBasis && cin.offMenu && /\d+\s?종|음료|커피|라떼|에이드|티|차/.test(cin.offMenu) && !/주류|칵테일|맥주|와인|술/.test(cin.offMenu)) { delete cin.offMenu; meta.drinkOffMenuGuard = true; }
            if (basisBlocked) {
              out = { status: 'drink_basis_unconfirmed', wish: `${dreq.count}종${dreq.names.length ? ': ' + dreq.names.join(', ') : ''}`,
                message: `[봇에게] 손님이 원한 음료 ${dreq.count}종은 메뉴판에 없는 구성이고, 어떤 세트 가격을 기준으로 임시 견적을 낼지도 정해지지 않았어요. 임의로 세트를 골라 금액을 말하지 마세요. "${dreq.count}종 구성은 담당자가 확인해서 금액과 함께 안내드려요"라고 답하고, 손님이 메뉴판의 세트(간편 4종·베이직 7종 등) 기준으로 먼저 보고 싶다고 하면 그 세트로 계산하세요. 연락처가 있으면 submit_lead로 접수하고 drinkChoice에 손님이 말한 음료를 모두 적으세요.` };
              meta.tools.push({ name: 'calculate_quote', input: cin, status: out.status });
              return { type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(out) };
            }
            // 전기를 모른다·미정이라고 한 손님인데 모델이 '가능'으로 넣었으면 뺌 — 계산은 가능으로 하되 알림에는 '확인 필요'로 남게(2차 실무 검수 TC-02)
            // 계산 입력의 전기 값을 손님의 최근 말과 맞춤 — 미정이면 비움(알림 '확인 필요'), 불가면 false(자가발전기), 가능이면 true
            // 손님이 이번 말에서 시간을 말하지 않았으면 직전 유효 견적의 시작 시각 유지 — 시작 시각을 바꾼 뒤 수량만 바꿨는데 모델이 예전 시각으로 다시 계산하던 일(이슈 #113 재현)
            {
              const keepStart = inState.cond && inState.cond.start, ut = String((lastUser && lastUser.content) || '');
              // 손님이 시간을 한 번도 말하지 않았는데 모델이 시작 시각을 지어 넣으면 뺌 — 배식 시간을 아직 물어야 할 조건으로 남김(3차 검수 재현: 14시를 지어 넣고 같은 답에서 '미정'으로 변경 접수)
              if (cin.startTime && !keepStart && !/\d\s?시|:\d{2}|오전|오후|아침|점심|저녁|낮|정오|자정|noon|[ap]\.?m\b|o'?clock/i.test(userAll)) { delete cin.startTime; delete cin.endTime; meta.startInventGuard = true; }
              // 손님이 시간에 대해 마지막으로 '미정'이라고 했으면 예전 시각으로 계산하지 않음(PR #126 코드 검수)
              if (cin.startTime && timeState === 'unknown') { delete cin.startTime; delete cin.endTime; meta.startUnknownGuard = true; }
              if (keepStart && timeState !== 'unknown' && cin.startTime !== keepStart && !/\d\s?시|시간|시각|:\d{2}|오전|오후|아침|점심|저녁|낮/.test(ut)) { cin.startTime = keepStart; delete cin.endTime; meta.startKeepGuard = true; }
              // 좌·우 현수막도 손님이 이번 말에서 현수막 이야기를 하지 않았으면 직전 유효 견적 값 유지(모델이 sideBanners를 빠뜨리면 '확인 필요'로 되돌아가던 일 — 테스터 G12-113 6차)
              const keepSides = inState.cond && inState.cond.sides;
              if (Array.isArray(keepSides) && !Array.isArray(cin.sideBanners) && !/현수막|배너|banner|출력물|옆면/i.test(ut)) { cin.sideBanners = [...keepSides]; meta.sidesKeepGuard = true; }
              // 옵션(X배너·스티커 등)도 손님이 이번 말에서 옵션 이야기를 하지 않았으면 직전 유효 견적 값 유지(테스터 G15-CHK12: 발전기 직접 준비 턴에 모델이 X배너 2개를 빠뜨려 1,510,000원)
              const keepEx = inState.cond && inState.cond.extras;
              if (Array.isArray(keepEx) && keepEx.length && !/배너|banner|스티커|섹터|모니터|부스|팝업|pop\s?up|출력물|옵션/i.test(ut)) {
                const has = (n) => (cin.extras || []).some((e) => String((e && e.name) || e).replace(/\s/g, '').toLowerCase().includes(n.replace(/\s/g, '').toLowerCase()));
                const add = keepEx.filter((e) => !has(e.name));
                if (add.length) { cin.extras = [...(cin.extras || []), ...add.map((e) => ({ name: e.name, qty: e.qty }))]; meta.extrasKeepGuard = add.map((e) => e.name); }
              }
            }
            // 손님이 발전기를 직접 준비한다고 했으면 전기 없음 + 대여료 없음으로 계산(사용자 결정 12-01 — 테스터 G13R-점검1-2: 대여료 50,000원이 붙은 채 손님에게는 뺀 것처럼 안내)
            // 실내 행사면 실내부스 세팅 비용(메뉴판 '실내부스' 1회 단가)을 계산에 넣음 — 모델이 옵션을 빠뜨려도(이슈 #134). 부스 수를 말했으면 그 수, 아니면 1(여러 부스·여러 날 적용 단위는 담당자 확인)
            if (indoorSaid && !boothRefused) {
              const isB = (e) => /부스|팝업|pop\s?up/i.test(String((e && e.name) || e));
              const hasB = (cin.extras || []).find(isB);
              // 손님이 부스 수를 말했으면 그 수로(모델이 1로 두거나 직전 견적 수를 이어 쓴 경우 — 테스터 G20 "부스는 2개로")
              if (!hasB || (BOOTH_N.test(userAll) && Number(hasB.qty) !== boothQty)) { cin.extras = [...(cin.extras || []).filter((e) => !isB(e)), { name: '실내부스', qty: boothQty }]; meta.indoorBoothGuard = boothQty; }
            }
            // 손님이 전기를 말하지 않았는데 모델이 '가능'으로 넣은 값은 뺌 — 그대로 두면 연락처 카드 조건을 통과해 전기를 묻지 않음(테스터 G20: 실내 강당 1턴에 카드)
            if (!powerState && !ownGenSaid && cin.powerAvailable === true) { delete cin.powerAvailable; meta.powerGuessGuard = true; }
            if (ownGenSaid) { cin.ownGenerator = true; if (cin.powerAvailable !== true) cin.powerAvailable = false; cin.extras = (cin.extras || []).filter((e) => !/발전기/.test(String((e && e.name) || e))); meta.ownGenGuard = true; }
            else if (cin.ownGenerator) { delete cin.ownGenerator; }   // 손님이 말하지 않았는데 모델이 넣은 값은 뺌
            // 전기가 '없음'이 아닌데 손님이 이번 말에서 발전기를 말하지 않았으면 모델이 넣은 발전기 옵션은 뺌(테스터 G14-113 #7: "전기 아직 모르겠어요"에 발전기 50,000원을 붙여 1,470,000원)
            if (powerState !== 'no' && Array.isArray(cin.extras) && cin.extras.some((e) => /발전기/.test(String((e && e.name) || e))) && !/발전기/.test(String((lastUser && lastUser.content) || ''))) {
              cin.extras = cin.extras.filter((e) => !/발전기/.test(String((e && e.name) || e))); meta.genExtraGuard = true;
            }
            if (powerState === 'unknown' && cin.powerAvailable !== undefined) { delete cin.powerAvailable; meta.powerUnknownGuard = true; }
            // 불가: 모델이 '가능'으로 넣은 경우만 바로잡음. 비워 둔 경우는 강제하지 않음("발전기는 빼 주세요"처럼 손님이 따로 정한 경우)
            else if (powerState === 'no' && cin.powerAvailable === true) { cin.powerAvailable = false; meta.powerStateGuard = 'no'; }
            else if (powerState === 'yes' && cin.powerAvailable === false) { cin.powerAvailable = true; meta.powerStateGuard = 'yes'; }
            out = await calculateQuote(cin);
            // 시작 시각을 서버가 유지했으면 모델에게도 알림 — "원래대로"를 시간까지 되돌리는 말로 읽고 답에 예전 시간을 같이 쓰던 일(테스터 G12-CHG)
            if (meta.startKeepGuard && out.status === 'ok') out = Object.assign({}, out, { notes: [...(out.notes || []), `[봇에게] 배식 시작 시각은 손님이 앞서 정한 ${cin.startTime} 그대로예요(이번 말에 시간 이야기가 없음). 시간을 바꾸거나 되돌린다고 말하지 말고, 배식 시간은 이 견적의 범위만 쓰세요. submit_lead의 changes에도 시간 변경을 넣지 마세요.`] });
            if (drinkBasis && out.status === 'ok') {
              const wish = `${dreq.count}종${dreq.names.length ? ' — ' + dreq.names.join(', ') : ''}${dreq.mismatch ? ` (적어 주신 음료 ${dreq.names.length}개 — 가짓수 확인 필요)` : ''}`;
              out = Object.assign({}, out, { drinkWish: wish, drinkBasis, notes: [...(out.notes || []), `[봇에게] 손님이 원한 음료는 ${wish}이고, 이 견적은 ${drinkBasis} 기준 임시 계산이에요. 기준 세트를 다른 세트로 바꾸지 말고, 세트 줄 아래 └ 구성 줄에는 그 세트의 기본 구성(items.contents)만 쓰세요(손님 희망 음료를 섞으면 그 세트가 ${dreq.count}종인 것처럼 읽힘). 그리고 합계 줄 바로 위에 "희망 구성: ${wish} (${drinkBasis} 기준 임시 견적 · 담당자 확인 후 확정)" 한 줄을 쓰세요. 이 기준 세트는 서버가 정한 것이 맞으니 금액(항목·합계)은 평소처럼 보여 주되, ${dreq.count}종 제공이나 금액이 확정된 것처럼 말하지는 마세요.`] });
            }
            // 영어 손님이면 장소 안내 자리에 정해 둔 영어 문구를 넣음(매뉴얼 지시만으로는 한국어 원문이 가끔 그대로 나감)
            if (english && out.venueNoticeEn) out = Object.assign({}, out, { venueNotice: out.venueNoticeEn });
            if (askedBanner && Array.isArray(out.notes)) out = Object.assign({}, out, { notes: out.notes.filter((n) => !/현수막 위치를 아직 안 물어봤어요/.test(n)) });
            calcs.push(Object.assign({}, out, { _input: cin }));   // 같은 요청의 접수 문자 견적 줄에 씀(전기·현수막 칸에 쓰려고 넣은 조건도 같이)
            meta.tools.push({ name: 'calculate_quote', input: cin, status: out.status, subtotal: out.subtotal, mode: out.mode, region: out.region, items: out.items, costs: out.costs, banners: out.banners, capacity: out.capacity });   // 보드에서 견적서 품목 채울 때 씀
            // 연락처 전: 모델에게 금액을 넘기지 않음(ask) / 건너뛴 손님: 만 원 단위 대략 금액만(range) — 계산 결과 전체는 기록·접수 문자용으로 남김
            if (gate && out.status === 'ok') {
              const rough = roughAmount(out), c = calcs[calcs.length - 1];
              c._gate = gate; c._rough = rough; meta.tools[meta.tools.length - 1].gate = gate;
              // 연락처 카드는 행사 조건(날짜·장소·배식 시작 시각·전기)이 모인 뒤에만 띄움(이슈 #86 실무 검수: 조건을 받기도 전에 카드가 먼저 뜸)
              // 서버가 정함: 아직 없는 조건이 있고 챗봇이 그 조건을 물은 적이 없으면 카드 대신 그것부터 한 번 묻게 함. 한 번 물은 뒤에는(손님이 모른다고 해도) 카드로 넘어감
              const need = [];
              if (!cin.eventDate) need.push('행사 날짜');
              // 장소: 출장비 권역을 정할 수 있는 지역이면 충분(정확한 주소는 알림 '견적서 빈 칸'으로 남김). 지역을 말했어도 권역을 못 정하면 다시 확인(이슈 #121)
              if (!String(cin.region || '').trim() || !out.regionGroup) need.push('행사 장소 정확한 주소');
              if (!cin.startTime) need.push('배식 시작 시각(기본 제공 3시간)');
              // 손님이 전기에 대해 이미 답했으면(확인 중·몰라요 포함) 다시 붙잡지 않음 — "확인 중"이면 계산 입력을 비워 두어 끝까지 대기에 머물던 일(테스터 G10-107-PWR)
              if (cin.powerAvailable === undefined && !powerState) need.push('전기(220V) 연결 가능 여부');
              // 지금 없는 조건을 모두 앞선 답에서 한 번씩 물었으면 더 붙잡지 않고 카드로(2차 실무 검수 TC-02: "둘 다 몰라요" 뒤에도 카드가 안 뜸 — 전에는 '날짜'라는 말이 있어야만 물은 것으로 봄)
              // 물어본 것만으로는 답한 것이 아님(이슈 #121): 값이 없는 조건 중 손님이 "모른다·미정"이라고 답한 것만 넘어가고, 아직 답하지 않은 조건은 그것만 다시 물음
              // 2번 물어도 답이 없으면 미정으로 넘김(사용자 결정 12-01) — 횟수는 상태 askN, 상태가 없는 화면은 앞선 챗봇 글에서 그 조건을 물은 횟수
              // 화면이 상태를 보냈으면 상태의 횟수만(없으면 0) — 앞선 다른 유형 상담 글("운영 시간"·"전기 지원")을 세어 2번 물은 것으로 보던 일(테스터 G14-TC03)
              const askN = (k) => ((req.body && req.body.state) ? ((inState.askN || {})[k] || 0) : messages.filter((m) => m.role === 'assistant' && COND_ASKED[k].test(String(m.content || ''))).length);
              const gaveUp = need.filter((n) => !condUnknown.has(n) && askN(n) >= 2);
              const pending = need.filter((n) => !condUnknown.has(n) && askN(n) < 2);
              meta.condUnknown = need.filter((n) => condUnknown.has(n));
              if (gaveUp.length) meta.condGaveUp = gaveUp;
              if (gate === 'ask' && pending.length && !cardShown) { c._wait = true; askedNow.push(...pending); meta.tools[meta.tools.length - 1].waitConditions = pending; }
              const base = { menu: (out.items || []).map((x) => `${x.name} ${x.servings}인분`).join(', '), region: out.region, trucks: out.trucks, venueNotice: out.venueNotice,
                notes: (out.notes || []).filter((n) => !/\d{1,3}(,\d{3})+|\d+\s*만/.test(n)) };
              out = c._wait
                ? Object.assign(base, { status: 'need_conditions', missing: c._wait && meta.tools[meta.tools.length - 1].waitConditions, message: `[봇에게] 계산은 됐지만 행사 조건이 아직 덜 모였어요. 금액은 말하지 마세요(합계·항목 금액·단가 곱셈 모두). 받은 조건(메뉴·인분 등)을 한 줄로 확인한 뒤, 아직 없는 것만 한 번에 물어보세요: ${meta.tools[meta.tools.length - 1].waitConditions.join(' / ')}. "모르시면 비워 두셔도 돼요"를 덧붙이세요. 연락처는 아직 묻지 마세요. 아직 접수 전이라 "접수"라는 말도 쓰지 마세요. 손님 언어로 답하세요.` })
                : gate === 'ask'
                ? Object.assign(base, { status: 'contact_first', message: '[봇에게] 계산은 끝났어요. 연락처를 받기 전이라 금액은 말하지 마세요(합계·항목 금액·단가 곱셈 모두). 받은 조건(메뉴·인분·지역·날짜)만 한두 줄로 확인하고 끝내세요. 연락처·contact를 묻거나 필요하다고 말하는 문장은 쓰지 말고(화면이 연락처 카드를 띄움), 아직 접수 전이라 "접수"라는 말도 쓰지 마세요. 손님 언어로 답하세요.' })
                : Object.assign(base, { status: 'range_only', approx: english ? `about ${rough[0].toLocaleString('en-US')} KRW (estimate)` : `대략 ${rough[0] / 10000}만 원(확정 전)`,
                  message: '[봇에게] 손님이 연락처 카드를 건너뛰었어요. approx 대략 금액만 그대로 보여 주세요(범위로 바꾸지 말 것). 항목별 금액·단가 곱셈·**합계** 줄은 쓰지 말고, 연락처를 다시 권하지 마세요(화면에 견적서 받기 버튼이 남아 있음). 손님이 연락처를 남기기 싫다고 했어도 대표번호를 붙이지 말고 이 금액으로 답하세요. 손님이 항목별 금액·출장비를 물으면 계산이 안 된 것처럼 말하지 말고 "항목별 금액은 [견적서 받기]로 번호나 이메일을 남겨 주시면 바로 보여 드려요"라고 이유를 말하세요. 할인 이야기는 손님이 묻기 전에는 하지 마세요. 손님 언어로 답하세요(영어 손님이면 영어).' });
            } else if (gate && out.status === 'below_minimum' && (out.items || []).length) {
              // 연락처 전 최소 미달: 항목 금액·음식값은 숨기고 모자란 금액과 두 가지 방법만(사용자 결정 11-26). 연락처를 받은 뒤에는 그대로 다 보여 줌
              const c = calcs[calcs.length - 1], w = (n) => Math.round(n).toLocaleString('ko-KR');
              c._gate = gate; c._min = true; meta.tools[meta.tools.length - 1].gate = gate;
              out = { status: 'below_minimum', menu: out.items.map((x) => `${x.label} ${x.qty}인분`).join(', '), minimum: out.minimum, short: out.short,
                message: `[봇에게] 음식값이 최소 주문 금액(음식값 ${w(out.minimum)}원, 부가세 별도, 출장비 따로)보다 ${w(out.short)}원 모자라요. 연락처를 받기 전이라 항목 금액(단가 × 수량 — 금액)과 음식값 합계는 쓰지 말고, 모자란 금액만 알려 주세요. 손님 동의 없이 금액을 더하지 말고 이렇게 물어보세요: "최소 주문은 음식값 ${w(out.minimum)}원부터라, 이 금액에 못 미치면 행사 진행이 어려워요. 말씀하신 메뉴는 ${w(out.short)}원이 모자라요. ① 메뉴·수량은 그대로 두고 모자란 ${w(out.short)}원을 '최소 주문 금액 맞춤'으로 더해 진행하거나 ② 메뉴나 수량을 늘려 맞추실 수 있어요. 어떻게 할까요?" 손님이 ①에 동의하면 topUpAgreed:true를 넣어 다시 계산하고, ②면 바꾼 메뉴·수량으로 다시 계산하세요. 연락처를 묻는 문장은 쓰지 마세요(화면이 연락처 카드를 띄움). '보정'이라는 말은 쓰지 말 것. 손님 언어로 답하세요.` };
            }
          } else if (tu.name === 'submit_lead' && vetContact(tu.input, messages).status) {
            // 접수하지 않는 경우: 연락처 없음 / 010 자릿수·손님 글에 없는 번호 / 이메일 모양 / 남의 번호로 말한 번호(먼저 확인)
            const vetted = vetContact(tu.input, messages), why = vetted.status;
            const msg = vetted.reason === 'mismatch'
              // 자릿수는 맞는데 손님 글의 숫자와 다름 — "한 자리 빠졌다"고 하면 틀린 안내(11-27 회귀: 그 말로 6번 사과함)
              ? '[봇에게] 접수하려는 번호가 손님이 쓴 번호와 달라 접수하지 않았어요. 손님이 쓴 번호를 그대로 넣어 다시 접수하세요. 번호를 읽기 어려우면 "번호를 숫자로 한 번만 다시 적어 주시겠어요?"라고만 물어보세요. "자릿수가 틀렸다"·"한 자리 빠졌다"고 말하지 말고, 접수했다고도 말하지 마세요.'
              : {
              need_contact: '[봇에게] 번호나 이메일이 없어 접수하지 않았어요. 연락처를 받은 뒤에 다시 부르세요.',
              check_phone: '[봇에게] 휴대폰 번호 자릿수가 맞지 않아 접수하지 않았어요(010 번호는 11자리). "번호가 한 자리 빠진 것 같아요. 다시 한 번 확인해 주시겠어요?"처럼 다시 물어보고, 접수했다고 말하지 마세요.',
              check_email: '[봇에게] 이메일 주소가 맞지 않아 접수하지 않았어요. "이메일 주소를 다시 한 번 확인해 주시겠어요?"라고 물어보고, 접수했다고 말하지 마세요.',
              confirm_contact: '[봇에게] 이 번호는 손님이 다른 사람·장소의 번호로 말한 것이라 접수하지 않았어요. "견적서와 확인 연락을 이 번호로 드리면 될까요? 아니면 다른 연락처를 남겨 주시겠어요?"라고 물어보고, 접수했다고 말하지 마세요.',
            }[why];
            out = { status: why, message: msg };
            // 보드는 submit_lead 기록의 input을 접수 정보로 읽음 — 받아들이지 않은 연락처가 접수 연락처처럼 보이지 않게 input에서 빼고 rejected에 따로 남김
            const tried = cleanLead(tu.input), rejected = {};
            ['phone', 'email'].forEach((k) => { if (tried[k]) { rejected[k] = tried[k]; delete tried[k]; } });
            meta.tools.push(Object.assign({ name: 'submit_lead', input: tried, status: why }, Object.keys(rejected).length ? { rejected } : {}));
          } else if (tu.name === 'submit_lead') {
            const input = cleanLead(tu.input);   // 손님이 넣은 값 정리(문자·시트·보드 기록 모두 이 값)
            const vet = vetContact(tu.input, messages);   // 한쪽 연락처만 이상하면 그쪽만 빼고 접수
            if (vet.dropPhone) { input.note = [input.note, `챗봇이 적은 번호(${input.phone})는 손님 글과 맞지 않아 뺌`].filter(Boolean).join(' / '); input.phone = ''; }
            if (vet.dropEmail) { input.note = [input.note, '챗봇이 적은 이메일은 손님 글과 맞지 않아 뺌'].filter(Boolean).join(' / '); input.email = ''; }
            if (leadSent && !retryAsNew) input.isUpdate = true;   // (알림이 한 번도 안 간 재전송은 신규로) 모델이 isUpdate를 빠뜨려 같은 손님이 '상담 신청'으로 여러 번 들어가던 일 막기
            else input.isUpdate = false;           // 반대로 첫 접수인데 모델이 isUpdate를 붙이면 '추가 정보'로 들어가 신규가 묻히던 일(11-25 dev 합본 시험)
            leadSent = true;
            const origDate = input.eventDate;
            const fd = fixPastDate(input.eventDate); input.eventDate = fd.date;
            // "일정" 칸(손님 말 그대로)에도 같은 날짜가 있으면 같이 고침 — 한 문자에 연도가 두 가지로 나오던 일
            if (fd.note && fd.date !== origDate && typeof input.datetime === 'string') input.datetime = input.datetime.split(origDate).join(fd.date);
            // 배식 시간도 손님이 말한 근거가 있어야 함(4차 검수 TC-02·06: 손님이 말하지 않은 14:00~17:00이 신규 접수에 들어가고 같은 답에서 '미정'으로 정정 알림)
            // 근거: 손님 말의 시각, 직전 견적 조건의 시작 시각, 이번 계산의 배식 시간 — 없으면 모델이 넣은 시각을 뺌(기본 3시간은 길이로만)
            // 손님이 시간에 대해 마지막으로 '미정'이라고 했으면 예전에 말한 시각·직전 시작 시각도 근거로 보지 않음
            if ((timeState === 'unknown' || (!/\d\s?시|:\d{2}|오전|오후|아침|점심|저녁|낮|정오|자정|noon|[ap]\.?m\b|o'?clock/i.test(userAll) && !(inState.cond && inState.cond.start))) && !calcs.some((c) => c && c.status === 'ok' && c.serveTime)) {
              if (input.serveTime) { delete input.serveTime; meta.leadTimeGuard = true; }
              if (typeof input.datetime === 'string' && /\d{1,2}:\d{2}/.test(input.datetime)) { input.datetime = input.datetime.replace(/\s*\d{1,2}:\d{2}(\s*[~-]\s*\d{1,2}:\d{2})?/g, '').trim(); meta.leadTimeGuard = true; }
            }
            const history = messages.filter((m) => m.role === 'assistant').map((m) => m.content);
            if (resent && input.isUpdate && !leadDraft) {   // 앞서 같은 말로 이미 전달됨 — 담당자에게 같은 알림이 두 번 가지 않게
              meta.tools.push({ name: 'submit_lead', input, status: 'submitted', duplicate: true, resent: true });
              return { type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify({ status: 'already_sent', message: '[봇에게] 손님이 앞서 보낸 것과 같은 내용이라 다시 전달하지 않았어요(이미 담당자에게 전달돼 있음). "앞서 말씀하신 내용은 이미 담당자에게 전달돼 있어요"라고 답하세요.' }) };
            }
            if (leadDraft) meta.leadMergedInRequest = true;   // 같은 요청에서 다시 부른 접수 — 앞 내용과 합쳐 마지막 내용으로 한 번만 보냄(PR #126 코드 검수)
            // 답을 마칠 때 보냄 — 그때의 계산 결과(calcs)·도구 전 글(preTexts)로 견적 줄을 만듦
            queueLead(input, () => ({ dateNote: fd.note, botTexts: [...history, ...preTexts], calcs, history, card: { shown: cardShown || cardSkipped, skipped: cardSkipped } }));
            out = { status: 'accepted', message: LEAD_QUEUED };
            // 날짜가 있으면 그날 직영 여유(보드 '챗봇 상담'에 🟢/🟡/🟠로 표시 + 이후 응대 깊이)
            // 전기 없다는 말이 대화에 있었으면 발전기까지 따져서 판단 (예전엔 빠져서 발전기 모자란 날도 '여유'로 나왔음)
            const allUser = convo.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content).join(' ');
            const powerOff = /전기\s*(가|는|도)?\s*(없|안\s*(돼|되|들어)|불가|모르)|콘센트\s*(가|는)?\s*없/.test(allUser);
            const cap = input.eventDate ? await capacityCheck(input.eventDate, input.menu || '', powerOff) : null;
            const guide = capacityGuide(cap); if (guide) out = Object.assign({}, out, { note: guide });
            // 연락처와 함께 온 질문을 접수 인사로 덮어 버리는 일이 잦아서 도구 결과에 다시 짚어 줌
            out = Object.assign({}, out, { reminder: '[봇에게] 손님의 마지막 말에 질문(결제·가격·가능 여부 등)이 있었다면 답의 첫 줄에서 그 질문에 먼저 답한 뒤 접수 안내를 하세요.' });
            if (cap) leadCapLevel = cap.level;   // 상담 기록(meta.tools)은 실제로 보낼 때 한 건만 남김 — 그때 여유 표시도 같이
            meta.lead = true;
            leadKind = leadKind === 'new' || !input.isUpdate ? 'new' : input.changes || leadKind === 'change' ? 'change' : 'update';   // 답 끝 접수 표시 줄 고르기
          } else {
            out = { error: 'unknown tool' };
          }
          return {
            type: 'tool_result',
            tool_use_id: tu.id,
            content: JSON.stringify(out),
          };
        };
        // 계산을 먼저 다 끝낸 뒤 접수(같은 답에서 둘 다 부르면 접수 문자에 새 견적이 실리게), 접수끼리는 차례로(두 번째가 '추가 정보'가 되게)
        const done = {};
        await Promise.all(toolUses.filter((tu) => tu.name !== 'submit_lead').map(async (tu) => { done[tu.id] = await runTool(tu); }));
        for (const tu of toolUses.filter((t) => t.name === 'submit_lead')) done[tu.id] = await runTool(tu);
        const results = toolUses.map((tu) => done[tu.id]);

        convo.push({ role: 'user', content: results });
        continue; // 결과를 넣고 한 번 더 AI에게 물어본다
      }

      await flushLead();   // 이번 요청에서 모아 둔 접수를 최종 내용으로 한 번 전달(이번 계산 결과까지 반영)
      // 도구 없이 바로 답한 경우 → 최종 답변 반환
      // 도구 전에 쓴 글 중 마지막 답에 이미 같은 말이 있는 문장은 뺌(같은 합계·"접수됐어요"가 두 번 보이던 문제)
      const finalText = data.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      const key = (s) => s.replace(/[\s*#😊🙂🎉😅📞👍✅!.,~?]/g, '');
      const finalKey = key(finalText);
      // 같은 내용을 다른 말로 두 번 쓴 문단 거르기: 두 글자 묶음 겹침 비율(같은 뜻 중복 0.7~0.8 / 다른 내용 0~0.1, 시험 대화로 잼)
      const grams = (s) => { const k = key(s), g = new Set(); for (let j = 0; j < k.length - 1; j++) g.add(k.slice(j, j + 2)); return g; };
      const finalGrams = finalText.split('\n').filter((l) => key(l).length >= 10).map(grams);
      const nearDup = (l) => { const A = grams(l); if (A.size < 9) return false; return finalGrams.some((B) => { let n = 0; for (const x of A) if (B.has(x)) n++; return n / Math.min(A.size, B.size) >= 0.6; }); };
      const ANNOUNCE = /접수|견적.{0,4}(나왔|뽑아|내\s*드릴)|계산해|확인해 드릴게요|정리해 드릴게요|감사해요!?$|감사합니다!?$/;
      const keptPre = preTexts.map((p) => p.split('\n').filter((l) => {
        const k = key(l); if (!k) return true;
        // "접수할게요" 같은 알림 줄은 빼되, "네, 카드 결제 가능해요! 접수할게요"처럼 질문 답이 섞인 줄은 남김
        if (ANNOUNCE.test(l.trim()) && l.trim().length < 60 && !/가능|돼요|됩니다|어려|안\s*돼|있어요|없어요/.test(l)) return false;
        if (k.length >= 6 && finalKey.includes(k)) return false;
        return !nearDup(l);   // 도구 전 글과 최종 글이 같은 내용이면 최종 글만
      }).join('\n').trim()).filter(Boolean);
      let reply = [...keptPre, finalText]
        .join('\n\n')
        .replace(/<br\s*\/?>/gi, '\n')                   // 답에 <br>이 글자 그대로 보이던 것
        .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/gm, '')   // 채팅창에 그대로 보이는 구분선 줄 제거
        .replace(/^\s*>\s?/gm, '')                       // 인용 기호(>)도 그대로 보여서 제거
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      // 계산기 없이 지어낸 금액 막기(절대 규칙): 10만 원 이상 금액이 이번 계산 결과·앞선 답·손님 말·메뉴판·매뉴얼 어디에도 없으면 그 문장을 뺌
      // (11-23 실무자 시험: "츄러스+회오리감자 100인분이면 약 40만 원 안팎" — 계산기 없이 어림한 틀린 금액)
      {
        const known = new Set();
        const addNums = (s) => amounts(s).forEach((n) => [1, 0.1].forEach((k) => known.add(Math.round(n * k))));
        // 연락처 카드 전(ask)에는 이번 계산 금액을 아무것도 인정하지 않고, 건너뛴 손님(range)에는 대략 금액 한 숫자만 — 항목 금액이 새지 않게
        calcs.forEach((c) => (c._min ? [c.minimum, c.short] : c._gate === 'ask' ? [] : c._gate === 'range' ? c._rough : [c.subtotal, c.foodValue, c.minimum, c.short,
          ...Object.values(c.costs || {}), ...(c.items || []).map((i) => i.amount)]).forEach((n) => {
          if (Number(n) > 0) [1, 0.1].forEach((k) => known.add(Math.round(Number(n) * k)));   // 부가세 액수(10%)까지만 — 부가세 포함 금액은 손님에게 말하지 않음(대표 결정 11-25)
        }));
        messages.forEach((m) => addNums(typeof m.content === 'string' ? m.content : ''));
        addNums(menuText); addNums(SYSTEM_KNOWLEDGE);
        let dropped = false;
        const cleaned = reply.split('\n').map((line) => {
          if (!amounts(line).some((n) => n >= 100000 && !known.has(Math.round(n)))) return line;
          const keep = line.split(/(?<=[.?!。])\s+/).filter((sen) => !amounts(sen).some((n) => n >= 100000 && !known.has(Math.round(n))));
          dropped = true;
          return keep.length ? keep.join(' ') : null;
        }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
        if (dropped && calcs.some((c) => c._gate)) {
          reply = cleaned;   // 카드 문장·대략 금액 안내가 뒤에 붙으므로 "계산해 드릴게요" 문장은 붙이지 않음
          meta.amountGuard = true;
        } else if (dropped) {
          // 부가세 포함 금액을 물은 답에서 빠진 것이면 부가세 안내 문장으로(계산해 드린다는 말은 맞지 않음)
          const vatAsk = /부가세|vat|tax/i.test(String((messages[messages.length - 1] || {}).content || ''));
          reply = (cleaned ? cleaned + '\n\n' : '') + (vatAsk ? (english ? 'All amounts exclude VAT. The 10% VAT is listed separately on the written quote.' : '안내 금액은 모두 부가세 별도예요. 부가세 10%는 견적서에 따로 적어 드려요.') : english ? 'Once the menu and quantity are set, I will calculate the exact amount right away.' : '메뉴와 인분을 정해 주시면 정확한 금액은 계산기로 바로 계산해 드릴게요.');
          meta.amountGuard = true;   // 상담 기록에서 이 장치가 걸린 답을 찾을 수 있게
        }
      }
      // 조율·확인이 필요한 답은 접수로 이어지게(전화로 넘기지 않음): 아직 번호를 안 받았고 이번 대화에서 연락처를 물은 적도 없으면 한 줄 붙임
      // (규칙 글만으로는 "인원·지역 알려 주세요"로 끝나는 경우가 있어 서버에서 보장)
      const userTexts = convo.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content).join(' ');
      const hasPhone = own.phones.length > 0 || own.emails.length > 0 || meta.lead;   // 이메일·회사 유선도 연락처로 봄
      const askedBefore = messages.some((m) => m.role === 'assistant' && /연락처|1877-6901/.test(String(m.content || '')));
      // "담당자 확인" 말이 목록 줄(- · •)에만 있으면 원칙 설명 같은 글이라 붙이지 않음(내부 지침 질문 답 끝에 연락처 요청이 붙던 일)
      const consultLine = reply.split('\n').some((l) => /담당자.{0,20}(확인|조율)/.test(l) && !/^\s*([-·•*]|\d+\.)\s/.test(l));
      // 견적이 한 번이라도 나온 대화에서만 붙임 — "노란색 차 있어요?" 같은 가벼운 문의에 곧바로 연락처를 묻던 일(11-23 실무자 시험)
      const quoteShown = /합계/.test(reply) || messages.some((m) => m.role === 'assistant' && /합계/.test(String(m.content || '')));
      if (!hasPhone && !gate && !askedBefore && consultLine && quoteShown && !/연락처|1877-6901/.test(reply)) {
        reply += '\n\n담당자가 확인해서 연락드릴 수 있게, 성함(회사명)과 연락처를 남겨 주시겠어요?';
      }
      // 연락처 요청은 한 대화에 한 번만: 앞 답에서 이미 물었고 아직 번호가 없으면 이번 답의 연락처 요청 줄을 뺌
      // (매뉴얼에 "한 번만"이 있어도 다시 계산할 때마다 또 묻던 일 — 손님이 진행 의사를 밝힌 답은 예외)
      // 모델이 "연락처만 남겨 주시겠어요?", 목록 줄 "- 연락처(휴대폰 번호)"처럼 모양을 바꿔 다시 묻던 일 → 연락처를 말하는 문장이면 모양과 상관없이 봄
      // "남겨 주시면 접수해 드릴게요"처럼 '연락처' 없이 번호를 다시 조르던 말도 포함(실제 상담 시험 55·70)
      const CONTACT = /연락처|휴대폰\s?번호|핸드폰\s?번호|전화\s?번호|번호를?\s?남겨|남겨\s?주신\s?번호|남겨\s?주(시면|세요|시겠).{0,12}(접수|연락)|contact (info|information|details|number)|phone number/i;   // 영어 손님 답도(연락처 카드 시험 CC-09)
      const askedContact = messages.some((m) => m.role === 'assistant' && CONTACT.test(String(m.content || '')));
      // 손님 마지막 말(글자). 바깥 lastUser(메시지 객체)와 이름이 같아 상담 기록에 손님 말이 빠지던 일(11-19~11-23) → 이름 분리
      const lastUserText = String((convo.filter((m) => m.role === 'user' && typeof m.content === 'string').pop() || {}).content || '');
      // 앞 답이 진행 질문(NEXT_STEP)으로 끝났고 손님이 "네/그걸로" 등으로 받았으면 진행 의사로 봄
      const NEXT_STEP = '이 구성으로 진행하실까요? 메뉴나 인원을 바꾸시려면 말씀해 주세요.';
      const prevBot = String((messages.filter((m) => m.role === 'assistant').pop() || {}).content || '');
      // "진행하게 되면 연락드리겠습니다"·"문의드리려고 연락드렸습니다" 같은 말은 진행 의사가 아님 → 분명한 말만
      const wantsGo = /(진행|예약|계약)\s?(할게|할께|하겠|해\s?주|해\s?줘|부탁|하고\s?싶|원해|할래|합시다)|예약할|확정\s?(할게|할께|하겠|해\s?주|이죠|인가요|으로\s?할)|접수\s?(해|부탁)|그걸로\s?할|이걸로\s?할/.test(lastUserText)
        || (prevBot.includes(NEXT_STEP) && /^\s*(네|넵|예|응|ㅇㅇ|ㅇㅋ|오케이|좋|그걸로|이걸로|그렇게|그래)/.test(lastUserText));
      // 챗봇이 "진행을 위해 아래 두 가지만 알려 주세요"처럼 진행 절차로 묻는 답이면 손님이 진행 의사를 보인 것 → 지우지 않음
      // (운영 시험 11-23: 연락처 줄만 지워져 "두 가지" 뒤에 성함 한 줄만 남음)
      const proceedAsk = /(진행|접수|예약|확정)(을|를)?\s?위해|진행하시려면|접수하시려면|진행해\s?드릴\s?수\s?있게/.test(reply);
      // 견적이 아직 없는 가벼운 문의("노란색 차 있어요?")에 모델이 바로 연락처를 묻는 것도 뺌 — 손님이 전화·연락을 원한 경우는 빼지 않음(11-23 실무자 시험)
      const casualAsk = !quoteShown && !/전화|통화|연락\s?(주|달|부탁|해)/.test(lastUserText);
      // 연락처 카드 대화(gate)에서는 모델이 쓴 연락처 요청 문장을 늘 뺌 — 카드가 받고, 건너뛴 손님에게는 다시 조르지 않음
      if (!hasPhone && (askedContact || casualAsk || gate) && !wantsGo && !proceedAsk) {
        // 연락처를 말하는 목록 줄은 통째로, 일반 줄은 그 문장만 빼고 나머지 문장은 남김
        reply = reply.split('\n').map((l) => {
          if (!CONTACT.test(l)) return l;
          if (/^\s*([-·•*]|\d+\.)\s/.test(l)) return null;
          const rest = l.split(/(?<=[.?!])\s+/).filter((s) => !CONTACT.test(s)).join(' ').trim();
          return rest || null;
        }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
        // 연락처를 다시 묻지 않는 대신, 견적만 보여 주고 끝나 손님이 다음에 뭘 할지 모르는 일이 없게 진행 질문으로 마무리
        // 모델이 같은 진행 질문을 이미 썼으면(마침표로 끝나 '?' 판정에 안 걸림) 다시 붙이지 않음
        if (/합계/.test(reply) && !/[?？]\s*$/.test(reply) && !/진행하실(까요|지|래요)|진행할까요|진행하시겠어요/.test(reply) && !/(알려|말씀해)\s?주세요[.!]?\s*$/.test(reply)) reply += '\n\n' + NEXT_STEP;   // "어느 쪽으로 할지 알려 주세요."로 끝난 답에도 또 붙던 일(11-23)   // "진행하실지 알려 주세요"로 이미 물었는데 또 붙던 일(HKM-FS-09)
      }
      // 견적을 보여 준 답에 배식 시간 범위(시작~끝)가 없으면 합계 줄 아래에 한 줄 붙임 — 시작 시각만 안내하고 끝 시각이 빠지던 일(이슈 #86)
      {
        const sc = calcs.filter((c) => c && c.status === 'ok' && c.serveTime && !c._gate).pop();
        if (sc && /\*\*(합계|Total)/i.test(reply)) {
          const end = sc.serveTime.split('~')[1], eh = Number(end.slice(0, 2)), em = end.slice(3);
          const endShown = reply.includes(end) || (em === '00' && new RegExp('(^|\\D)' + eh + '\\s?시|[~\\-–]\\s?' + eh + '(\\D|$)').test(reply));
          if (!endShown) {
            const line = english ? `Serving time: ${sc.serveTime} (${sc.serveHoursDefault ? 'standard 3 hours' : sc.serveHours + ' hours'})` : `배식 ${sc.serveTime} (${sc.serveHoursDefault ? '기본 제공 3시간' : sc.serveHours + '시간'})`;
            const ls = reply.split('\n'); let at = -1; ls.forEach((l, k) => { if (/\*\*(합계|Total)/i.test(l)) at = k; });
            ls.splice(at + 1, 0, line); reply = ls.join('\n'); meta.serveTimeGuard = true;
          }
        }
      }
      // 메뉴별 최소 수량("각 50인분부터 주문 가능")을 먼저 꺼낸 문장은 뺌 — 여러 메뉴를 조금씩 시켜도 되는 것으로 오해(이슈 #85).
      // 손님이 최소를 물었거나, 이번 계산이 메뉴별 최소 미달(below_min_servings)이면 그대로 둠(내부 검증·실제 주문 기준은 그대로)
      if (!/최소|몇\s?(인분|잔|개)\s?(부터|이상)|minimum/i.test(lastUserText) && !calcs.some((c) => c && c.status === 'below_min_servings')) {
        const PER_MENU_MIN = /(?:50|100|200)\s?(?:인분|잔|개|명)\s?(?:부터|이상(?:부터|이어야|\s?주문)|\s?단위)|(?:from|minimum(?: of)?|at least)\s?(?:50|100|200)\s?(?:servings|cups|portions)/i;
        const cut = reply.split('\n').map((l) => {
          if (!PER_MENU_MIN.test(l) || /\*\*(합계|Total)|×/.test(l)) return l;
          return l.split(/(?<=[.?!])\s+/).filter((sn) => !PER_MENU_MIN.test(sn)).join(' ').trim() || null;
        }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
        if (cut && cut !== reply) { reply = cut; meta.perMenuMinGuard = true; }
      }
      // 대략 금액만 보여 주는 답(연락처 카드를 건너뜀)에서 모델이 따로 쓴 "금액은 부가세 별도예요" 문장도 뺌 — 손님이 부가세를 물었을 때는 그대로(테스터 G06-102SKIP)
      if (calcs.some((c) => c && c._gate === 'range') && !/부가세|vat|tax/i.test(lastUserText)) {
        const cut = reply.split('\n').map((l) => { if (!/부가세\s?별도|VAT\s?(excluded|not included)/i.test(l) || /대략|합계|Total|about [\d,]+ KRW/i.test(l)) return l; return l.split(/(?<=[.?!])\s+/).filter((sn) => !/부가세\s?별도|VAT\s?(excluded|not included)/i.test(sn)).join(' ').trim() || null; }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
        if (cut) reply = cut;
      }
      // 전기를 모른다고 한 손님에게 "전기는 가능한 것으로 보고"라고 하지 않음 — 계산은 가능 기준이지만 확정이 아님을 말함
      if (powerUnknownSaid) { const fixedP = reply.replace(/전기(는|도)?\s?(연결\s?|사용\s?)?가능한?\s?것으로\s?(보고|잡고|가정하고|두고)/g, '전기는 확인 전이라 연결 가능 기준으로')
        // "전기는 모르셔도 괜찮아요. 가능한 것으로 보고 계산해 둔 상태라…"처럼 전기라는 말이 앞 문장에 있는 경우도(이슈 #113 재현)
        .split('\n').map((l) => (/전기/.test(l) ? l.replace(/(^|[.!?]\s+)가능한?\s?것으로\s?(보고|잡고|가정하고|두고)/g, '$1연결 가능 기준으로') : l)).join('\n');
        if (fixedP !== reply) { reply = fixedP; meta.powerWordingGuard = true; } }
      // 한 답 안에서 같은 문장이 두 번 나오면 뒤의 것을 뺌(2차 실무 검수: "아래 4가지만 알려 주세요."가 한 줄에 두 번)
      { const seen = new Set(); let dup = false; reply = reply.split('\n').map((l) => { if (/^\s*([-·•*└]|\d+\.)/.test(l) || /\*\*/.test(l)) return l; const out = l.split(/(?<=[.?!])\s+/).filter((sn) => { const k = sn.replace(/[\s.!?~,]/g, ''); if (k.length < 8) return true; if (seen.has(k) || [...seen].some((p) => p.length > k.length && p.endsWith(k))) { dup = true; return false; } seen.add(k); return true; }).join(' '); return out; }).join('\n').replace(/\n{3,}/g, '\n\n').trim(); if (dup) meta.dupSentenceGuard = true; }
      // "제가 임의로 말씀드릴 수 없어요"처럼 챗봇 사정을 말한 문장은 뺌(2차 실무 검수) — 서비스 조건 설명은 안내문에 맡김
      { const SYS = /제가\s?임의로|임의로\s?(말씀|안내|정해|드리)|정해진\s?기준이\s?없어/; if (SYS.test(reply)) { const cut = reply.split('\n').map((l) => (!SYS.test(l) ? l : l.split(/(?<=[.?!])\s+/).filter((sn) => !SYS.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim(); if (cut) { reply = cut; meta.sysWordingGuard = true; } } }
      // 합계 줄에 모델이 습관으로 붙인 "부가세 별도"를 뺌(사용자 결정 12-01 — 합계를 다시 안내할 때 되살아나던 일)
      reply = reply.split('\n').map((l) => (/\*\*\s?(합계|Total)|대략\s*\**\s*\d|about [\d,]+ KRW/i.test(l) ? l.replace(/\(\s*(부가세|VAT)\s?(별도|excluded|not included)\s*\)/gi, '').replace(/(부가세|VAT)\s?(별도|excluded|not included)\s*[,·]\s*/gi, '').replace(/\s*[,·]\s*(부가세|VAT)\s?(별도|excluded|not included)/gi, '').replace(/\s+$/, '') : l)).join('\n');
      // 할인·가격 문의에 메뉴·인원을 줄이자고 먼저 권한 문장은 뺌(이슈 #83 실무 검수) — 손님이 줄이는 방법을 물었을 때는 그대로
      if (/할인|깎|비싸|비쌉|저렴|싸게|네고|DC|discount|cheaper|expensive/i.test(lastUserText) && !/줄이|줄여|빼면|빼고|적게|낮추|다른\s?(메뉴|세트)|reduce|fewer|smaller/i.test(lastUserText)) {
        const DOWNSELL = /(인원|인분|수량|잔\s?수|메뉴|옵션|세트)[^.?!\n]{0,24}(줄이|줄여|낮추|빼시|빼면|조정하시면|조절하시면)|(실속|간편)\s?세트[^.?!\n]{0,16}(바꾸|변경|낮추)[^.?!\n]{0,10}(면|시면)|더\s?저렴한\s?(메뉴|세트|구성)|reduc(e|ing) (the )?(headcount|servings|menu)/i;
        const cut = reply.split('\n').map((l) => {
          if (!DOWNSELL.test(l) || /\*\*(합계|Total)|×/.test(l)) return l;
          return l.split(/(?<=[.?!])\s+/).filter((sn) => !DOWNSELL.test(sn)).join(' ').trim() || null;
        }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
        if (cut && cut !== reply) { reply = cut; meta.downsellGuard = true; }
      }
      // 최소 수량·최소 주문 금액 미달을 "계산이 어렵다"고 돌려 말하면 진행 자체가 안 되는 조건임이 전해지지 않음 → "진행이 어려워요"로(이슈 #85 실무 검수)
      if (calcs.some((c) => c && (c.status === 'below_min_servings' || c.status === 'below_minimum'))) {
        const fixed = reply.replace(/(계산|견적)(이|을|은|도|해)?\s?(내기|드리기|내\s?드리기)?(가|는)?\s?(어려워요|어렵습니다|어려울 것 같아요|힘들어요|안 돼요)/g, '진행이 어려워요');
        if (fixed !== reply) { reply = fixed; meta.minWordingGuard = true; }
      }
      // 비표준 음료 구성 견적: 손님 희망 구성과 임시 기준 세트를 구분하는 줄이 없으면 합계 줄 위에 한 줄 넣음(이슈 #87 실무 검수)
      {
        const dc = calcs.filter((c) => c && c.status === 'ok' && c.drinkWish && !c._gate).pop();
        if (dc) {
          const key = dc.drinkBasis.replace(/\(.*$/, '');   // 예: 간편세트
          const item = (dc.items || []).find((i) => i.name.startsWith(key));
          const ls = reply.split('\n'), at = ls.findIndex((l) => l.includes(key) && /×|원/.test(l));
          if (item && item.contents && at >= 0 && /^\s*└/.test(ls[at + 1] || '') && !/희망 구성/.test(ls[at + 1]) && ls[at + 1].replace(/\s/g, '') !== ('└' + item.contents).replace(/\s/g, '')) {
            ls[at + 1] = '└ 기본 구성: ' + item.contents; reply = ls.join('\n'); meta.drinkContentsGuard = true;
          }
        }
        const wishLine = dc ? `희망 구성: ${dc.drinkWish} (${dc.drinkBasis} 기준 임시 견적 · 담당자 확인 후 확정)` : '';
        if (dc && /희망\s?구성/.test(reply)) {
          const before = reply;
          reply = reply.split('\n').map((l) => (/희망\s?구성/.test(l) ? (l.match(/^\s*([-·•*└]\s*)?/)[0] + wishLine) : l)).join('\n');
          if (reply !== before) meta.drinkWishFixGuard = true;
        } else if (dc && /\*\*(합계|Total)/i.test(reply) && !/임시 견적|임시 계산/.test(reply)) {
          const ls = reply.split('\n'), at = ls.findIndex((l) => /\*\*(합계|Total)/i.test(l));
          ls.splice(at, 0, wishLine);
          reply = ls.join('\n'); meta.drinkWishGuard = true;
        }
      }
      // 출력물·현수막·배너 문의면 "상단·중앙은 기본(서비스)"을 답 첫머리에 보장(11-23 사용자 의견 — 매뉴얼만으로는 8번 중 2번 빠짐)
      if (/출력물|인쇄물|현수막|배너/.test(lastUserText) && !english && !/상단·?\s?중앙/.test(reply.split('\n').filter((l) => l.trim()).slice(0, 3).join('\n'))) reply = '상단·중앙 현수막은 기본으로 들어가요(서비스).\n\n' + reply;   // 첫 세 줄 안에 없으면(아래쪽에만 있어도) 맨 앞에
      // 커피 세트를 고르라고 나열한 답에 세트 메뉴판 사진 보장(11-27 사용자 대화 — 매뉴얼만으로는 6번 중 1번만 붙음). 한 대화에서 한 번만
      if (!english && (reply.match(/실속\s?세트|간편\s?세트|베이직\s?세트|클래식\s?세트/g) || []).filter((v, i, a) => a.indexOf(v) === i).length >= 2
        && !/menu-coffee-(set|classic)-chat\.jpg/.test(reply) && !messages.some((m) => m.role === 'assistant' && typeof m.content === 'string' && /menu-coffee-set-chat\.jpg/.test(m.content))) {
        reply += '\n\n![커피·음료 세트 메뉴판](/images/menus/menu-coffee-set-chat.jpg)';
      }
      // 커피 세트를 소개하는 답(간편·베이직·클래식을 나열, 아직 견적 전)에서 실속(2종)이 빠지면 메뉴판 값으로 채우고, 간식도 함께 주문할 수 있다는 안내와 간식 메뉴판을 한 대화에 한 번 붙임(이슈 #84)
      // 세트를 이미 정해 견적을 받은 답에는 붙이지 않음(선택 질문을 반복하지 않게). 간식은 권하기만 하고 견적에 넣지 않음
      if (!english && /간편/.test(reply) && /베이직/.test(reply) && /클래식/.test(reply) && !calcs.some((c) => c && c.status === 'ok')) {
        if (!/실속/.test(reply)) {
          const vs = ((await getMenuData()).menus || []).find((m) => /^실속세트/.test(m.name));
          const ls = reply.split('\n'), at = ls.findIndex((l) => /간편/.test(l));
          if (vs && at >= 0) {
            const bullet = (ls[at].match(/^\s*(?:[-·•*]|\d+\.)\s+/) || [''])[0].replace(/\d+\./, '-');
            ls.splice(at, 0, `${bullet}실속세트(2종) — 1잔 ${Number(vs.price).toLocaleString('ko-KR')}원${vs.note ? ` (${seasonNote(vs.note)})` : ''}`);
            reply = ls.join('\n'); meta.valueSetGuard = true;
          }
        }
        const snackShown = /menu-snack-chat\.jpg/.test(reply) || messages.some((m) => m.role === 'assistant' && typeof m.content === 'string' && /menu-snack-chat\.jpg/.test(m.content));
        if (!snackShown) {
          reply += (/간식/.test(reply) ? '' : '\n\n커피와 함께 간식도 같이 주문하실 수 있어요. 커피에는 츄러스를 곁들이는 조합을 추천드려요(다른 간식으로 고르셔도 돼요).') + '\n\n![간식·분식·디저트 메뉴판](/images/menus/menu-snack-chat.jpg)';
          meta.snackSuggest = true;
        }
        // 클래식 15종 메뉴판도 함께(12-01 실무 검수) — 한 대화에 한 번
        if (!/menu-coffee-classic-chat\.jpg/.test(reply) && !messages.some((m) => m.role === 'assistant' && typeof m.content === 'string' && /menu-coffee-classic-chat\.jpg/.test(m.content))) {
          const img = '![커피·음료 15종 메뉴판](/images/menus/menu-coffee-classic-chat.jpg)';
          reply = /menu-coffee-set-chat\.jpg\)/.test(reply) ? reply.replace(/(!\[[^\]]*\]\((?:\/images\/menus)?\/menu-coffee-set-chat\.jpg\))/, '$1\n\n' + img) : reply + '\n\n' + img;
        }
      }
      // 대표번호는 손님이 전화·통화를 원하거나, 연락이 안 온다·급하다고 하거나, 번호를 안 남기겠다·삭제해 달라고 할 때만
      // (실제 상담 시험: 작별 인사·진행 상황 질문·이탈 손님 답 끝에 "대표번호로도 문의하실 수 있어요"가 습관처럼 붙던 일)
      const PHONE_OK = /전화|통화|연락\s?(이|을|도)?\s?(안|없|못|주)|급(해|하|한|히)|번호.{0,8}(싫|안\s?남|못\s?남|말고|부담)|남기기\s?(싫|어렵|부담)|삭제|지워|대표\s?번호|사무실\s?번호|고객\s?센터|(연락처|번호)\s?(좀|뭐|알려|어떻게|있)/;
      if (/1877-6901/.test(reply) && !PHONE_OK.test(lastUserText)) {
        reply = reply.split('\n').map((l) => {
          if (!/1877-6901/.test(l)) return l;
          const rest = l.split(/(?<=[.?!])\s+/).filter((s) => !/1877-6901/.test(s)).join(' ').trim();
          return rest || null;
        }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim() || reply;
      }
      // 연락처 카드: 이번에 금액을 막았으면(ask) 정해진 카드 문장 + 화면에 카드, 건너뛴 손님(range)은 처음 한 번만 안내 문장 + '견적서 받기' 버튼
      // (카드 문장에 '연락처'가 있어 다음 답부터는 연락처 재요청이 빠짐 — 한 번만 묻기와 같은 장치)
      let card = null, minBlock = false;
      // ── 최소 주문 미달이 아직 풀리지 않은 상태(이슈 #85) ──
      // 이번 계산이 미달이거나(뒤에 정상 계산 없음), 이번에 계산이 없고 직전 상태·답이 미달이면: 카드·견적서 받기·대략 금액 버튼·연락처 요청 없이 미달 안내만
      const okNow = calcs.some((c) => c && c.status === 'ok');
      const minNow = calcs.some((c) => c && (c.status === 'below_minimum' || c.status === 'below_min_servings'));
      const lastBotMin = String(([...messages].reverse().find((m) => m.role === 'assistant') || {}).content || '');
      const minBefore = ['below_minimum', 'below_min_servings'].includes(inState.quote) || (!inState.quote && /최소\s?주문[^\n]{0,80}(모자라|부족|못\s?미치)|최소\s?\d+\s?(인분|잔)부터/.test(lastBotMin) && !/\*\*(합계|Total)/.test(lastBotMin));
      minBlock = !meta.lead && !okNow && (minNow || (minBefore && !calcs.length));
      if (minBlock) {
        meta.minBlock = true;
        // 모델이 쓴 연락처·견적서 받기·담당자 연결 유도 문장은 뺌(미달 안내와 진행 방법은 남김)
        const NUDGE = /(연락처|전화번호|휴대폰|번호|이메일)[^.?!\n]{0,30}(남겨|알려|주시|주세요|부탁)|견적서\s?받기|대략\s?금액만|대략\s?금액을?[^.?!\n]{0,20}(보여|알려|안내)|담당자(가|에게|와)[^.?!\n]{0,20}(연결|연락|확인해\s?(드|안내))/;
        reply = reply.split('\n').map((l) => (!NUDGE.test(l) ? l : /^\s*([-·•*]|\d+\.)\s/.test(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !NUDGE.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim() || reply;
      } else if (gate && !meta.lead) {
        const askNow = calcs.some((c) => c._gate === 'ask' && !c._wait), rangeNow = calcs.some((c) => c._gate === 'range');
        // 조건을 먼저 묻는 답(카드 전): 모델이 쓴 연락처 요청 문장은 뺌 — 조건이 모인 뒤 카드가 받음
        if (gate === 'ask' && !askNow && !cardShown && calcs.some((c) => c._wait)) {
          reply = reply.split('\n').map((l) => (!CONTACT.test(l) ? l : /^\s*([-·•*]|\d+\.)\s/.test(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !CONTACT.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim() || reply;
        }
        // 조건을 물은 답(카드 전) 다음 턴에 모델이 계산을 다시 부르지 않았어도 카드를 띄움 — 손님이 "몰라요"라고 한 뒤 견적 흐름이 멈추던 일(2차 실무 검수 TC-02)
        const lastBotTxt = String(([...messages].reverse().find((m) => m.role === 'assistant') || {}).content || '');
        // 조건을 물은 다음 턴에 모델이 견적을 다시 계산하지 않아도 카드를 띄우는 것은, 서버 상태로 확인된 유효한 견적(최근 계산 ok·최소 주문 통과)이 있을 때만(리뷰 #107-2)
        // 상태가 없는 화면, 최소 미달·메뉴 미정·계산 전, 손님이 거절·취소한 말에는 띄우지 않음
        // 기다리던 조건마다 손님이 "모른다·미정"이라고 답했을 때만(물어본 것만으로는 안 됨 — 이슈 #121). 값을 말했으면 다음 계산에서 판단
        const waitedBefore = (inState.quote === 'ok' || inState.quote === 'wait') && Array.isArray(inState.asked) && inState.asked.length > 0 && !calcs.length && !cardShown
          && inState.asked.every((a) => condUnknown.has(a) || ((inState.askN || {})[a] || 0) >= 2)   // 2번 물어도 답이 없으면 미정으로 넘김
          && !/안\s?할|취소|그만|다음에|됐어요|안\s?하겠|보류|다시\s?생각/.test(lastUserText);
        if (gate === 'ask' && waitedBefore) {
          // 2번 물어도 답이 없어 미정으로 넘긴 조건은 이번 답에서 다시 묻지 않음(목록 줄·"알려 주세요" 문장·"아래 N가지" 머리말)
          const gaveUpN = inState.asked.filter((a) => !condUnknown.has(a));
          if (gaveUpN.length) { reply = stripCondAsk(reply, gaveUpN); meta.condGaveUp = gaveUpN; }
          reply = reply.split('\n').map((l) => (!CONTACT.test(l) ? l : /^\s*([-·•*]|\d+\.)\s/.test(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !CONTACT.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
          reply = (reply ? reply + '\n\n' : '') + (english ? CARD_LINE.en : CARD_LINE.ko); card = 'ask'; meta.cardAfterWait = true;
        } else if (gate === 'ask' && !calcs.length && !cardShown && inState.quote === 'wait') {
          // 행사 조건을 아직 기다리는 중인데 계산 없이 답한 턴: 모델이 직접 쓴 연락처 요청도 뺌(카드·본문 요청 모두 같은 기준 — 이슈 #121)
          const cut = reply.split('\n').map((l) => (!CONTACT.test(l) ? l : /^\s*([-·•*]|\d+\.)\s/.test(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !CONTACT.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
          if (cut && cut !== reply) { reply = cut; meta.contactHeldForConditions = true; }
          // 기다리는 조건(아직 2번 안 물었고 답도 없는 것)을 모델이 다시 묻지 않았으면 서버가 한 줄로 물음 — 실제 모델이 엉뚱한 것(이미 받은 주소)만 되물어 흐름이 멈추던 일
          const waitingN = (inState.asked || []).filter((a) => !condUnknown.has(a) && ((inState.askN || {})[a] || 0) < 2 && COND_ASKED[a]);
          const notAsked = waitingN.filter((a) => !COND_ASKED[a].test(reply));
          if (notAsked.length && !english) {
            const L = { '행사 날짜': '행사 날짜', '행사 장소 정확한 주소': '행사 장소(시·구)', '배식 시작 시각(기본 제공 3시간)': '배식 시작 시각', '전기(220V) 연결 가능 여부': '220V 전기 연결 가능 여부' };
            reply = (reply ? reply + '\n\n' : '') + `견적을 마무리하려면 ${notAsked.map((a) => L[a]).join('·')}도 알려 주시겠어요? (모르시면 비워 두셔도 돼요)`;
            meta.condReask = notAsked;
          }
        } else if (gate === 'ask' && (askNow || cardShown)) {
          // 2번 물어 미정으로 넘긴 조건은 카드를 띄운 뒤에도 다시 묻지 않음
          const gaveUpC = Object.keys(inState.askN || {}).filter((a) => inState.askN[a] >= 2 && !condUnknown.has(a) && COND_KW[a]);
          if (gaveUpC.length) { const s = stripCondAsk(reply, gaveUpC); if (s && s !== reply) { reply = s; meta.condGaveUpStrip = true; } }
          // 카드를 이미 본 손님이 답하지 않고 질문을 이어 가면 큰 카드를 다시 띄우지 않고 작은 버튼 두 개만(시험 세션: 카드 반복 31/35)
          // 단, 손님이 진행하겠다고 하면 큰 카드를 다시 띄우고 모델의 연락처 요청 글은 그대로 둠
          // (그 글에서 연락처 줄만 빼면 "아래 두 가지만" 뒤에 한 줄만 남음 — 11-23과 같은 모양, CC3-01)
          const goNow = wantsGo || proceedAsk;
          card = cardShown && !goNow ? 'mini' : 'ask';
          // 그 밖에는 카드가 받으니 모델이 쓴 연락처 요청 문장을 뺌(카드와 이중 요청 — FC-FS-08)
          if (!goNow) reply = reply.split('\n').map((l) => {
            if (!CONTACT.test(l)) return l;
            if (/^\s*([-·•*]|\d+\.)\s/.test(l)) return null;
            return l.split(/(?<=[.?!])\s+/).filter((s) => !CONTACT.test(s)).join(' ').trim() || null;
          }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
          if (askNow && !cardShown) reply = (reply ? reply + '\n\n' : '') + (english ? CARD_LINE.en : CARD_LINE.ko);
        } else if (gate === 'range') {
          card = 'reopen';
          const rangeLineBefore = messages.some((m) => m.role === 'assistant' && (m.content.includes(RANGE_LINE.ko) || m.content.includes(RANGE_LINE.en)));
          if (rangeNow && !rangeLineBefore && !/\[견적서 받기\]|\[Get quote\]/.test(reply)) {
            // 모델이 같은 뜻("항목별 금액은 번호나 이메일을 남겨 주시면…")을 먼저 썼으면 그 문장은 빼고 서버 문장 하나만(테스터 G06·G07-102SKIP)
            const SAME = /(항목별|자세한|정확한)\s?(금액|견적)[^.?!\n]{0,40}(번호|이메일|연락처|견적서\s?받기)|(번호|이메일|연락처)[^.?!\n]{0,30}(남겨|알려)[^.?!\n]{0,20}(항목별|바로\s?보여)/;
            reply = reply.split('\n').map((l) => (!SAME.test(l) ? l : l.split(/(?<=[.?!])\s+/).filter((sn) => !SAME.test(sn) && !/나중에\s?남기셔도/.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
            reply = (reply ? reply + '\n\n' : '') + (english ? RANGE_LINE.en : RANGE_LINE.ko);
          }
        }
      }
      // 이미 접수한 대화에서 메뉴·수량을 바꿔 다시 계산했는데 모델이 추가 접수를 안 했으면, 담당자 문자에 옛 견적이 남지 않게 서버가 대신 보냄
      // (실제 상담 시험: 120개로 접수 → "140개로 견적 부탁"에 다시 계산만 하고 접수 갱신 없음)
      const lastCalc = calcs.filter((c) => c && c.status === 'ok').pop();
      // 부가세만 묻는 등 같은 금액으로 다시 계산한 경우는 보내지 않음(앞서 안내한 합계 줄 중 숫자가 같은 게 있으면)
      const digits = (s) => String(s || '').replace(/[^\d~]/g, '');
      // 비교 대상은 '담당자에게 마지막으로 전달된 견적' — 합계가 있는 접수 표시 답 중 마지막 것. 첫 접수 답에 합계가 없으면 그 전에 보여 준 합계
      // (합계 없이 전달된 추가 정보(이름 등) 답은 건너뜀 — 그 사이에 보여 주기만 한 비교 금액을 전달된 견적으로 잡지 않게)
      // (전에는 대화 앞부분 아무 합계와 비교해, 옵션을 뺐다가·수량을 되돌려 예전 금액으로 돌아가면 전달되지 않았음 — 12-01 테스터)
      const botMsgs = messages.filter((m) => m.role === 'assistant').map((m) => String(m.content || ''));
      let prevSums = [], shownSums = [], anyLead = false;
      for (const t of botMsgs) {
        const sums = t.match(/(합계|Total)[^\n]*/g) || [];   // 영어 답은 "Total"
        if (endsWithLeadMark(t)) { if (sums.length) prevSums = sums; else if (!anyLead) prevSums = shownSums; anyLead = true; }
        if (sums.length) shownSums = sums;
      }
      const sameQuote = lastCalc && prevSums.some((l) => digits(l) === digits(lastCalc.summaryLine));
      // 같은 답에서 서로 다른 견적을 여럿 계산했으면 손님이 고르기 전의 비교(예: 발전기·현수막을 넣으면 얼마) → 자동 전달 안 함(HKM-FS-14)
      const shownOptions = new Set(calcs.filter((c) => c && c.status === 'ok').map((c) => c.summaryLine)).size;
      // 메뉴·인분이 앞서 보여 준 그대로면(현수막·발전기 같은 옵션만 넣어 본 계산) 손님이 바꾼 게 아님 → 자동 전달 안 함
      const prevBotText = messages.filter((m) => m.role === 'assistant').map((m) => String(m.content || '')).join('\n');
      const sameItems = lastCalc && (lastCalc.items || []).length > 0 && (lastCalc.items || []).every((i) => new RegExp(`${i.servings}\\s?(인분|잔|개|명|servings?|cups?|portions?)`, 'i').test(prevBotText));
      const changeSaid = leadBefore && looksLikeChange(lastUserText);   // 손님의 이번 말이 이미 접수된 내용을 바꿔 달라는 말
      // 단, 손님이 옵션을 넣거나 빼 달라고 정했으면("좌우 현수막도 추가해 주세요") 메뉴·인분이 같아도 전달 — 담당자 견적이 손님이 본 금액과 달라지던 일(12-01 테스터)
      if (leadBefore && !meta.lead && !resent && lastCalc && !sameQuote && shownOptions <= 1 && (!sameItems || changeSaid || optionDecided(lastUserText))) {   // 수량을 예전 값으로 되돌리는 말("다시 200잔으로 바꿔 주세요")도 전달
        const phones = own.phones;   // 남의 번호로 말한 것은 빼고
        const input = {
          contactName: '(앞 접수와 같은 손님)',
          phone: phones.length ? phones[phones.length - 1] : '',
          email: own.emails[0] || '',   // 이메일만 준 손님(번호 없음)
          menu: (lastCalc.items || []).map((i) => `${i.name} ${i.servings}`).join(', '),
          region: lastCalc.region || '',
          note: '손님이 접수 뒤 견적을 바꿈(챗봇이 바뀐 견적으로 자동 전달)',
          isUpdate: true,
          ...(changeSaid ? { changes: cleanLeadValue(`손님 말 그대로: ${lastUserText}`, 200) } : {}),
        };
        const history = messages.filter((m) => m.role === 'assistant').map((m) => m.content);
        const out = await handleLead(input, { botTexts: [...history, ...preTexts], calcs, history, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content });
        leadDeliveries.push(out.delivery); if (out.snap) meta.leadSnap = out.snap;
        meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields });
        meta.lead = true;
        leadKind = leadKind || (changeSaid ? 'change' : 'update');
      }
      // 접수 뒤 손님이 시간·날짜·장소 등을 바꿔 달라고 했는데(금액은 그대로) 모델이 다시 전달하지 않았으면 서버가 손님 말 그대로 전달 — 담당자가 변경을 모르는 일 막기(12-01)
      if (changeSaid && !meta.lead && !resent) {
        const input = {
          contactName: '(앞 접수와 같은 손님)',
          phone: own.phones.length ? own.phones[own.phones.length - 1] : '',
          email: own.emails[0] || '',
          note: '손님이 접수 뒤 내용을 바꿔 달라고 함(챗봇이 손님 말 그대로 자동 전달) — 바뀐 값은 상담 기록에서 확인',
          changes: cleanLeadValue(`손님 말 그대로: ${lastUserText}`, 200),
          isUpdate: true,
        };
        const history = messages.filter((m) => m.role === 'assistant').map((m) => m.content);
        const out = await handleLead(input, { botTexts: [...history, ...preTexts], calcs: [], history, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content });
        leadDeliveries.push(out.delivery); if (out.snap) meta.leadSnap = out.snap;
        meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields });
        meta.lead = true;
        leadKind = leadKind || 'change';
      }
      // 접수 뒤 손님의 전기 답이 바뀌었는데(있음 → 모름 등) 전달이 없으면 서버가 바뀐 값으로 전달(이슈 #113: "전기 아직 모르겠어요"에 변경 알림이 없던 일)
      const prevPower = inState.cond && inState.cond.power;
      if (leadBefore && !meta.lead && !resent && prevPower && powerState && powerState !== prevPower && /전기|220\s?V|콘센트/.test(lastUserText)) {
        const PL = { yes: '있음', no: '없음(자가발전기 필요)', unknown: '미정(손님 확인 중)' };
        const input = {
          contactName: '(앞 접수와 같은 손님)',
          phone: own.phones.length ? own.phones[own.phones.length - 1] : '',
          email: own.emails[0] || '',
          changes: `전기: ${PL[prevPower]} → ${PL[powerState]}`,
          note: powerState === 'no' ? '전기 없음이면 자가발전기 비용이 붙어 견적이 달라질 수 있음 — 담당자 확인' : '',
          isUpdate: true,
        };
        const history = messages.filter((m) => m.role === 'assistant').map((m) => m.content);
        const out = await handleLead(input, { botTexts: [...history, ...preTexts], calcs: [], history, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content });
        leadDeliveries.push(out.delivery); if (out.snap) meta.leadSnap = out.snap;
        meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields });
        meta.lead = true; meta.powerChangeLead = true;
        leadKind = leadKind || 'change';
      }
      // 손님이 번호·이메일을 줬는데 모델이 접수(submit_lead)를 빠뜨렸으면 서버가 대신 접수 — 접수 손실 막기
      // (회귀 재생 11-26: 번호를 받고 견적만 보여 준 뒤, 다음 답에서 도구 없이 "접수해 두었어요"라고 함)
      // 남의 번호로 말한 것만 있으면 대신 접수하지 않음(손님 연락처가 아님 — 11-27)
      // 앞 접수의 담당자 알림이 실패했는데 이번에도 아무 접수가 없으면 서버가 다시 보냄(테스터 G18)
      if ((!leadBefore || alertPending) && !meta.lead && (own.phones.length || own.emails.length) && !(minBlock && !/전화|통화|연락\s?(주|부탁|해\s?주|바랍)|콜\s?(백|주)/.test(lastUserText))) {   // 최소 미달이 풀리기 전에는 서버가 대신 접수하지 않음(이슈 #85), 손님이 연락을 분명히 요청하면 예외
        const phones = own.phones;
        const input = {
          contactName: '미기재',
          phone: phones.length ? phones[phones.length - 1] : '',
          email: own.emails[0] || '',
          menu: lastCalc ? (lastCalc.items || []).map((i) => `${i.name} ${i.servings}`).join(', ') : '',
          region: lastCalc ? lastCalc.region || '' : '',
          note: alertPending ? '앞 접수 때 담당자 알림 전달이 실패해 서버가 다시 보냄 — 성함·세부 내용은 상담 기록에서 확인' : '챗봇이 접수를 빠뜨려 서버가 대신 접수함 — 성함·세부 내용은 상담 기록에서 확인',
          isUpdate: alertPending && !retryAsNew,
        };
        if (alertPending) meta.alertRetry = true;
        const history = messages.filter((m) => m.role === 'assistant').map((m) => m.content);
        const out = await handleLead(input, { botTexts: [...history, ...preTexts], calcs, history, sessionId, userTexts: allUserTexts, prevCond: inState.cond, powerState, ownGenSaid, sidesSaid, timeState, prevSnap: inquiry.cleanState(req.body && req.body.state).snap, lastUserText: lastUser && lastUser.content, card: { shown: cardShown || cardSkipped, skipped: cardSkipped } });
        leadDeliveries.push(out.delivery); if (out.snap) meta.leadSnap = out.snap;
        meta.tools.push({ name: 'submit_lead', input, status: out.status, auto: true, delivery: out.delivery, fields: out.fields });
        meta.lead = true;
        leadKind = leadKind || (input.isUpdate ? 'update' : 'new');
      }
      // 접수 뒤 시작 시각만 바꾼 변경: 손님 답에도 바뀐 배식 시간 범위(기본 3시간 기준)를 한 줄로 알림 — 끝 시각이 이미 보이면 덧붙이지 않음
      {
        const lt = meta.tools.filter((t) => t.name === 'submit_lead' && !t.duplicate && t.input && t.input.serveTimeBasis === 'default3h' && /~/.test(t.input.serveTime || '')).pop();
        if (lt) {
          const end = lt.input.serveTime.split('~')[1], eh = Number(end.slice(0, 2));
          if (!(reply.includes(end) || new RegExp('(^|\\D)' + eh + '\\s?시').test(reply))) {
            reply += '\n\n' + (english ? `Requested serving time: ${lt.input.serveTime} (end time based on the standard 3 hours — tell us if it differs).` : `변경 요청하신 배식 시간: ${lt.input.serveTime} (끝 시각은 기본 제공 3시간 기준이에요. 다르면 말씀해 주세요.)`);
            meta.changeTimeGuard = true;
          }
        }
      }
      // 한국어로 돌아온 손님에게 앞 턴의 영어 장소 안내를 그대로 다시 쓰는 일(Haiku 회귀 1턴) → 정해 둔 한국어 원문으로 바꿈
      if (!english) reply = reply.split(VENUE_NOTICE_EN_FULL).join(VENUE_NOTICE_FULL).split(VENUE_NOTICE_EN_SHORT).join(VENUE_NOTICE_SHORT);
      if (urgentDays !== null) reply = withUrgentEventGuidance(reply, english);
      // 이번 요청에서 접수했으면 답 끝에 정해진 접수 표시 줄(다음 턴의 '이미 접수됨' 판단 근거 + 손님에게도 분명히)
      reply = reply.replace(LEAD_MARK_ANY, '').replace(/\n{3,}/g, '\n\n').trim();   // 표시 줄은 서버만 붙임
      // 모델이 쓴 "✅ 접수가 완료됐어요" 같은 줄은 ✅만 빼고 글은 남김 — 접수 표시(✅)는 서버 줄 하나만(운영 시험 11-23: ✅ 줄 두 개)
      reply = reply.replace(/^([ \t]*)✅\s*/gm, '$1');
      // 모델이 접수 표시 문장을 그대로 썼으면(✅만 빠진 같은 문장) 줄째 뺌 — 서버 줄과 같은 문장이 두 번 보이던 일(FC-FS-05)
      const markTexts = LEAD_MARKS.map((t) => t.replace(/^✅\s*/, ''));
      // 모델이 표시 줄을 흉내 낸 줄("변경 요청 접수 완료 — 담당자에게 전달됐어요")도 뺌 — 서버 줄과 같은 뜻이 두 줄로 보이던 일(12-01 테스터)
      reply = reply.split('\n').filter((l) => { const b = l.replace(/^[\s*_\-•·>✅]+/, '').replace(/[\s*_]+$/, ''); return !markTexts.includes(b) && !/^[^.?!\n]{0,20}(접수|전달)\s?완료\s*[—–·-]/.test(b); /* "견적 변경 접수 완료 — …"처럼 모양이 조금 다른 흉내 줄도(4차 검수 TC-03: 완료 표시 2개) */ }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      // 접수 표시 줄이 붙는 답이면 "상담 신청이 접수되었습니다." 같은 접수 확인 한 줄도 뺌 — 같은 뜻이 두 줄로 보이던 일(테스터 G10-107-PWR)
      if (leadKind) reply = reply.split('\n').filter((l) => !/^\s*((상담|견적)\s?(신청|요청|문의)?\s?(이|가)?\s?)?(접수|전달)(가|이)?\s?(완료\s?)?(되었습니다|됐습니다|됐어요|되었어요|했습니다|했어요)[.!]?\s*$/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      // 접수 표시는 실제 상태대로: 알림이 갔으면 "전달됐어요", 알림은 실패했지만 시트에 남았으면 "확인 후 연락", 시트도 안 됐으면 아래에서 상담 기록 저장 결과로 정함
      const lstate = leadKind ? leadState(leadDeliveries) : null;
      // 위 장치들이 문장을 빼다 답이 통째로 비는 일 막기(예: 모델 답이 연락처 요청 한 문장뿐 — 11-27 시험에서 빈 답이 나감)
      if (!reply.trim()) {
        reply = hasPhone ? (english ? 'Got it. Is there anything else you would like to add or change?' : '확인했어요. 더 알려 주실 내용이나 바꿀 부분이 있으면 말씀해 주세요.')
          : (english ? 'Got it. Please leave a phone number or email where we can send the quote.' : '확인했어요. 견적서를 받으실 연락처(휴대폰·회사번호 또는 이메일)를 남겨 주시겠어요?');
        meta.emptyReplyGuard = true;
      }
      if (leadKind && meta.tools.some((t) => t.name === 'submit_lead' && /^(submitted|received)$/.test(t.status) && !t.duplicate)) {
        const REASK = /(번호|연락처|이메일)[^.?!\n]{0,40}(빠진|틀린|맞지\s?않|다시\s?(한\s?번\s?)?(알려|확인|적어|남겨)|확인해\s?주시)|한\s?자리[^.?!\n]{0,10}빠진/;
        // 재요청 문장 바로 뒤의 "다시 알려 주시겠어요?"처럼 번호라는 말 없이 다시 묻는 질문도 함께 뺌
        const AGAIN = /다시\s?(한\s?번\s?)?(알려|확인|적어|남겨)|확인\s?부탁/;
        const cut = reply.split('\n').map((l) => { if (!REASK.test(l)) return l; let drop = false; return l.split(/(?<=[.?!])\s+/).filter((sn) => { if (REASK.test(sn)) { drop = true; return false; } if (drop && AGAIN.test(sn)) return false; drop = false; return true; }).join(' ').trim() || null; }).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
        if (cut !== reply) { reply = cut || reply; meta.reaskAfterLeadGuard = true; }
      }
      // 성함·회사명은 한 대화에 한 번만 물음 — 이미 물었으면(손님이 답하지 않았어도) 다시 묻는 문장을 뺌(3차 검수 #113·#87: 접수·변경 뒤마다 반복)
      {
        const NAME_ASK = /(성함|회사명|담당자\s?(분\s?)?(이름|성함)|이름\s?\(|이름을?\s?(알려|남겨))[^.?!\n]{0,60}(남겨|알려|주시|주세요|부탁|적어)/;
        const askedName = messages.some((m) => m.role === 'assistant' && NAME_ASK.test(String(m.content || '')));
        if (askedName && NAME_ASK.test(reply)) {
          const cutN = reply.split('\n').map((l) => (!NAME_ASK.test(l) ? l : /^\s*([-·•*]|\d+\.)\s/.test(l) ? null : l.split(/(?<=[.?!])\s+/).filter((sn) => !NAME_ASK.test(sn)).join(' ').trim() || null)).filter((l) => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
          if (cutN) { reply = cutN; meta.nameAskOnce = true; }
        }
      }
      // 이번 말에서 가짓수와 적은 음료 수가 어긋나면 손님에게 한 번 확인(이슈 #87 완료 기준 "불명확하면 확인 질문" — 테스터 G10-112E: 알림에만 표시되고 손님에게는 묻지 않음)
      {
        const dq = drinkRequest(allUserTexts);
        if (!english && dq && dq.mismatch && dq.said === String((lastUser && lastUser.content) || '') && !/(가짓수|몇\s?(가지|종))[^.?!\n]{0,40}\?|\d+\s?(가지|종)[^.?!\n]{0,30}(맞으|할까요|확인해\s?주)/.test(reply)) {   // "가짓수라 금액을…"처럼 묻지 않고 말만 한 답은 건너뛰지 않음(테스터 G12-112E)
          reply += `\n\n음료를 ${dq.count}종으로 말씀하셨는데 적어 주신 음료는 ${dq.names.length}가지(${dq.names.join(', ')})예요. ${dq.count > dq.names.length ? '나머지 음료도 알려 주시겠어요, 아니면 이 ' + dq.names.length + '가지로 할까요?' : '어떤 ' + dq.count + '가지로 할지 알려 주시겠어요?'}`;
          meta.drinkMismatchAsk = true;
        }
      }
      { const fixedW = fixWeekdays(reply); if (fixedW !== reply) { reply = fixedW; meta.weekdayGuard = true; } }
      // 주소를 묻는 예시에 손님 장소 이름과 글자만 비슷한 다른 지역을 쓰면 예시를 뺌(5차 검수: 강남대학교 손님에게 "예: 서울 강남구 …")
      {
        const ua = allUserTexts.join(' ');
        const fixedA = reply.split('\n').map((l) => (!/주소|위치/.test(l) ? l : l.replace(/\s?\((?:예|예시)\s?[:：)]?\s?([^)\n]{2,60})\)/g, (all, ex) => {
          const bad = [...ex.matchAll(/([가-힣]{2,4})(구|시|군|동)(?![가-힣])/g)].some((m) => !ua.includes(m[0]) && new RegExp(m[1] + '(?!' + m[2] + ')[가-힣]').test(ua));
          return bad ? '' : all;
        }))).join('\n');
        if (fixedA !== reply) { reply = fixedA; meta.addrExampleGuard = true; }
      }
      // 고객 안내 문구(4차 검수 P2)
      {
        const okLast = [...calcs].reverse().find((c) => c && c.status === 'ok');
        // ① 금액이 바뀌었는데 "견적은 그대로"라고 한 문장 → 실제 바뀐 금액으로(TC-04: 좌우 맞춤 취소로 1,460,000 → 1,420,000인데 '그대로')
        const prevTotals = []; for (const m of messages) if (m.role === 'assistant') for (const l of String(m.content || '').split('\n')) if (/\*\*(합계|Total)/.test(l)) prevTotals.push(amounts(l.replace(/\(.*$/, ''))[0]);
        const prevT = prevTotals.filter(Boolean).pop();
        if (okLast && prevT && okLast.subtotal !== prevT && !okLast._gate) {
          const SAME = /(금액|견적|합계)[^.?!\n]{0,20}(그대로|변동\s?없|변함\s?없|바뀌지\s?않)/;
          if (SAME.test(reply)) {
            const won = (n) => Math.round(n).toLocaleString('ko-KR');
            reply = reply.split('\n').map((l) => (!SAME.test(l) ? l : l.split(/(?<=[.?!])\s+/).map((sn) => (SAME.test(sn) ? `합계가 ${won(prevT)}원에서 ${won(okLast.subtotal)}원으로 바뀌었어요.` : sn)).join(' '))).join('\n');
            meta.amountSameGuard = true;
          }
        }
        // ② 전기 미정이면 계산 기준을 한 번 밝힘(TC-04: '전기 사용 가능 기준' 표현이 불분명)
        const genFee = ((await getMenuData()).fees || {}).gen;
        if (okLast && powerUnknownSaid && !okLast._gate && /\*\*(합계|Total)/.test(reply) && !/확인 전이라|연결 가능 기준/.test(reply)
          && !messages.some((m) => m.role === 'assistant' && /전기는 확인 전이라/.test(String(m.content || '')))) {
          reply += `\n\n※ 전기는 확인 전이라 220V 연결 가능 기준으로 계산했어요.${genFee ? ` 연결이 안 되면 자가발전기 ${Math.round(genFee).toLocaleString('ko-KR')}원이 더해져요.` : ''}`;
          meta.powerBasisNote = true;
        }
        // ③ 짧은 장소 고지는 한 대화에 한 번만(필수 고지인 장소 미정·허가 필요의 긴 고지는 그대로) — TC-04 반복 고지
        const VN1 = VENUE_NOTICE_SHORT.split('.')[0];   // 첫 문장으로 봄(모델이 고지를 잘라 쓰는 경우도)
        if (reply.includes(VN1) && messages.some((m) => m.role === 'assistant' && String(m.content || '').includes(VN1))) {
          reply = reply.split('\n').filter((l) => !l.includes(VN1)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
          meta.venueOnce = true;
        }
        // ④ 트럭 배치 조건(이슈 #136): 첫 항목별 견적에 한 번 — 규격(약)·평평한 공간·경사·진입 높이 확인. 실내 행사는 실내 체크리스트를 모델이 물음
        if (!english && /\*\*(합계|Total)/.test(reply) && !reply.includes(SITE_MARK) && !messages.some((m) => m.role === 'assistant' && String(m.content || '').includes(SITE_MARK))) {
          reply += '\n\n' + SITE_LINE; meta.siteLine = true;
        }
      }
      // 현수막 적용 예시 사진(이슈 #88): 서버가 붙이는 시점을 정함 — 처음 항목별 견적을 보여 줄 때 한 번, 손님이 현수막 디자인·종류를 물을 때.
      // 이미 보여 준 대화에서 수량·시간만 바꾸면 다시 붙이지 않음(모델이 붙였어도 뺌). 케이터링 상담만, 한국어 손님만
      {
        const hadEx = messages.some((m) => m.role === 'assistant' && String(m.content || '').includes(BANNER_EX_MARK));
        // 손님이 예시·디자인을 보여 달라거나 묻는 말일 때만(3차 검수: "좌우는 기본 디자인으로 할게요"·"맞춤 현수막 취소" 같은 선택하는 말에도 사진 4장이 다시 붙음)
        const SHOW = /보여|볼\s?수|예시|샘플|사진|시안|어떻게\s?(생|나와|붙|보여)|어떤\s?(거|것|모양|디자인|느낌)|무슨\s?디자인|디자인[은는이가]?\s?(뭐|어떤|어때)|종류[는가]?\s?(뭐|어떤|있)|\?/;
        const CHOICE = /(으로|로)\s?(할게|해\s?주|갈게|하겠|부탁|진행|바꿔|변경)|빼\s?(주|줘|고|요)|취소|안\s?(해|할|만들)|필요\s?없|괜찮아요|됐어요/;
        const asked = /현수막|배너|banner/i.test(lastUserText) && SHOW.test(lastUserText) && !CHOICE.test(lastUserText);
        const firstQuote = /\*\*(합계|Total)/.test(reply) && !messages.some((m) => m.role === 'assistant' && /\*\*(합계|Total)/.test(String(m.content || '')));
        const stripped = stripBannerEx(reply);
        if (stripped !== reply) { reply = stripped; meta.bannerExStrip = true; }
        if (inqType === 'catering' && !english && (asked || (firstQuote && !hadEx))) {
          reply = reply.replace(/\n*!\[[^\]]*\]\((?:\/images\/banners)?\/banner-guide-chat\.jpg\)/g, '');   // 처음 견적에는 위치 그림 대신 적용 예시(겹쳐 보이지 않게)
          reply += '\n\n' + BANNER_EX_BLOCK; meta.bannerEx = asked ? 'asked' : 'first_quote';
        }
      }
      if (leadKind && lstate !== 'delivered' && !english) { const fx = fixDeliveredClaim(reply); if (fx !== reply) { reply = fx; meta.deliveredClaimGuard = true; } }   // 알림이 안 갔는데 모델이 '담당자에게 전달했어요'라고 쓴 문장(5차 검수: 실제 전달 여부와 손님 답 일치)
      if (leadKind) reply += '\n\n' + leadMark(lstate === 'delivered' ? 'delivered' : 'stored', leadKind, english);
      if (lstate) meta.leadState = lstate;
      // 상담 기록은 답을 먼저 보낸 뒤 저장 (손님 대기 시간 줄이기). Vercel이 응답 뒤에도 끝까지 기다리게 waitUntil 사용,
      // 그 기능이 없는 곳(로컬 시험 서버 등)에서는 예전처럼 저장하고 나서 보냄
      // 이번 답의 비용(달러) — 대화 기록(meta.usage)에 남겨 보드에서 대화별 비용을 볼 수 있게
      const pr = PRICE[MODEL.replace(/-\d{8}$/, '')];
      if (pr) usage.usd = Math.round(((usage.input * pr.in + usage.output * pr.out + usage.cacheWrite * pr.cw + usage.cacheRead * pr.cr) / 1e6) * 1e5) / 1e5;
      meta.usage = usage;
      const logP = logChat({ sessionId, page, userText: lastUser && lastUser.content, reply, meta }).catch(() => ({ ok: false }));
      const vctx = globalThis[Symbol.for('@vercel/request-context')];
      const ctx = vctx && typeof vctx.get === 'function' ? vctx.get() : null;
      if (lstate === 'pending') {
        // 알림도 시트도 안 된 접수: 상담 기록(보드)에 남았는지 기다려 보고, 그것도 실패면 접수됐다고 하지 않음
        const lg = await logP;
        if (!lg || !lg.ok) {
          await alertFailure('error', { where: '챗봇 접수(알림·시트·상담 기록 모두 실패)', reason: '손님에게 접수 실패를 안내함', sessionId });
          return res.status(200).json({ reply: english ? LEAD_FAIL.en : LEAD_FAIL.ko, usage, leadFailed: true });
        }
      } else if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(logP); else await logP;
      // 음료 구성을 묻는 답이면 화면 아래(입력칸 위)에 '음료 고르기' 버튼을 띄우게 목록을 같이 보냄
      // (대화가 길면 메뉴는 위, 답은 아래라 손님이 위아래로 오가야 했음)
      const picker = drinkPicker(reply);
      // 상담 상태: 유형 + 최근 견적 상태 + 이미 물은 조건(화면이 다음 요청에 그대로 돌려줌)
      const lastQ = calcs.filter((c) => c && c.status).pop();
      // asked = 아직 답을 기다리는 조건(이슈 #121: 예전에 물었다가 답을 받은 조건이 남아 있으면 '모두 답함' 판정이 틀어짐) — 이번에 계산했으면 이번에 남은 것, 아니면 그대로
      const outState = { type: 'catering', quote: lastQ ? (lastQ.status === 'ok' && !lastQ._wait ? 'ok' : lastQ._wait ? 'wait' : lastQ.status) : inState.quote, asked: calcs.some((c) => c && c.status === 'ok') ? [...new Set(askedNow)] : [...new Set([...(inState.asked || []), ...askedNow])] };
      if (!outState.quote) delete outState.quote; if (!outState.asked.length) delete outState.asked;
      { const sn = meta.leadSnap || inState.snap; if (sn) outState.snap = sn; }   // 마지막으로 전달에 성공한 정규화 상담 상태(PR #126 코드 검수)
      // 조건별로 물은 횟수 — 이번에 물으라고 한 조건은 1 더함
      // 계산 없는 턴에 모델이 기다리던 조건을 다시 물었으면 그것도 셈(실제 모델: 계산 없이 질문에 답하며 조건을 다시 물어 횟수가 늘지 않던 일)
      {
        const n = Object.assign({}, inState.askN || {});
        const again = !calcs.length && !card && inState.quote === 'wait' ? (inState.asked || []).filter((a) => COND_ASKED[a] && COND_ASKED[a].test(reply)) : [];
        for (const k of new Set([...askedNow, ...again])) n[k] = (n[k] || 0) + 1;
        if (Object.keys(n).length) outState.askN = n;
      }
      // 최근 유효 견적의 행사 조건(이슈 #113) — 이번 계산이 있으면 그 입력, 없으면 받은 값 유지. 전기는 손님의 최근 말 우선, 시작 시각은 이번 접수의 배식 시간도 반영
      {
        const okQ = [...calcs].reverse().find((c) => c && c.status === 'ok' && c._input);
        const ci = (okQ && okQ._input) || {}, cond = Object.assign({}, inState.cond || {});
        if (ci.powerAvailable === true) cond.power = 'yes'; else if (ci.powerAvailable === false) cond.power = 'no';
        if (powerState) cond.power = powerState;
        if (Array.isArray(ci.sideBanners)) cond.sides = ci.sideBanners.filter((s) => s === '좌' || s === '우');
        // 직전 유효 견적의 옵션(발전기 제외 — 전기 상태로 따로 다룸)
        if (okQ) { const ex = (Array.isArray(ci.extras) ? ci.extras : []).filter((e) => e && !/발전기/.test(String(e.name || e))).map((e) => ({ name: String(e.name || e), qty: Number(e.qty) || 1 })); if (ex.length) cond.extras = ex; else delete cond.extras; }
        else if (!okQ && Array.isArray(sidesSaid)) cond.sides = sidesSaid;   // 계산 없이 좌·우를 정한 말도 상태에 남김
        if (/^\d{2}:\d{2}$/.test(ci.startTime || '')) cond.start = ci.startTime;
        if (timeState === 'unknown' && !/^\d{2}:\d{2}$/.test(ci.startTime || '')) delete cond.start;   // 손님이 마지막으로 시간 미정이라고 했으면 직전 시작 시각도 지움
        { const lt = meta.tools.filter((t) => t.name === 'submit_lead' && t.input && t.input.drinkChoice && !t.duplicate).pop(); if (lt) cond.drink = String(lt.input.drinkChoice); }   // 직전에 전달한 음료 구성
        if (okQ) { if (okQ.travelPending) cond.noRegion = true; else delete cond.noRegion; }
        // 직전 유효 견적의 명세(메뉴별 금액·비용·합계) — 계산 없는 턴의 알림 명세와 다음 계산의 '바뀐 내용' 비교에 씀(5차 검수 #113)
        if (okQ) {
          cond.items = (okQ.items || []).map((i) => ({ name: i.name, unitPrice: i.unitPrice, servings: i.servings, amount: i.amount }));
          cond.costs = Object.fromEntries(Object.entries(okQ.costs || {}).filter(([, v]) => Number(v) > 0));
          cond.sub = okQ.subtotal; cond.rg = okQ.regionGroup || ''; cond.trucks = okQ.trucks || 1;
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(ci.eventDate || '')) cond.date = fixPastDate(ci.eventDate).date;
        const leadT = meta.tools.filter((t) => t.name === 'submit_lead' && t.input && /^\d{1,2}:\d{2}/.test(t.input.serveTime || '')).pop();
        if (leadT) { const m = leadT.input.serveTime.match(/^(\d{1,2}):(\d{2})/); cond.start = m[1].padStart(2, '0') + ':' + m[2]; }
        if (Object.keys(cond).length) outState.cond = inquiry.cleanState({ cond }).cond;
      }
      return res.status(200).json(Object.assign({ reply, usage }, picker ? { picker } : {}, card ? { card } : {}, meta.inquiry || (req.body && req.body.state) || calcs.length ? { state: outState } : {}));   // 유형을 판정했거나 화면이 상태를 보냈으면 돌려줌(이슈 #80)
    }

    // 도구를 여러 번 부르다 최종 답을 못 받고 끝난 경우: 이번 요청에서 이미 접수했으면 손님이 다시 보내 중복 접수되지 않게 접수됐다고 알림
    await flushLead();   // 모아 둔 접수가 있으면 보냄
    if (leadKind) {
      const lstate = leadState(leadDeliveries);
      const done = english ? 'Your request has been received. Our staff will contact you soon.' : lstate === 'delivered' ? '접수는 됐어요. ' + contactWhen() : '접수는 됐어요. 담당자가 확인 후 연락드릴게요.';
      const doneReply = done + '\n\n' + leadMark(lstate === 'delivered' ? 'delivered' : 'stored', leadKind, english);
      // 이 경로는 상담 기록이 빠져 있었음 — 접수가 보드에 안 보이던 일. 기록하고, 알림·시트가 모두 실패했으면 기록 결과까지 보고 안내
      const lg = await logChat({ sessionId, page, userText: lastUser && lastUser.content, reply: doneReply, meta: Object.assign(meta, { usage, fallback: true, leadState: lstate }) }).catch(() => ({ ok: false }));
      if (lstate === 'pending' && (!lg || !lg.ok)) {
        await alertFailure('error', { where: '챗봇 접수(알림·시트·상담 기록 모두 실패)', reason: '손님에게 접수 실패를 안내함', sessionId });
        return res.status(200).json({ reply: english ? LEAD_FAIL.en : LEAD_FAIL.ko, leadFailed: true });
      }
      return res.status(200).json({ reply: doneReply });
    }
    // 이 경로도 상담 기록에 남김(전에는 기록이 빠져 주간 점검에서도 안 보였음)
    await logChat({ sessionId, page, userText: lastUser && lastUser.content, reply: '(도구 반복 끝, 답 없음)', meta: Object.assign(meta, { usage, fallback: true }) }).catch(() => {});
    await alertFailure('error', { where: '도구 반복 끝(답 없음)', reason: `도구 ${meta.tools.length}회 뒤 최종 답 없음`, sessionId });
    return res.status(200).json({ reply: '죄송해요, 잠시 후 다시 시도해 주세요.' });
  } catch (e) {
    await alertFailure('error', { where: '서버 예외', reason: String((e && e.message) || e).slice(0, 300), sessionId: (req.body && req.body.sessionId) || '' });
    return res.status(500).json({ error: String(e) });
  }
};
module.exports.drinkRequest = drinkRequest;   // 시험용(손님 희망 음료 목록 파서)
module.exports.extrasSaid = extrasSaid;   // 시험용(추가 요청 메뉴 찾기)
module.exports.fixWeekdays = fixWeekdays;   // 시험용(요일 바로잡기)
