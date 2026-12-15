// 다회 행사는 단일 행사 calculate_quote에 넘기지 않는다.
// 사용자가 명시한 장소 수, 장소별 수량, 권역만 사용. 모든 비용은 예상이며 배차/주문 확정이 아니다.
const {parseMultiSite, estimateMultiSite} = require('../quote/multi-site-estimate.js');
const {resolveRegion, travelFee, REGION_KEYWORDS} = require('../quote/quote-engine.js');
const {RULES} = require('../quote/quote-calc.js');
const {SKIP_TEXT, SKIP_SAID} = require('./contact-card.js');
const MULTI_CARD = {ko:'담당자와 장소별 상세 견적을 조율하시려면 아래에 연락받으실 곳을 남겨 주세요. 예상 견적만 확인하셔도 괜찮아요.',en:'Leave your contact details below if you would like our team to coordinate a detailed quote for each site.'};
const {vetContact, PHONE_SRC, EMAIL_SRC, CARD_SUBMIT, CARD_SUBMIT_INQ} = require('../inquiry/contact.js');
const {timeFromRequest} = require('./request-parsers.js');
const {leadState, leadMark, leadFailReply, leadFailReason, looksLikeChange, CHANGE_VERB, boardRequired} = require('./lead-marks.js');
const {cleanLeadValue} = require('./text-fixes.js');
const {handleLead} = require('../notification/lead.js');
const {logChat} = require('../integrations/chat-log.js');
const {alertFailure} = require('../notification/slack-alert.js');
const {withUrgentEventGuidance, eventDates} = require('../utils/urgent-event.js');
const {gasTurn, withGasNotice, GAS_NOTICE, withoutGasClauses} = require('./gas-policy.js');
const {PHONE_TEXT} = require('../config/company-contact.js');
const SITE = /(?:곳|군데|개\s*(?:장소|지점|사업장|현장|지역|학교|매장))/;
const EVENT = /행사|견적|케이터링|커피차|푸드트럭|배식|진행|보내|운영|예약|커피|간식|인분|잔|지점|사업장|학교/;
const COMPARE = /(?:중|중에서)\s*(?:한|하나|1)\s*(?:곳|군데)?|비교|택\s*1|선택할\s*곳|후보|어디가|어느\s*곳|또는|혹은/;
const SINGLE = /(?:^|[^\d,])1\s*(?:곳|군데|개\s*(?:장소|지점|사업장|현장|지역|학교|매장))\s*(?:만|으로|로|에서|에|이요|이에요|입니다|$)|한\s*(?:곳|군데)만|다회\s*행사\s*(?:취소|아니)/;
const UNKNOWN = /미정|모르|몰라|확인\s*중|아직\s*확인|정해지지/;
// 장소별 제약에 포함된 숫자는 행사 총 장소 수로 읽지 않는다.
// "10곳만 저희가 발전기를 준비할게요"처럼 "N곳만"과 조건 사이에 말이 끼어도 일부 장소(총 장소 수를 10으로 바꾸지 않게)
const SITE_SUBSET = /(?:일부\s*(?:곳|장소|지점|현장|지역)|(?:전기|가스|발전기|콘센트)[^.!?\n]{0,15}?(?:곳|장소|지점|현장)\s*(?:이|은|는|가)\s*(?:총\s*)?\d+\s*(?:곳|군데)|(?:중|중에서)\s*\d+|\d+\s*(?:곳|군데|개\s*(?:장소|지점|사업장|현장|지역|학교|매장))\s*(?:만|은|는|이|가)?\s*(?:전기|가스|발전기)|\d+\s*(?:곳|군데)\s*만\s*[^.!?\n]{0,15}?(?:전기|가스|발전기))/;
const GAS_MIXED = /일부|지역별|장소별|지점별|현장별|곳마다|장소마다|지점마다|지역마다|각각|서로\s*다르|중(?:에서)?\s*\d+|\d+\s*(?:곳|군데)\s*(?:은|는|만)/;
const GAS_UNIFORM = /모두|전부|전체|모든\s*(?:곳|장소|지점)|전\s*지점/;
// "모든 장소에 발전기를 각각 직접 준비"의 각각·각자는 장소별 차이가 아니라 전체 장소에 나눠 하는 말(#236 Codex P2).
// 전체 장소 표현이 있을 때만 빼고 봄 — "일부"·"장소마다"·"10곳만" 같은 진짜 혼합 표현은 그대로 혼합
const mixedSites = (t, uniform) => GAS_MIXED.test(uniform ? t.replace(/각각|각자/g, ' ') : t);
// 장소 표현이 가스와 서술어 사이에 오는 실제 발화도 기존 긍정/부정/질문 판정에 넘긴다.
function multiGasTurn(t) {
  return gasTurn(t.replace(/(가스(?:통)?\s*(?:도|는|은|를|가|이)?)\s*((?:모든\s*(?:곳|장소|지점|현장)|전체\s*(?:곳|장소|지점|현장)|전\s*지점|모두|전부)(?:에서|에는|에|는|은)?)(?=\s|$)/g,'$2 $1'));
}
const GENERATOR_QUESTION = /[?？]|가능한가요|가능할까요|되나요|될까요|해야\s*하나요|준비하면|준비한다면|경우|필요한가요/;
const GENERATOR_OWN = /직접\s*준비|자체\s*발전기\s*(?:있|사용)|(?:저희|우리|고객사)[^.!?\n]{0,30}준비/;
// "발전기가 있는 곳이 10곳"·"10곳만 발전기가 있어요": 보유했다는 말 — 일부 장소면 대여 기준 금액 + 실제 사용 가능 여부 담당자 확인(#222 GPT 재검수, 보유=고객 준비 확정 아님)
const GENERATOR_HELD = /발전기(?:가|를|는)?\s*(?:있|보유)/;
const GENERATOR_NOT_OWN = /준비\s*(?:못|안|불가)|준비할\s*수\s*없|발전기(?:가|는|도)?\s*(?:없|미보유)|준비(?:는|도)?\s*(?:취소|안\s*하)/;
const GENERATOR_RENTAL = /(?:발전기[^.!?\n]{0,20})?(?:대여|지원)[^.!?\n]{0,12}(?:필요|부탁|요청|해\s*주)|발전기(?:가|는)?\s*필요/;
const GENERATOR_NO_RENTAL = /(?:대여|지원)[^.!?\n]{0,12}(?:필요\s*없|안\s*해도|하지\s*않|원하지\s*않)/;
const GENERATOR_REFERENCE = /그\s*(?:곳|장소|지점|현장)|해당\s*(?:곳|장소|지점|현장)|전기[^.!?\n]{0,15}(?:불가|안\s*되|안\s*돼|못\s*쓰)/;
const CALLBACK = /(?:담당자|매니저|실장|직원)(?:님)?[^.!?\n]{0,25}(?:통화|전화|연락|콜백)|(?:전화|통화|연락)\s*(?:부탁|요청|주세|해\s*주|하고\s*싶|받고\s*싶)|\b(?:call me|speak (?:to|with) (?:a |the )?(?:manager|staff)|callback)\b/i;
const NO_CALLBACK = /(?:전화|통화|연락|콜백)[^.!?\n]{0,12}(?:필요\s*없|하지\s*마|안\s*해도|원하지|싫|말아|취소)|(?:don't|do not|no need to)\s*call/i;
const CALLBACK_INFO = /(?:전화|연락)\s*번호|연락처|몇\s*번|어디로\s*(?:전화|연락)|\b(?:phone number|contact number)\b/i;
const POWER_WORD = /(?<!발)전기|콘센트|220\s*V/i;   // "발전기"의 전기는 전기 조건이 아님(발전기 준비 말이 전체 전기 불가를 지우지 않게)
const POWER_QUESTION = /[?？]|가능한가요|가능할까요|불가하면|불가능하면|없으면|경우|이라면|되나요|된다면/;
// "35곳 중 1곳은 전기 불가"는 후보 중 하나를 고르는 비교가 아니다.
const SUBSET_CONDITION = /(?:중|중에서)\s*(?:\d+|한)\s*(?:곳|군데|개\s*(?:장소|지점|사업장|현장|지역|학교|매장))\s*(?:만|은|는|이|가|에서는|에서)?\s*(?:전기|가스|발전기|콘센트)/;
function isComparison(t){
  if(!COMPARE.test(t))return false;
  return !SUBSET_CONDITION.test(t)||/비교|택\s*1|선택|고르|골라|후보|어디가|어느\s*곳|또는|혹은/.test(t);
}
const normalized = s => String(s || '').replace(/\s+/g,'').toLowerCase();
const regionWords = Object.values(REGION_KEYWORDS).flat().filter(w=>!['중구','강서'].includes(w)).sort((a,b)=>b.length-a.length);
function regionFrom(text, data) {
  let t=String(text||'').replace(/경기도?\s*광주/g,'곤지암');
  if (!/경기(?:도|권)|서울|지역|권역|장소|행사|에서|출장|[0-9]\s*(?:곳|군데)|^(?:[가-힣·\s]+)(?:이요|입니다|예요)?$/.test(t)) return undefined;
  if (/(?:지역|장소|주소|권역)[^.!?\n]{0,15}(?:미정|모르|몰라|확인\s*중)/.test(t)) return {region:null,mixed:false};
  if (/말고|아니라|비교|또는|혹은|출발|본사|거주/.test(t)) return undefined;
  // 여러 지역이 명시된 경우 한 곳의 출장비를 전체에 곱하지 않는다.
  const hits = [];
  for(const word of regionWords) {
    if(t.includes(word)) {
      const group=resolveRegion(data.travel,word);
      if(group) hits.push(group);
      t=t.split(word).join(' ');
    }
  }
  const broad = /경기(?:도|권)/.test(t);
  const groups=[...new Set(hits)];
  if(groups.length>1 || (broad&&groups.length&&groups.some(g=>!g.includes('경기')))) return {region:null,mixed:true};
  if(groups.length===1) return {region:groups[0],mixed:false};
  if(broad) return {region:'경기권(임시)',mixed:false};
  return undefined;
}
function perSiteQuantity(t) {
  const p = parseMultiSite('다회 행사 '+t);
  if(p?.servingsPerSite!=null) return {n:p.servingsPerSite,unit:p.servingUnit};
  const matches=[...String(t).matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)\s*(잔|인분|명|개)\s*씩/g)];
  if(matches.length===1 && !/(?:약|대략|최대|최소)\s*\d+|\d+\s*[~～–-]\s*\d+|총\s*\d+/.test(t)){
    const n=Number(matches[0][1].replace(/,/g,''));
    if(Number.isSafeInteger(n)&&n>0&&n<=100000) return {n,unit:matches[0][2]};
  }
  return null;
}
function readMultiSite(texts,data) {
  let ctx=null;
  for (const raw of texts||[]) {
    const t=String(raw||'');
    if(SINGLE.test(t) && !isComparison(t) && !SITE_SUBSET.test(t)) {ctx=null;continue;}
    if(/다른\s*(?:행사|견적)|새로운\s*행사|새\s*상담/.test(t)&&!parseMultiSite(t)) {ctx=null;continue;}
    if(isComparison(t)) continue;
    const p=parseMultiSite(t);
    const actual = p && (EVENT.test(t) || !!ctx || /다회\s*행사/.test(t));
    const hadContext=!!ctx;
    if(actual && !ctx) ctx={siteCount:null,servingsPerSite:null,servingUnit:null,region:null,mixed:false,power:'unknown',ownGenerator:undefined,partialGenerator:null,menu:null,menuUnconfirmed:false,gas:null,gasDetail:null,powerDetail:null,callback:false,active:true};
    if(!ctx) continue;
    // "10곳 늘어서 45곳"·"전체 45곳 중 10곳만"처럼 전체 수를 분명히 말하면 그 수(#222 v10 TC-06 — 숫자가 둘이라 미정이 되던 일)
    // 일부 조건에 붙은 "총 10곳"(발전기가 있는 곳이 총 10곳, 총 10곳만 전기 가능)은 전체 수가 아님. "전체 45곳 중"은 전체 수. 가정·확인 중인 수는 확정하지 않음(#222 GPT 재검수)
    const whole=/(?:전체|총|모두)\s*(\d+)\s*(?:곳|군데)\s*(?:중|가운데)/.exec(t)||/(?:늘어|늘어나|추가돼|추가되어|추가해|더해져|줄어|줄어들어)서?\s*(?:총\s*)?(\d+)\s*(?:곳|군데)/.exec(t)
      ||(!SITE_SUBSET.test(t)&&/(?:전체|총|모두)\s*(\d+)\s*(?:곳|군데)/.exec(t));
    const hypo=/\d+\s*(?:곳|군데)\s*(?:이면|이라면|일\s*경우|인지|일지|일\s*수도|정도면)/.test(t);
    if(actual && hadContext && whole && !hypo && Number(whole[1])>1) ctx.siteCount=Number(whole[1]);
    else if(actual && !(hadContext && hypo) && (p.siteCount!==null || SITE.test(t)) && (!hadContext || !SITE_SUBSET.test(t))){
      // 첫 발화에 전체/일부 수가 함께 있으면 명시된 전체 숫자만 사용한다.
      const subset=SUBSET_CONDITION.exec(t);
      const total=subset?parseMultiSite(t.slice(0,subset.index)):null;
      ctx.siteCount=subset?(total?.siteCount??null):p.siteCount;
    }
    if(actual && p.servingsPerSite!==null) {ctx.servingsPerSite=p.servingsPerSite;ctx.servingUnit=p.servingUnit;}
    const q=perSiteQuantity(t);
    if(q) {ctx.servingsPerSite=q.n;ctx.servingUnit=q.unit;}
    // "총 45곳인지 확인 중"은 장소 수 확인이지 수량 확인이 아님 — 장소당 수량 유지(#222 GPT 재검수)
    else if(!hypo&&/(?:장소|지점|현장|곳|인분|잔|수량)[^.!?\n]{0,12}(?:미정|모르|몰라|확인\s*중)/.test(t)){ctx.servingsPerSite=null;ctx.servingUnit=null;}
    // 한 권역이라 명시한 경우에만 공통 출장비를 적용한다. 지역별 섞인 조건은 담당자 확인.
    const reg=regionFrom(t,data);
    if(reg){ctx.region=reg.region;ctx.mixed=reg.mixed;}
    if(/지역마다|장소마다|지점마다|일부\s*(?:장소|지역|지점)|곳은\s*다르/.test(t)&&/지역|출장비|전기/.test(t)&&!q){ if(/지역|출장비/.test(t)){ctx.region=null;ctx.mixed=true;} }
    const gt=multiGasTurn(t);
    if(gt) {
      // 일부 장소만 사용 가능해져도 다른 장소의 제한이 해제된 것은 아니다.
      if(GAS_MIXED.test(t)) ctx.gas=gt==='no'||ctx.gas==='no'?'no':'unknown';
      else if(gt==='yes' && ctx.gas==='no' && !GAS_UNIFORM.test(t)) ctx.gas='unknown';
      else ctx.gas=gt;
      // 제한 상태가 동일하더라도 장소별 세부 제약이 바뀌면 담당자에게 추가 전달한다.
      ctx.gasDetail=GAS_MIXED.test(t)?cleanLeadValue(t,180):null;
    }
    if(NO_CALLBACK.test(t)) ctx.callback=false;
    else if(CALLBACK.test(t)&&!CALLBACK_INFO.test(t)) ctx.callback=true;
    const uniform=/모두|전부|전체|모든\s*(?:곳|장소|지점)|각\s*(?:장소|지점)|전\s*지점/.test(t);
    const previousPower=ctx.power, previousPowerDetail=ctx.powerDetail;
    if(POWER_WORD.test(t)&&!POWER_QUESTION.test(t)){
      // 가스 구절의 '불가'를 전기 불가로 읽지 않게 전기 판정은 가스 구절을 뺀 말로(12-14 REQ-089)
      const pt=withoutGasClauses(t);
      const mixed=SITE_SUBSET.test(t)||mixedSites(t,uniform);
      if(mixed){
        ctx.power='unknown';
        // 일부 현장의 제약은 비용과 독립적으로 유지한다. 전화번호/이메일 등은 세부 조건 문자열에 포함하지 않는다.
        const count=[...t.matchAll(/(\d+)\s*(?:곳|군데|개\s*(?:장소|지점|현장|사업장))/g)].at(-1);
        const polarity=/불가|불가능|없|안\s*(?:돼|되)|못\s*쓰/.test(pt)?'사용 불가':/가능|있|지원/.test(pt)?'사용 가능':'확인 필요';
        ctx.powerDetail=(count?count[1]+'곳':'일부 장소')+' 전기 '+polarity+' · 나머지 장소 별도 확인';
      }else if(UNKNOWN.test(t)){
        ctx.power='unknown';ctx.powerDetail=null;
      }else if(uniform){
        if(/불가(?:능)?\s*(?:한\s*건\s*)?(?:아니|아닙|아님)|금지\s*아니/.test(pt)||(/가능|있|지원/.test(pt)&&!/불가|없|안\s*(?:돼|되)|못\s*쓰/.test(pt))) {ctx.power='yes';ctx.powerDetail=null;}
        else if(/불가|없|안\s*(?:돼|되)|못\s*쓰/.test(pt)){ctx.power='no';ctx.powerDetail=null;}
      }
    }
    // 전기 제약의 범위가 바뀌면 이전 범위의 발전기 준비를 새 범위에 자동 적용하지 않는다.
    if(previousPower!==ctx.power || previousPowerDetail!==ctx.powerDetail){
      ctx.partialGenerator=null;
      if(ctx.power==='yes' || previousPower==='no' || ctx.powerDetail) ctx.ownGenerator=undefined;
    }
    if(/발전기/.test(t)&&!GENERATOR_QUESTION.test(t)){
      const held=!GENERATOR_NOT_OWN.test(t)&&!GENERATOR_OWN.test(t)&&GENERATOR_HELD.test(t);
      const own=GENERATOR_NOT_OWN.test(t)?false:GENERATOR_OWN.test(t)||held?true:GENERATOR_RENTAL.test(t)&&!GENERATOR_NO_RENTAL.test(t)?false:undefined;
      if(own!==undefined){
        const restricted=ctx.power==='unknown' && ctx.powerDetail?.includes('사용 불가');
        const scope=restricted?ctx.powerDetail.split(' 전기 ')[0]:null;
        const requested=[...t.matchAll(/(\d+)\s*(?:곳|군데)/g)].at(-1);
        const sameScope=requested && scope===requested[1]+'곳';
        if(restricted && (GENERATOR_REFERENCE.test(t)||sameScope) && (!requested||sameScope)){
          ctx.partialGenerator={scope,own,...(held?{held:true}:{})};
        }else if(uniform&&!held&&!mixedSites(t,uniform)&&!SITE_SUBSET.test(t)&&!/\d+\s*(?:곳|군데)\s*만/.test(t)){
          ctx.ownGenerator=own;
          ctx.partialGenerator=null;
        }else if(ctx.power==='no'){
          // 전체 장소 전기 불가에서 일부 장소만 고객 준비: 앞서 전체 고객 준비(무료)였어도 해제하고 대여 기준으로 계산,
          // 범위는 담당자 조정용으로 전달(#236 GPT 검수). 일부 준비를 못 하게 됐으면(취소) 범위 표시도 지움
          ctx.ownGenerator=undefined;
          ctx.partialGenerator=own?{scope:requested?requested[1]+'곳':'일부 장소',own,...(held?{held:true}:{})}:null;
        }
      }
    }
    // 가격이 확실한 단일 기본 메뉴만 정확히 계산. 복수 메뉴/비표준 구성은 최소 음식값 기준으로 표시.
    const n=normalized(t);
    const menus=[...new Map((data.menus||[]).map(m=>[m.name,m])).values()];
    const found=menus.filter(m=>{const k=normalized(m.name.split('(')[0]);return k.length>=2&&n.includes(k);});
    const exact=found.filter(m=>!found.some(other=>other!==m&&normalized(other.name.split('(')[0]).length>normalized(m.name.split('(')[0]).length&&normalized(other.name.split('(')[0]).includes(normalized(m.name.split('(')[0]))));
    if(exact.length===1&&!/변경|추가|대신|라떼로|음료\s*\d+\s*종|개씩|ea\s*→|구성\s*바꿔/.test(t)){
      ctx.menu=exact[0].name;ctx.menuUnconfirmed=false;
    }else if(exact.length>1||/메뉴\s*(?:미정|모르|변경|추가)|음료\s*변경|라떼로|구성\s*변경|개씩/.test(t)){ctx.menu=null;ctx.menuUnconfirmed=true;}
  }
  return ctx;
}
function buildMultiSite(ctx,data) {
  if(!ctx||!ctx.siteCount||ctx.siteCount<2) return {status:'needs_details',priority:'important',needsManager:true};
  if(data.commitBlocked) return {status:'needs_details',priority:'important',needsManager:true,reason:'menu_unverified'};   // 계약 경로에서 메뉴판 최신 값을 못 읽음 — 새 예상 금액을 만들지 않음(이슈 #238)
  const menu=(data.menus||[]).find(m=>m.name===ctx.menu);
  const compatible=menu&&ctx.servingsPerSite&&['잔','인분'].includes(ctx.servingUnit)&& (ctx.servingUnit!=='잔'||menu.cat==='커피음료') && ctx.servingsPerSite>=menu.min && Number.isSafeInteger(menu.price)&&menu.price>0;
  const exact=compatible && Number.isSafeInteger(menu.price*ctx.servingsPerSite) && menu.price*ctx.servingsPerSite<=1e9;
  const q=estimateMultiSite({groups:[{count:ctx.siteCount,foodPerSite:exact?menu.price*ctx.servingsPerSite:null,
    travelPerSite:ctx.region&&!ctx.mixed?travelFee(data.travel,ctx.region):null,travelEstimated:ctx.region==='경기권(임시)',
    power:ctx.power,ownGenerator:ctx.power==='no'&&ctx.ownGenerator!==true?false:ctx.ownGenerator}],generatorFee:Number.isSafeInteger(data.fees?.gen)&&data.fees.gen>=0?data.fees.gen:null});
  return {...q,menu:exact?menu.name:null,servingsPerSite:ctx.servingsPerSite,servingUnit:ctx.servingUnit,region:ctx.region,mixed:ctx.mixed};
}
function powerLabel(ctx){
  if(ctx.powerDetail)return ctx.powerDetail+(ctx.partialGenerator?' · '+ctx.partialGenerator.scope+(ctx.partialGenerator.held?' 발전기 보유(손님 말)·사용 가능 여부 담당자 확인':ctx.partialGenerator.own?' 고객 자체 발전기 준비':' 발전기 지원 필요·담당자 확인'):'');
  if(ctx.power==='no'&&ctx.ownGenerator!==true&&ctx.partialGenerator?.own)return '전체 장소 전기 사용 불가 · 발전기 대여 기준 · '+ctx.partialGenerator.scope+(ctx.partialGenerator.held?' 발전기 보유(손님 말) — 사용 가능 여부·대여비 조정 담당자 확인':' 고객 자체 발전기 준비(대여비 조정 담당자 확인)');
  if(ctx.power==='yes')return '전체 장소 전기 사용 가능';
  if(ctx.power==='no')return ctx.ownGenerator===true?'전체 장소 전기 사용 불가 · 고객 자체 발전기 준비':'전체 장소 전기 사용 불가 · 발전기 대여 기준';
  return '장소별 전기 사용 여부 확인 필요';
}
const won=n=>Number(n).toLocaleString('ko-KR')+'원';
function staffQuote(ctx,q) {
  const info=[ctx.siteCount?ctx.siteCount+'곳':'장소 수 미정',ctx.region|| (ctx.mixed?'복수 권역·장소별 확인':'지역 미정'),ctx.servingsPerSite?'장소당 '+ctx.servingsPerSite+ctx.servingUnit:'장소별 인분 미정',q.menu||ctx.menu||'메뉴 구성 미정'].join(' · ');
  return q.status!=='estimate'?info+' / 예상 금액 미산정 · 담당자 확인':
    [info,'장소별 음식값 기준 '+won(q.breakdown[0].foodPerSite)+(q.foodPendingSites?' (최소 음식값 기준 임시, 구성 확인)':''),'음식값 '+won(q.food),'출장비 '+(q.travelPendingSites?'미포함·별도 확인':won(q.travel)+(q.provisionalSites?' (세부 지역 확인 후 조정)':'')),'발전기 '+(q.generatorPendingSites?'미포함·필요 장소 확인':won(q.generator)), '공급가액 '+won(q.subtotal)+' (확정 전 예상 금액)', '부가세 포함 '+won(q.total),'장소별 옵션·일정·메뉴 조율 필요, 주문/배차 확정 아님'].join('\n');
}
function customerReply(ctx,q,english=false) {
  // 전체 전기 불가 + 일부 장소만 고객 발전기 준비: 금액은 전체 대여 기준, 해당 장소 대여비는 담당자 조정(#236 GPT 검수)
  const partialOwn=ctx.power==='no'&&ctx.ownGenerator!==true&&ctx.partialGenerator?.own?ctx.partialGenerator.scope:null;
  if(english) return q.status==='estimate'? 'For '+q.siteCount+' sites, the preliminary estimate is **'+q.subtotal.toLocaleString('en-US')+' KRW (VAT excluded)**. This is based on '+(q.foodPendingSites?'the minimum food order per site; you can meet the minimum by adding other items such as snacks':'the known menu and quantity')+'. '+(q.travelPendingSites?'Travel charges are not included; ':'')+(q.provisionalSites?'Travel fees may change with the exact locations; ':'')+(q.generatorPendingSites?'generator charges may apply; ':'')+(partialOwn?'generator rental is included for all sites for now, and our team will adjust it for the sites where you provide your own generator; ':'')+'staff will confirm location-specific costs, menu, dates and vehicle availability.':'We can coordinate multiple catering sites. Please share the approximate number of sites; our team can check the arrangements.';
  if(q.status!=='estimate') return (ctx.siteCount?'현재 조건으로는 전체 예상 금액을 확정하기 어려워 담당자가 확인해 드려요.':'대략 몇 곳에서 진행하실 예정인지 알려 주시면 예상 견적을 안내해 드릴게요.');
  const lines=[q.siteCount+'곳 기준 **약 '+won(q.subtotal)+'(부가세 별도)**으로 예상돼요.',
    q.foodPendingSites?'장소당 음식값 최소 '+won(RULES.MIN_FOOD)+' 기준으로 잡은 예상 금액이에요. 실제 메뉴 구성과 인분에 따라 달라질 수 있어요. 간식 같은 다른 메뉴와 함께 구성하셔서 최소 금액만 맞춰 주시면 그대로 진행할 수 있어요.':q.menu+' 장소당 '+ctx.servingsPerSite+ctx.servingUnit+' 기준으로 계산했어요.'];
  if(q.travelPendingSites)lines.push('출장비는 장소별 지역 확인이 필요해 합계에 포함하지 않았어요.');
  else if(q.provisionalSites)lines.push('출장비는 경기권 임시 기준으로 적용했으며 세부 지역에 따라 조정될 수 있어요.');
  if(q.generatorPendingSites){
    // 일부 장소만 전기 조건을 말한 경우 나눠 안내(#259) — 금액은 그대로(발전기 미포함), 나머지 장소는 담당자 확인
    const part=/^(\d+)곳 전기 (사용 가능|사용 불가)/.exec(ctx.powerDetail||''), n=part?Number(part[1]):0, rest=q.siteCount-n;
    if(part&&n>0&&rest>0)lines.push(part[2]==='사용 가능'?n+'곳은 전기 사용이 가능하다고 하셨어요. 나머지 '+rest+'곳은 전기 사용 여부를 담당자가 확인하며, 전기 사용이 어려운 장소는 발전기 비용이 추가될 수 있어요(예상 금액 미포함).':n+'곳은 전기 사용이 어렵다고 하셨어요. 이 장소들은 발전기 비용이 추가될 수 있고(예상 금액 미포함), 나머지 '+rest+'곳의 전기 조건과 함께 담당자가 확인해 안내드려요.');
    else lines.push('전기 사용이 어려운 장소는 발전기 비용이 추가될 수 있어요.');
  }
  else if(partialOwn)lines.push('발전기 대여 비용은 우선 전체 장소 기준으로 포함했어요. '+partialOwn+(ctx.partialGenerator.held?'은 발전기가 있다고 하셔서, 실제 사용 가능 여부와 해당 장소의 대여비는 담당자가 확인해 조정해 드려요.':'은 고객님이 발전기를 준비하신다고 하셔서, 해당 장소의 대여비는 담당자가 확인해 조정해 드려요.'));
  else if(q.generator)lines.push('확인된 발전기 대여 비용을 포함했어요.');
  lines.push('현장마다 일정·메뉴·전기·출력물 등 조건이 다를 수 있어 최종 견적과 차량 배정은 운영 매니저가 확인해 드려요.');
  return lines.join('\n\n');
}
// 직원 문자 칸(#262·#289 관찰 A): 손님이 말한 행사 날짜·시간. 처음 말한 값을 쓰고, 그 뒤에는 변경 요청 문장("○일로 바꿔 주세요")일 때만 바꿈
// — 질문("오후 3시에도 가능한가요?")·마감("12월 20일까지 답 주세요")·지난 일("작년 12월 10일")이 확정값처럼 문자에 찍히지 않게(#293 검수).
// 한 말에 날짜가 여럿이면 'multiple'(보드 확인). 연락·회신 시각은 행사 시간이 아님. 달력에 없거나 지난 날짜는 버림.
// 시간은 손님이 말한 만큼만: 시작만 말하면 시작 시각만(기본 3시간 종료를 만들지 않음), 오전·오후 없는 1~6시는 확인 필요
const CONTACT_TIME=/전화|통화|연락|회신|콜백|답변/;
const NOT_EVENT_DATE=/결제|입금|계약|회신|답\s*(?:을|좀)?\s*(?:주|부탁|드)|마감|작년|지난\s*(?:해|번|달)|예전/;
// 변경 요청: 변경 동사가 있는 말 + "시간은 오후 2시로요"·"○ 말고 ○"처럼 값을 (으)로 바꾸는 말(#293 재검수 — 동사 없는 변경이 묻히던 일)
// "말고"는 날짜·시각 값 바로 뒤일 때만("24일 말고", "12시 말고") — "오전 말고 오후에 전화"는 변경 아님(#293 최종 검수)
const WHEN_CHANGE=/(?:시간|시각|날짜|일정|요일)\s*(?:은|는|을|를|도)?[^.?!\n]{0,20}(?:으로|로)(?:\s*(?:요|해|할게|부탁|변경|바꿔|진행)|\s*[.!~]*\s*$)|\d{1,2}\s*(?:일|시|:\d{2})\s*(?:은|는)?\s*말고/;
// 다시 읽는 건 새 값(숫자 날짜·시각)이 있을 때만, "그대로·동일·유지"면 건드리지 않음 — 확정값이 확인 필요로 지워지지 않게
const TIME_VALUE=/\d{1,2}\s*시(?!간)|\d{1,2}:\d{2}/;
const NUM_DATE=/\d{1,2}\/\d{1,2}|\d{4}[-.]\d{1,2}[-.]\d{1,2}/;   // 숫자만 쓴 날짜(12/26, 2026.12.26) — 공용 변경 판정은 "○월 ○일"만 봄
// 마감 날짜("12/20까지", "12월 20일 전에")는 행사 날짜 변경이 아님 — 다시 읽기·변경 판정 전에 지움(#293 최종 검수)
const DEADLINE_DATE=/(?:\d{4}[-.]\d{1,2}[-.]\d{1,2}|\d{1,2}\/\d{1,2}|(?:\d{1,2}\s*월\s*)?\d{1,2}\s*일)\s*(?:까지|전까지|전에|이전)/g;
const DATE_VALUE=/\d{1,2}\s*(?:월|일(?!정))|\d{1,2}\/\d{1,2}|\d{4}[-.]\d{1,2}[-.]\d{1,2}|내일|모레/;
const KEEP_WHEN=/그대로|동일|같아요|같습니다|같게|유지/;
// 유지·연락 시각 판정은 마디마다("날짜는 그대로, 시간만 오후 2시로" — 바뀐 칸만 읽음, #293 최종 검수)
const parts=t=>String(t).split(/[,!?\n]|\.(?!\d)|(?<=하고|이고)\s+/).map(x=>x.trim()).filter(Boolean);
function eventWhen(texts,now){
  const today=new Date(now+9*3600e3).toISOString().slice(0,10);
  const realDate=d=>{const t=new Date(d+'T00:00:00Z');return !isNaN(t)&&t.toISOString().slice(0,10)===d&&d>=today;};
  const readDate=t=>{if(NOT_EVENT_DATE.test(t))return null;const ds=[...new Set(eventDates(t,now).filter(realDate))];return ds.length?(ds.length>1?'multiple':ds[0]):null;};
  const readTime=t=>{
    if(CONTACT_TIME.test(t))return null;
    const r=timeFromRequest(t), [s,e]=String(r.value||'').split('~'), v=r.value&&(r.defaulted||!e||e<=s?s:r.value), h=v&&Number(v.slice(0,2));   // 종료가 시작보다 앞서면("오후 1시부터 4시까지" → 04:00) 종료를 추측하지 않고 시작만
    return v&&!(h>=1&&h<=6&&!/오전|오후|새벽|아침|저녁|밤|낮/.test(t))?v:null;
  };
  let date=null,time=null;
  for(const raw of texts){
    const t=String(raw||''), change=looksLikeChange(t)||WHEN_CHANGE.test(t)||(CHANGE_VERB.test(t)&&NUM_DATE.test(t.replace(DEADLINE_DATE,' ')));
    // 처음 말한 값은 읽히면 씀. 정해진 뒤에는 그 칸을 바꾸는 변경 요청일 때만 — 새 값을 확정할 수 없으면 옛 값 대신 확인 필요(null)
    if(date===null)date=readDate(t);
    else if(change){const c=parts(t).map(x=>x.replace(DEADLINE_DATE,' ')).filter(x=>DATE_VALUE.test(x)&&!KEEP_WHEN.test(x));if(c.length)date=readDate(c.join(' '));}
    if(time===null)time=readTime(t);
    else if(change){const c=parts(t).filter(x=>TIME_VALUE.test(x)&&!KEEP_WHEN.test(x)&&!CONTACT_TIME.test(x));if(c.length)time=readTime(c.join(' '));}
  }
  return {date,time};
}
// 직원 문자에 넣을 다회 행사 값: 모르는 칸은 null(문자에서 확인 필요). 지역·메뉴는 서버가 정한 목록 값만
function staffNoticeInfo(ctx,when){
  const area=ctx.mixed?'장소별 지역 다름(보드 확인)':ctx.region==='경기권(임시)'?'경기권(세부 지역 확인 필요)':ctx.region||null;
  return {...when,area,menu:ctx.menuUnconfirmed?null:ctx.menu||null,sites:ctx.siteCount||null,perSite:ctx.servingsPerSite||null,unit:ctx.servingUnit||null};
}
// 연락처와 함께 남긴 말(이름·회사·메모 — #262): 모델 없이 이름을 추측하지 않고, 손님 본인 연락처가 든 말에서 연락처만 빼고 그대로 담당자 전달에 남김
function contactNote(texts,own){
  const mine=[...own.phones,...own.emails].map(String);
  const digits=s=>String(s).replace(/\D/g,'');
  // 보드·담당자 전달에만 감(직원 문자 아님). 연락처 외 긴 숫자(계좌·카드·주민번호 등)는 가리고 한 말당 120자까지
  return texts.filter(t=>mine.some(c=>String(t).includes(c)||(digits(c).length>=9&&digits(t).includes(digits(c)))))
    .map(t=>String(t).replace(new RegExp(PHONE_SRC,'g'),' ').replace(new RegExp(EMAIL_SRC,'g'),' ').split(CARD_SUBMIT).join(' ').split(CARD_SUBMIT_INQ).join(' ')
      .replace(/(?:\d[\s-]?){8,}\d/g,'(숫자 생략)').replace(/(?<![가-힣])(?:연락처|전화번호|번호|이메일|메일)\s*(?:는|은|:)?\s*(?:입니다|이에요|예요|요)?/g,' ').replace(/[\s.,:/]+/g,' ').trim().slice(0,120))
    .filter(t=>/[가-힣A-Za-z]{2,}/.test(t)).slice(-2).join(' / ');
}
function staffSummary(ctx,q){
  return staffQuote(ctx,q)+'\n전기 조건: '+powerLabel(ctx)+(ctx.ownGenerator===true&&ctx.power!=='no'?'\n고객 자체 발전기 준비':'')+(ctx.gasDetail?'\n장소별 가스 조건: '+ctx.gasDetail:'')+(ctx.callback?'\n담당자 통화 요청':'');
}
async function runMultiSite({ctx,conv,messages,req,res,inState,meta,usage,sessionId,page}){
  const {allUserTexts,own,leadBefore,alertPending,retryAsNew,resent,english,lastUser,urgentDays,saveFailed}=conv;
  const q=buildMultiSite(ctx,conv.menuData);
  let reply=customerReply(ctx,q,english);
  // 기존 강화 B 정책 유지: 운영 구조는 한 번만, 특정 날짜의 실제 배정은 담당자 확인.
  if(!messages.some(m=>m.role==='assistant'&&/직영 차량 13대|13 company-operated trucks/.test(m.content))) {
    reply=(english?'We operate 13 company-operated trucks and can coordinate overlapping events in different regions. Our team will confirm availability for your dates.':'직영 차량 13대로 운영해서 여러 지역 일정이 같은 날 겹쳐도 대응할 수 있는 구조예요. 날짜별 차량 배정은 담당자가 확인해서 안내드려요.')+'\n\n'+reply;
  }
  if(!english && !ctx.region && !ctx.mixed && !ctx.servingsPerSite && !UNKNOWN.test(String(lastUser?.content||'')) && !/지역별로|장소별로|지점별로/.test(String(lastUser?.content||''))) reply+='\n\n가능한 범위에서 행사 지역과 인원을 알려 주세요. 미정이면 운영 매니저와 조율하실 수 있어요.';
  if(urgentDays!==null)reply=withUrgentEventGuidance(reply,english);
  const summary=staffSummary(ctx,q);
  const prev=readMultiSite(allUserTexts.slice(0,-1),conv.menuData);
  const prevEstimate=prev?buildMultiSite(prev,conv.menuData):null;
  const prevSummary=prev?staffSummary(prev,prevEstimate):'';
  const sameEstimate=prevEstimate?.status===q.status && prevEstimate?.subtotal===q.subtotal;
  const latest=String(lastUser?.content||'');
  const canSend=!!(own.phones.length||own.emails.length);
  const gasChange=!!ctx.gas && (ctx.gas!==prev?.gas || ctx.gasDetail!==prev?.gasDetail);
  const callbackAsk=CALLBACK.test(latest)&&!NO_CALLBACK.test(latest)&&!CALLBACK_INFO.test(latest);
  const callbackInfo=CALLBACK_INFO.test(latest)&&/알려|어디|몇\s*번|뭐|무엇|[?？]|what|where|give me/i.test(latest);
  const callbackChanged=ctx.callback!==!!prev?.callback;
  const when=eventWhen(allUserTexts,conv.requestTime), prevWhen=eventWhen(allUserTexts.slice(0,-1),conv.requestTime);
  const whenChanged=when.date!==prevWhen.date||when.time!==prevWhen.time;   // 날짜·시간은 견적 요약에 없어 따로 봄(#262)
  const conditionChanged=summary!==prevSummary || gasChange || whenChanged;
  const change=leadBefore && !isComparison(latest) && (conditionChanged || callbackChanged || looksLikeChange(latest));
  if(callbackAsk||callbackInfo){
    reply=english?`You can call our main number **${PHONE_TEXT}**.`:`담당자와 통화하시려면 대표번호 **${PHONE_TEXT}**로 연락해 주세요.`;
    if(callbackAsk&&canSend&&leadBefore&&!change&&!alertPending&&!saveFailed)reply+='\n\n'+(english?'Your existing request is on file.':'기존 상담이 접수되어 있어요.');
  }else if(prev&&leadBefore&&sameEstimate&&ctx.partialGenerator&&JSON.stringify(ctx.partialGenerator)!==JSON.stringify(prev.partialGenerator)){
    reply=english?'We have noted the generator arrangement for the restricted site(s). The preliminary estimate is unchanged. Our team will confirm site-specific requirements.':ctx.partialGenerator.scope+(ctx.partialGenerator.held?'은 발전기가 있다고 하신 내용을 담당자가 사용 가능 여부와 함께 확인해 드려요.':ctx.partialGenerator.own?'은 고객님이 발전기를 준비하시는 것으로 확인했어요.':'은 발전기 지원이 필요한 것으로 확인했어요.')+' 예상 견적은 이전과 같고, 장소별 세부 조건은 담당자가 확인해 드려요.';
  }else if(prev&&leadBefore&&sameEstimate&&ctx.gas==='yes'&&prev.gas!=='yes'&&GAS_UNIFORM.test(latest)){
    reply=english?'Gas is available at all sites. The preliminary estimate is unchanged.':'모든 장소에서 가스 사용이 가능한 것으로 확인했어요. 예상 견적은 이전과 같아요.';
  }else if(prev&&!conditionChanged&&leadBefore&&/같은\s*날|동시|일정|배정/.test(latest)&&/[?？]|가능한가요|가능할까요/.test(latest)){
    reply=english?'Our team must confirm vehicle availability for your event dates.':'직영 차량 13대로 운영하고 있어요. 같은 날 모든 장소의 실제 배차 가능 여부는 담당자가 확인해 드려요.';
  }else if(prev&&!conditionChanged&&leadBefore&&UNKNOWN.test(latest)){
    reply=english?'We can leave that detail unconfirmed for our team to check.':'아직 미정인 조건은 그대로 두고 담당자가 확인할 수 있어요. 예상 견적은 이전과 같아요.';
  }
  if(multiGasTurn(String(lastUser?.content||''))!=='yes') reply=withGasNotice(reply,allUserTexts,english);
  if(ctx.gas==='no' && !reply.includes(english?GAS_NOTICE.en:GAS_NOTICE.ko)) reply+='\n\n'+(english?GAS_NOTICE.en:GAS_NOTICE.ko);
  if(ctx.gas==='unknown' && /가스|\bgas\b/i.test(String(lastUser?.content||'')) && !reply.includes(english?GAS_NOTICE.en:GAS_NOTICE.ko)) reply+='\n\n'+(english?'Gas availability must be checked separately for each site.':'가스 사용 가능 여부는 장소별로 확인이 필요해요.');
  let card=null,lstate=null;
  meta.multiSite={...q,context:ctx};
  // 이전에 전달한 문장이라도 중간에 조건이 바뀌었다면 실제 복귀 요청이다.
  // 같은 상태의 중복 전송은 handleLead의 마지막 전달 스냅샷에서 차단한다.
  if(canSend&&(!leadBefore||alertPending||change&&(!resent||conditionChanged||callbackChanged))){
    const input={contactName:leadBefore?'(앞 접수와 같은 손님)':'미기재',phone:own.phones.at(-1)||'',email:own.emails.at(-1)||'',region:ctx.region||'',menu:[ctx.siteCount?ctx.siteCount+'곳':'장소 수 미정',ctx.servingsPerSite?'장소당 '+ctx.servingsPerSite+ctx.servingUnit:'장소별 인분 미정',ctx.menu].filter(Boolean).join(' · '),note:cleanLeadValue('중요 거래처 · 다회 행사 — 장소별 조건/최종 견적 확인 / '+(ctx.callback?'담당자 통화 요청 / ':'')+(contactNote(allUserTexts,own)?'연락처와 함께 남긴 말: '+contactNote(allUserTexts,own)+' / ':'')+(when.date||when.time?'손님이 말한 일정: '+[when.date==='multiple'?'여러 날짜':when.date,when.time].filter(Boolean).join(' ')+' / ':'')+'전기 조건: '+powerLabel(ctx)+' / 고객 요청: '+allUserTexts.filter(t=>EVENT.test(t)||/전기|가스|발전기|지역|날짜|시간|현수막|\d+\s*곳/.test(t)).slice(-5).join(' / '),900),isUpdate:leadBefore&&!retryAsNew,...(change?{changes:cleanLeadValue('손님 말 그대로: '+latest,200)}:{})};
    const vet=vetContact(input,messages);
    if(!vet.status){
      if(vet.dropPhone)delete input.phone;
      if(vet.dropEmail)delete input.email;
      const out=await handleLead(input,{sessionId,userTexts:allUserTexts,botTexts:[],history:messages.filter(m=>m.role==='assistant').map(m=>m.content),calcs:[],prevCond:{},prevSnap:inState.snap,lastUserText:latest,multiSite:{quote:summary,context:ctx,estimate:q,notice:staffNoticeInfo(ctx,when)}});
      if(out.snap)meta.leadSnap=out.snap;
      meta.tools.push({name:'submit_lead',input,status:out.status,delivery:out.delivery,fields:out.fields});
      meta.lead=true;
      lstate=leadState([out.delivery]);
      if(callbackAsk&&lstate==='delivered'&&!out.sameAsSent)reply+='\n\n'+(english?'Your request for a call has been sent to our staff.':'통화 요청도 담당자에게 전달했어요.');
      if(!out.sameAsSent)reply+='\n\n'+leadMark(lstate==='delivered'?'delivered':'stored',change?'change':input.isUpdate?'update':'new',english);
      else if(callbackAsk)reply+='\n\n'+(english?'The same request has already been sent.':'동일한 통화 요청은 이미 전달되어 있어요.');
    }
  }else if(!canSend&&!leadBefore){
    const lang=english?'en':'ko', shown=messages.some(m=>m.role==='assistant'&&String(m.content).includes(MULTI_CARD[lang]));
    const skipped=messages.some(m=>m.role==='user'&&SKIP_TEXT.test(m.content)) || (shown&&SKIP_SAID.test(latest));
    if(!skipped){card='ask';if(!shown||callbackAsk)reply+='\n\n'+MULTI_CARD[lang];}
  }
  meta.usage=usage;
  const lg=await logChat({sessionId,page,userText:latest,reply,meta}).catch(()=>({ok:false}));
  if(boardRequired(lstate)&&!lg?.ok){
    await alertFailure('error',{where:'다회 행사 접수',reason:leadFailReason(lstate),sessionId});
    res.logRec=lg;   // 못 넣은 기록은 화면에 암호화해 맡김 → 다음 요청·복구 요청에서 다시 저장(#292)
    // 직원 알림이 접수된 경우 전달한 상담 상태(snap)를 유지 — 다음 턴 변경 판단이 신규로 되돌아가지 않게(#290)
    return res.status(200).json({reply:leadFailReply(lstate,english,meta.tools.filter(t=>t.name==='submit_lead').map(t=>t.delivery)),usage,leadFailed:true,state:{type:'catering',...(lstate==='delivered'&&meta.leadSnap?{snap:meta.leadSnap}:{})}});
  }
  // 단일 행사 cond를 유지하지 않는다. 다음 턴에도 사용자 메시지로 다회 조건을 재구성한다.
  return res.status(200).json({reply,usage,state:{type:'catering',...(meta.leadSnap?{snap:meta.leadSnap}:inState.snap?{snap:inState.snap}:{})},...(card?{card,cardKind:'inquiry'}: {})});
}
module.exports={readMultiSite,buildMultiSite,staffQuote,powerLabel,customerReply,runMultiSite};
