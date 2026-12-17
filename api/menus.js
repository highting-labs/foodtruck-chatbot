// api/menus.js — 견적 통합 개편 메뉴 목록(M0 §2-2). 기존 빠른 견적용 api/menu.js(가격 포함)는 그대로 둠
// 기능 스위치 HOME_QUOTE_V2=1일 때만 열림. 가격·최소 수량 숫자 없음(연락처 전 금액 비공개, H-D21)
const { guard, send, fail } = require('../src/consult/http.js');
const { getMenuData } = require('../src/menu/menu-source.js');
const { menusView } = require('../src/consult/menus-view.js');

module.exports = async function handler(req, res) {
  if (!guard(req, res, ['GET'])) return;
  try {
    const d = await getMenuData();
    // 보드 판(version)·id 없는 대체 메뉴(공개 뷰·사본)는 내보내지 않음 — 화면은 id로 담고 접수도 판이 있어야 하므로 '다시 시도'로(홈페이지 합의 12-18)
    if (typeof d.version !== 'string' || !d.version) return fail(res, 503, 'menu_unavailable');
    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
    return send(res, 200, { ok: true, source: d.source, ...menusView(d) });
  } catch (e) {
    return fail(res, 503, 'store_unavailable');
  }
};
