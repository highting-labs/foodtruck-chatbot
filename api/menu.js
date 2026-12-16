// api/menu.js
// 빠른 견적 화면(index.html)이 메뉴·가격·출장비·기타비용을 받아 가는 곳.
// 원본은 보드 견적 메뉴판(src/menu/menu-source.js). 원가는 애초에 받지 않는다.
const { getMenuData } = require('../src/menu/menu-source.js');
const { PHONE_TEXT } = require('../src/config/company-contact.js');   // 화면 안내용 대표번호(이슈 #182) — 메뉴를 못 불러와도 함께 보냄

module.exports = async function handler(req, res) {
  try {
    const d = await getMenuData();
    res.setHeader('Cache-Control', d.commitBlocked ? 'no-store' : 's-maxage=300, stale-while-revalidate=600');   // Vercel 쪽 5분 캐시(최신 확인 못 한 응답은 캐시하지 않음)
    return res.status(200).json({
      source: d.source, at: d.at,
      menus: d.menus.map(m => (m.note ? { n: m.name, p: m.price, c: m.cat, d: m.note } : { n: m.name, p: m.price, c: m.cat })),   // d = 메뉴판 비고(세트 구성 등)
      cats: d.cats.map(c => ({ c: c.cat, label: c.label, min: c.min })),
      travel: d.travel,
      fees: d.fees,
      phone: PHONE_TEXT,
      ...(d.commitBlocked ? { commitBlocked: true } : {}),   // 계약 경로에서 최신 값을 못 읽음 — 화면은 이 금액을 확약하지 않음(서버 검증·접수는 '메뉴판 최신 확인 필요'로 담당자 확인)
    });
  } catch (e) {
    return res.status(500).json({ error: String(e), phone: PHONE_TEXT });
  }
};
