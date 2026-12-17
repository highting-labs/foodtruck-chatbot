// src/consult/set-choices.js — 커피세트 음료 선택 정책(사용자 확정 12-17, 기존 챗봇 정책 11-27과 같음)
// - 실속 2종·간편 4종: 기본 구성(fixed), 클래식 15종+: 전체 구성(all) — 고르지 않음, choices 없음
// - 베이직 7종: 제공 가능한 음료 목록(챗봇 확정 데이터 CLASSIC_DRINKS)에서 손님이 7종 선택
// GET /api/menus(표시)와 간편견적 서버 검증이 이 파일 하나를 씀 — 홈페이지에 목록을 따로 적지 않음
const { CLASSIC_DRINKS } = require('../knowledge/knowledge.js');

const SELECTABLE = new Map([['베이직세트(커피음료 7종)', 7]]);
const isSet = (name) => /세트\s*\(\s*커피음료/.test(String(name || ''));   // 커피세트만(분식 세트 등은 구성이 이름에 있어 해당 없음)

/** 세트 행의 고르는 개수: 보드 구조화 값(양의 정수 또는 명시적 null)이 있으면 그것, 없으면 확정 정책. 세트가 아니면 undefined */
function pickCountOf(row) {
  if (!row) return undefined;
  if (Object.prototype.hasOwnProperty.call(row, 'pick_count') && (row.pick_count === null || (Number.isSafeInteger(row.pick_count) && row.pick_count > 0))) return row.pick_count;
  if (!isSet(row.name)) return undefined;
  return SELECTABLE.get(row.name) ?? null;
}

/** 'pick'(손님이 고름) | 'all'(15종+ 전체 구성) | 'fixed'(기본 구성) | undefined(커피세트 아님) — 홈페이지 계약 selection_mode */
function selectionMode(row) {
  const pc = pickCountOf(row);
  if (pc === undefined) return undefined;
  if (Number.isSafeInteger(pc)) return 'pick';
  return /\d+\s*종\s*\+/.test(String(row.name)) ? 'all' : 'fixed';
}

/** 손님이 고를 수 있는 음료 목록(고르는 세트만) */
const choicesOf = (row) => (Number.isSafeInteger(pickCountOf(row)) ? [...CLASSIC_DRINKS] : null);

/** 서버 검증 → null(통과) | 'pick_count'(개수 불일치) | 'duplicate'(중복) | 'not_allowed'(목록 밖 음료, 또는 기본 구성 세트에 선택을 보냄) */
function checkChoices(row, picked) {
  const list = Array.isArray(picked) ? picked : [];
  const pc = pickCountOf(row);
  if (!Number.isSafeInteger(pc)) return pc === null && list.length ? 'not_allowed' : null;
  if (new Set(list).size !== list.length) return 'duplicate';
  if (list.some((d) => !CLASSIC_DRINKS.includes(d))) return 'not_allowed';
  if (list.length !== pc) return 'pick_count';
  return null;
}

module.exports = { pickCountOf, choicesOf, checkChoices, selectionMode };
