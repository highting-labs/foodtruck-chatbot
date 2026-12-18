// src/consult/menus-view.js — GET /api/menus 응답(M0 §2-2·§2-3-1 3·4, 10장 C-8). 가격·최소 수량 숫자는 넣지 않음
// - id: 보드 quote_menus id(EA마다 다른 행). 가격·검증은 늘 개별 id
// - group: 같은 메뉴의 EA 변형 묶음 — 이름에서 "(Nea)"를 뺀 값. 화면 표시용으로만 씀(사용자 승인 12-17)
// - pick_count·choices·composition: 커피세트 음료 정책(src/consult/set-choices.js, 사용자 확정 12-17)
//   커피세트에만 selection_mode: 'pick'(베이직 — pick_count 7 + choices) | 'fixed'(실속·간편) | 'all'(클래식). composition = 챗봇 확정 기본 구성 문구
// - regions: 출장비 행 이름으로 만든 출장 지역 목록(금액 없음)
// - version: 메뉴·가격 판(보드 판이 있으면 그 값, 없으면 catalogVersion). 가격은 내보내지 않고 바뀌었는지만 알림 — 제출 때 price_changed 판정에 씀
const { catalogVersion } = require('./catalog.js');
const { pickCountOf, choicesOf, selectionMode } = require('./set-choices.js');

const EA = /\s*\(\s*\d+\s*ea\s*\)\s*$/i;
const groupOf = (name) => { const g = String(name).replace(EA, '').trim(); return g !== name ? g : null; };

// 판 계산은 snapshot과 같은 함수(src/consult/catalog.js) 하나 — GET menus → preview → submit 판이 어긋나지 않게(GPT #340)
// 보드 판(site_menus_read version)이 있으면 그 값 — 견적 미리보기·접수 스냅샷 menu_version(quick-input·snapshot)과 같은 값이어야 price_changed가 맞음(홈페이지 격리 시험 X3 결함, 12-18)
const menusVersion = (data) => (typeof data.version === 'string' && data.version ? data.version : catalogVersion(data));

function menusView(data) {
  const menus = (data.menus || []).map((m) => {
    const o = { id: m.id ?? null, name: m.name, cat: m.cat, unit: m.spec || '인' };
    const g = groupOf(m.name); if (g) o.group = g;
    // 보드 구조화 값 우선(숫자 또는 명시적 null), 칸이 없으면 확정 정책(GPT #340)
    const mode = selectionMode(m);
    if (mode) {
      o.selection_mode = mode;
      if (mode === 'pick') { o.pick_count = pickCountOf(m); o.choices = choicesOf(m); }
      if (m.note) o.composition = m.note;
    }
    return o;
  });
  const ids = data.travelIds || {};
  const regions = Object.keys(data.travel || {}).map((label) => ({ key: ids[label] != null ? String(ids[label]) : label, label }));
  return { menus, regions, version: menusVersion(data) };
}

module.exports = { menusView, menusVersion, groupOf };
