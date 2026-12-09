// src/chat/tool-defs.js — 모델에게 알려 주는 도구 정의(calculate_quote·submit_lead)
// api/chat.js에서 옮김(구조 개선 4단계 — 코드 내용 그대로)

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
              servings: { type: 'number', description: '인분 수(1인분당 제공 개수와 구분. 군밤 5개씩 400인분은 400. 제공 개수 비례 단가는 실제 사용자 발화와 메뉴판 ea 표기로 서버가 계산)' },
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
        sideBanners: { type: 'array', items: { type: 'string', enum: ['좌', '우'] }, description: '좌·우 옆면 현수막을 행사 문구로 따로 제작(유료): 따로 제작하면 ["좌","우"](한쪽만이면 그쪽), 기본 디자인으로 두거나 필요 없다고 했으면 [] 빈 배열, 아직 안 물어봤으면 넣지 않음. 손님이 좌·우 문구만 말했으면(예: "좌우 현수막 문구는 ○○로 해 주세요") 따로 제작 동의가 아니므로 넣지 않고 따로 제작할지 물음 (상단·중앙은 항상 서비스라 넣지 않음, 좌·우는 요청이 없으면 기본 디자인)' },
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


module.exports = { tools };
