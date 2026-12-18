// src/consult/catalog.js — 메뉴·가격 판(version) 하나로 통일(GPT #340·#342 P1)
// GET /api/menus의 version, 견적 미리보기 menu_version, 접수 snapshot menu_version이 모두 이 함수 하나로 계산됨
// 입력: 실제 로더(getMenuData) 반환 {menus, travel, travelIds, fees, feeIds} 또는 보드 행 {rows}. 조회 시각·행 순서와 무관, 가격·id·이름이 바뀌면 바뀜
const { createHash } = require('node:crypto');

const list = (v) => (Array.isArray(v) ? v : []);
function sortedKeys(value) {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortedKeys(value[k])]));
}
const stableJson = (v) => JSON.stringify(sortedKeys(v));

function catalogVersion(d = {}) {
  const entries = [...list(d.rows), ...list(d.menus)].map((r) => stableJson({
    id: r.id ?? null, name: r.name, category: r.category ?? r.cat, unit: r.spec ?? r.unit,
    price: r.unit_price ?? r.price, type: r.type, active: r.active,
  })).sort();
  const body = { entries, travel: d.travel || {}, travelIds: d.travelIds || {}, fees: d.fees || {}, feeIds: d.feeIds || {}, serviceIds: d.serviceIds || {} };
  return createHash('sha256').update(stableJson(body)).digest('hex').slice(0, 16);
}

module.exports = { catalogVersion, stableJson };
