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
