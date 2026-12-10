// 직원 문자 발송 기록(staff_notices) 실제 경합 검증 — **시험 DB 전용**, 문자 발송 없음(#264, GPT 재검수 7543250368)
// 같은 키에 동시에 선점을 보내 정확히 하나만 claimed:true인지, 실패 기록 재선점도 하나만인지, 결과 기록이 정확히 1행인지 확인.
// 운영 값을 실수로 쓰지 않도록 운영과 다른 변수 이름만 읽음: RACE_DB_URL, RACE_DB_ANON, RACE_DB_KEY(시험 DB의 chat_log_secret)
// 실행: node scripts/staff-notice-race.js --test-db   (시험 DB에 race-test-… 행이 남음. 지우기는 시험 DB 관리자가)
const N = 20;
const { RACE_DB_URL: url, RACE_DB_ANON: anon, RACE_DB_KEY: key } = process.env;
if (!process.argv.includes('--test-db') || !url || !anon || !key) {
  console.error('시험 DB 전용: RACE_DB_URL·RACE_DB_ANON·RACE_DB_KEY를 넣고 --test-db로 실행'); process.exit(2);
}
const rpc = async (name, args) => {
  const r = await fetch(`${url}/rest/v1/rpc/${name}`, { method: 'POST', headers: { apikey: anon, Authorization: `Bearer ${anon}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_key: key, ...args }) });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const run = Date.now().toString(36);
const row = (k, extra = {}) => ({ notice_key: k, event_key: 'race' + run, session_id: 'race-test-' + run, source: 'chat', lead_kind: 'new', channel: 'sms', recipient_no: 1, accept_state: 'sending', final_state: 'pending', ...extra });
const claimedCount = (rs) => rs.filter((r) => r.status === 200 && Array.isArray(r.data) && r.data.some((x) => x.claimed === true)).length;
const results = [];
const check = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} — ${detail}`); };

(async () => {
  const k = `race${run}:1`;
  // 1) 새 키 동시 선점 N개 → 정확히 1개
  const first = await Promise.all(Array.from({ length: N }, () => rpc('staff_notice_claim', { p_rows: [row(k)] })));
  check('새 키 동시 선점', claimedCount(first) === 1, `claimed:true ${claimedCount(first)}/${N}, 오류 ${first.filter((r) => r.status !== 200).length}`);
  // 2) 결과 기록: 정확히 1행, 다시 기록하면 0행(sending 아님)
  const s1 = await rpc('staff_notice_settle', { p_rows: [{ notice_key: k, accept_state: 'failed', final_state: 'failed', fail_reason: 'race_test' }] });
  const s2 = await rpc('staff_notice_settle', { p_rows: [{ notice_key: k, accept_state: 'accepted', final_state: 'pending' }] });
  check('결과 기록 1행 → 재기록 0행', s1.data === 1 && s2.data === 0, `첫 ${JSON.stringify(s1.data)}, 두 번째 ${JSON.stringify(s2.data)}`);
  // 3) 실패 기록 동시 재선점 N개 → 정확히 1개
  const again = await Promise.all(Array.from({ length: N }, () => rpc('staff_notice_claim', { p_rows: [row(k, { retry_failed: true })] })));
  check('실패 기록 동시 재선점', claimedCount(again) === 1, `claimed:true ${claimedCount(again)}/${N}`);
  // 4) 잘못된 키는 거절(쓰기 권한 확인)
  const bad = await fetch(`${url}/rest/v1/rpc/staff_notice_claim`, { method: 'POST', headers: { apikey: anon, Authorization: `Bearer ${anon}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_key: 'wrong-key', p_rows: [row(k + 'x')] }) });
  check('잘못된 키 거절', bad.status >= 400, `HTTP ${bad.status}`);
  // 5) anon은 표를 직접 읽지 못함(RLS)
  const read = await fetch(`${url}/rest/v1/staff_notices?select=notice_key&limit=1`, { headers: { apikey: anon, Authorization: `Bearer ${anon}` } });
  const rows = read.ok ? await read.json().catch(() => null) : null;
  check('anon 직접 읽기 차단', !read.ok || (Array.isArray(rows) && rows.length === 0), `HTTP ${read.status}, 행 ${Array.isArray(rows) ? rows.length : '-'}`);
  console.log(`\n시험 세션: race-test-${run} (시험 DB에 남음)`);
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error('실행 오류:', e && e.message); process.exit(1); });
