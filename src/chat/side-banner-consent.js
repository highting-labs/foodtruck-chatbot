// src/chat/side-banner-consent.js — 좌·우 옆면 현수막(유료 맞춤) 동의 판정(#261)
// 원칙: 손님이 그 면을 따로 제작해 달라고 분명히 요청한 때만 동의. 가격 질문·문구/로고 변경·거절·다른 옵션 이야기·모호한 "네"는 동의 아님.
// 판정은 절(문장·"하고/없고"·쉼표·and/but) 단위로, 좌·우를 말한 절만 봄 → "발전기는 필요 없어요"·"상단은 기본으로"가 옆면 결정을 덮지 않음.

const BOTH = /좌\s?·?\s?우|양쪽|양옆|둘\s?다|옆면|both\s+sides|each\s+side|two\s+sides|side\s+banners/i;
const LEFT = /좌측|왼쪽|좌\s?(?:면|쪽|현수막)|\bleft\b/i;
const RIGHT = /우측|오른쪽|우\s?(?:면|쪽|현수막)|\bright\b/i;
const BANNER = /현수막|배너|banner|sign/i;
// 거절·기본 디자인(절 안에서만)
const NEG = /하지\s?(?:말|마|않)|말아|않아도|안\s?(?:해|하|만들|할|넣)|빼|취소|필요\s?없|없어도|기본|됐어요|괜찮|싫|don'?t|do\s+not|no\s+need|not\s+need|without|skip|remove|cancel|default|standard|basic|\bno\b/i;
// 질문(가격·가능 여부) — 요청이 아님
const ASK = /얼마|가격|비용|금액|인가요|일까요|되나요|나요|까요|\?|how\s+much|what.*cost|price/i;
// 따로 만들어 달라는 말(문구·로고 이야기가 함께 있으면 '따로·별도·맞춤·새로'처럼 현수막 자체를 만드는 말만 인정)
const MAKE_STRONG = /따로|별도|맞춤|새로|custom|separate/i;
const MAKE = /따로|별도|맞춤|새로|추가|제작|만들|넣어|해\s?주|custom|separate|\badd\b|make|print|include|want/i;
const WORDING = /문구|글자|글씨|내용|텍스트|로고|이미지|사진|wording|text|logo/i;
const ONLY = /만\s|만$|만으로|만\s?(?:해|따로|맞춤)|only|just/i;
// 보류·고민(아직 결정 아님) — 요청이 아님(GPT 재검수 7543251256)
const HOLD = /생각\s?(?:중|해\s?볼|해\s?보|하고\s?있)|고민|나중에|보류|검토|결정\s?(?:할게|하겠|못|안|전)|수도\s?있|지\s?몰라|모르겠|글쎄|아직|maybe|might|not\s+sure|later|think\s+about|consider|undecided/i;
// 고르는 질문("따로 제작할까요, 아니면 기본으로 할까요?") — "네"로는 어느 쪽인지 알 수 없음
const CHOICE = /아니면|또는|혹은|어느\s?쪽|어떤\s?걸|중\s?(?:어느|무엇|뭘)|\bor\b|\bwhich\b/i;

const stripQuotes = (t) => String(t || '').replace(/[“"‘「『][^”"’」』]*[”"’」』]/g, ' ').replace(/(^|\s)'[^']*'/g, ' ');
const clauses = (t) => stripQuotes(t).split(/[.!\n;,]|(?<=\?)|그리고|(?<=[없있하되])고\s|\band\b|\bbut\b/i).map((s) => s.trim()).filter(Boolean);
function sidesOf(c) {
  if (BOTH.test(c)) return ['좌', '우'];
  const s = [LEFT.test(c) && '좌', RIGHT.test(c) && '우'].filter(Boolean);
  return s.length ? s : null;
}

// 손님 말 하나 → { add: 면[], del: 면[], only: bool } (옆면 결정이 없으면 null)
function parseSides(text) {
  const all = stripQuotes(text);
  if (!BANNER.test(all) && !/좌\s?·?\s?우|좌측|우측|옆면|양쪽/.test(all)) return null;
  let add = [], del = [], only = false, seen = false;
  for (const c of clauses(text)) {
    const sides = sidesOf(c);
    if (!sides) continue;
    if (!BANNER.test(c) && !/좌\s?·?\s?우|좌측|우측|옆면|양쪽|왼쪽|오른쪽/.test(c) && !BANNER.test(all)) continue;
    seen = true;
    if (NEG.test(c)) { del = [...new Set([...del, ...sides])]; continue; }
    if (ASK.test(c) || HOLD.test(c)) continue;
    const make = WORDING.test(c) ? MAKE_STRONG.test(c) : MAKE.test(c);
    if (!make) continue;
    add = [...new Set([...add, ...sides])];
    if (ONLY.test(c) && sides.length === 1) only = true;
  }
  if (!seen || (!add.length && !del.length)) return null;
  return { add: add.filter((s) => !del.includes(s)), del, only };
}

// 손님 말 하나만 보고 정할 수 있는 결정(계산 없는 턴의 상태·알림용): 요청 → 그 면, 전부 거절 → [], 그 밖 → undefined
function sidesFromText(text) {
  const p = parseSides(text);
  if (!p) return undefined;
  if (p.add.length) return p.add;
  return p.del.length === 2 ? [] : undefined;
}

// 챗봇의 마지막 질문이 옆면 제작 하나만 물었을 때 그 면(여러 질문을 함께 했으면 null — 다른 질문에 "네"일 수 있음)
function askedSides(bot) {
  const qs = String(bot || '').split(/(?<=[.?!？])\s+|\n/).map((s) => s.trim()).filter((s) => /\?|까요/.test(s));
  if (qs.length !== 1) return null;
  const q = qs[0];
  if (CHOICE.test(q)) return null;
  if (!/따로|맞춤|제작|custom|separate/i.test(q) || !/현수막|옆면|좌|우|banner|side/i.test(q)) return null;
  return sidesOf(q) || ['좌', '우'];
}

// 대화 전체의 마지막 좌·우 결정(면 배열) — 없으면 undefined. texts: [{ role, text }] 손님 말 원문
function sidesDecision(texts) {
  let cur, prevBot = '';
  for (const { role, text } of texts) {
    if (role === 'assistant') { prevBot = String(text || ''); continue; }
    const p = parseSides(text);
    if (p) {
      let base = Array.isArray(cur) ? cur : [];
      base = base.filter((s) => !p.del.includes(s));
      base = p.only ? p.add : [...new Set([...base, ...p.add])];
      cur = ['좌', '우'].filter((s) => base.includes(s));
    } else {
      const asked = askedSides(prevBot);
      const a = String(text || '').trim();
      if (asked && a.length <= 20) {
        // 답에 질문·보류가 있으면 결정 아님(이미 동의했으면 그대로 유지), 거절·기본이 있으면 "네"로 시작해도 거절, 그 밖의 "네"만 동의
        if (ASK.test(a) || HOLD.test(a)) { /* 기존 결정 유지 */ }
        else if (/^(아니|아뇨|no\b)/i.test(a) || NEG.test(a)) cur = (Array.isArray(cur) ? cur : []).filter((s) => !asked.includes(s));
        else if (/^(네|예|넵|응|좋아요|좋습니다|그렇게|해\s?주세요|부탁|yes|sure|ok|please)/i.test(a)) cur = ['좌', '우'].filter((s) => asked.includes(s) || (cur || []).includes(s));
      }
    }
    prevBot = '';
  }
  return cur;
}

module.exports = { parseSides, sidesFromText, sidesDecision };
