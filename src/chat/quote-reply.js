const { quoteSpec, condQuote, amounts, itemUnit } = require('../notification/quote-spec.js');
const { DRINK_RESET } = require('./request-parsers.js');

const TOTAL = /^\s*(?:[-·•]\s*)?(?:\*\*\s*)?(?:합계|총액|공급가액|음식값|Total|Food subtotal)\s*(?:[:—]\s*)?(?:\*\*\s*)?\d/i;
// 최소 주문 맞춤 줄은 '金액'·'금액 없이'처럼 모델이 글자를 바꿔 써도 가격 줄로 봄 — 못 알아보면 서버 명세 아래에 한 번 더 남던 일(#306)
const COST = /^\s*(?:[-·•]\s*)?(?:\*\*)?(?:출장비|Travel fees?|좌[·\s]*우\s*(?:맞춤\s*)?현수막|Custom side banners|자가발전기|발전기|Generator|추가\s*시간|Additional serving time|X\s*배너|스티커|섹터\s*이동|모니터|실내\s*부스|최소\s*주문(?:\s*\S{1,3})?\s*맞춤)[^\n]*?(?:[:—=]|\d[\d,]*\s*(?:원|KRW)|무료|미포함|별도 확인)/i;
const ITEM = /(?:\d[\d,]*\s*(?:원|KRW)\s*[×x*]\s*\d|\d+\s*(?:잔|인분|cups?|servings?)\s*[:—=]\s*\d)/i;
const VAT = /^\s*(?:[-·•※]\s*)?(?:부가세\s*(?:별도|포함)|VAT\s*(?:\(10%\)\s*is\s*not\s*included|excluded|included))/i;   // ※ 줄 = 서버가 합계 아래 붙이는 부가세 안내(12-16) — 모델이 베껴 써도 한 번만

function quoteRedisplay(reply, previous, messages, lastUserText) {
  const quote = condQuote(previous);
  if (!quote) return null;
  const totalMatches = (text) => String(text || '').split('\n').some((line) => TOTAL.test(line) && amounts(line.replace(/\(.*$/, ''))[0] === quote.subtotal);
  const shown = messages.some((m) => m.role === 'assistant' && totalMatches(m.content));
  if (!shown) return null;
  const requested = /(?:견적|합계|공급가액)[^.!?\n]{0,25}(?:다시|재표시)|(?:다시|앞서)\s*(?:보여|안내|받은\s*견적)|(?:show|repeat).{0,14}(?:quote|estimate|total)/i.test(lastUserText || '');
  return requested || totalMatches(reply) ? { ...quote, status: 'ok' } : null;
}

function withQuoteDetails(reply, calcs, english, lastUserText) {
  const quote = calcs[calcs.length - 1];
  // 조건 확인·연락처 카드·대략 금액은 기존 도구 결과와 노출 범위를 그대로 둔다.
  if (!quote || quote.status !== 'ok' || quote._gate || !quote.items?.length) return reply;
  // v11 비교 견적: 이번 답에서 두 구성 이상을 계산하고 모델이 비교 표를 썼으면 표를 그대로 둠 — 마지막 견적 명세로 바꾸면
  // 표의 가격 줄이 지워지고 마지막 구성 카드 하나만 남던 일(실제 모델 재회귀 C). 표의 금액은 앞 단계의 금액 막음이 이번 계산 결과로만 남김
  const okCalcs = calcs.filter((c) => c && c.status === 'ok' && !c._gate && c.items?.length);
  if (new Set(okCalcs.map((c) => c.subtotal)).size >= 2) {
    if (/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/m.test(reply)) return picsAfterTotal(reply);
    // 표 없이 쓴 비교: 앞 구성의 명세를 서버 값으로 마지막 구성 명세 위에 함께 보임(앞 구성 줄이 빠지고 카드 하나만 남지 않게)
    // 비교는 메뉴 구성이 다른 계산만(같은 메뉴를 인분만 바꿔 다시 부른 재계산은 마지막 것만 — 독립 검수), 구성이 같아도 답이 그 합계를 말했으면 비교로 봄
    const names = (c) => c.items.map((it) => it.name).sort().join('|');
    const others = okCalcs.filter((c, i) => c.subtotal !== quote.subtotal && okCalcs.findLastIndex((d) => d.subtotal === c.subtotal) === i
      && (names(c) !== names(quote) || amounts(reply).includes(c.subtotal)));
    if (others.length) {
    const own = (line) => others.some((c) => c.items.some((it) => line.includes(it.name.split('(')[0].trim()))) && /\d[\d,]*\s*(?:원|KRW)/i.test(line) && !quote.items.some((it) => line.includes(it.name.split('(')[0].trim()));
    // 모델이 쓴 음료 목록(└ 줄)은 어느 구성 것인지 알 수 없어 빼고, 구성마다 서버 계산의 구성 내용을 붙임(간편 음료 목록이 베이직 카드 아래 붙던 일 — 실제 모델 재회귀 C)
    // 손님이 음료를 바꾼 구성(희망 구성·우유 음료 업그레이드)은 기본 구성 대신 희망 구성만(독립 검수: 바꾼 손님에게 '기본 구성'이 나가던 일)
    const extra = (c) => c.drinkWish ? [`${english ? 'Requested selection' : '희망 구성'}: ${c.drinkWish}`]
      : (c._input && Array.isArray(c._input.milkDrinks) && c._input.milkDrinks.length) ? []
      : c.items.filter((it) => it.contents).map((it) => `└ ${english ? 'Standard selection' : '기본 구성'}: ${it.contents}`);
    const spec = (c) => { const d = quoteSpec(c, { customer: true, english }); d.splice(c.items.length, 0, ...extra(c)); return d; };
    const body = reply.split('\n').filter((l) => !own(l) && !/^\s*(?:└|희망 구성:)/.test(l)).join('\n');
    const mainLines = withQuoteDetails(body, [quote], english, lastUserText).split('\n');
    const lastItem = quoteSpec(quote, { customer: true, english })[quote.items.length - 1];
    const li = mainLines.findIndex((l) => l === lastItem);
    if (li >= 0) mainLines.splice(li + 1, 0, ...extra(quote));
    const main = mainLines.join('\n');
    const first = quoteSpec(quote, { customer: true, english })[0];
    const at = main.indexOf(first);
    const blocks = others.map((c) => spec(c).join('\n')).join('\n\n') + '\n\n';
    return at < 0 ? main + '\n\n' + blocks.trim() : main.slice(0, at) + blocks + main.slice(at);
    }
  }

  const detail = quoteSpec(quote, { customer: true, english });
  const total = detail.pop();
  const lines = reply.split('\n');
  const briefItems = new Set(quote.items.map((i) => i.name.split('(')[0].trim() + ' ' + i.servings + itemUnit(i.name, i.unit)));
  const isPriceLine = (line) => TOTAL.test(line) || COST.test(line) || ITEM.test(line) || VAT.test(line)
    || briefItems.has(line.trim().replace(/^[-·•]\s*/, ''))
    || (quote.items.some(({ name }) => line.includes(name)) && /\d[\d,]*\s*(?:원|KRW)/i.test(line));
  const start = lines.findIndex(isPriceLine);
  // 구성 변경·희망 음료 안내는 가격 줄과 별개다. 기존 보정이 작성한 문구를 살린다.
  const notes = lines.filter((line) => /^\s*(?:└|희망 구성:)/.test(line));
  const contents = notes.filter((line) => /^\s*└/.test(line));
  const defaults = DRINK_RESET.test(lastUserText || '') ? quote.items.filter((item) => item.contents) : [];
  if (defaults.length) contents.splice(0, contents.length, ...defaults.map((item) => `└ ${english ? 'Standard selection' : '기본 구성'}: ${item.contents}`));
  detail.splice(quote.items.length, 0, ...contents);
  const wish = defaults.length ? [] : notes.filter((line) => /^\s*희망 구성:/.test(line));
  const block = [...detail, ...wish, total];
  const out = start < 0
    ? [lines.filter((line) => !notes.includes(line)).join('\n').trim(), block.join('\n')].filter(Boolean).join('\n\n')
    : [...lines.slice(0, start).filter((line) => !notes.includes(line)), ...block, ...lines.slice(start).filter((line) => !isPriceLine(line) && !notes.includes(line))].join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return picsAfterTotal(out);
}

// 견적 답의 사진(메뉴판 등)은 합계 아래로 — 사진 묶음이 견적 명세보다 위에 크게 뜨던 일(v8 TC-07 견적 명세·사진 순서)
const IMG_LINE = /^\s*!\[[^\]]*\]\([^)\s]+\)\s*$/;
function picsAfterTotal(text) {
  const ls = text.split('\n'), ti = ls.findIndex((l) => TOTAL.test(l) && /합계|Total/i.test(l));
  if (ti < 0 || !ls.slice(0, ti).some((l) => IMG_LINE.test(l))) return text;
  const imgs = ls.slice(0, ti).filter((l) => IMG_LINE.test(l));
  const rest = ls.filter((l, i) => !(i < ti && IMG_LINE.test(l)));
  return (rest.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n\n' + imgs.map((l) => l.trim()).join('\n')).trim();
}

module.exports = { withQuoteDetails, picsAfterTotal, quoteRedisplay };
