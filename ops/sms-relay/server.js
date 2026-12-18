// ops/sms-relay/server.js — 직원 문자 중계(고정 IP 소형 서버에서 실행, #264)
// 왜: 솔라피는 2026-11-11부터 발송 키에 허용 IP가 필수인데 Vercel에는 고정 출구 IP가 없음 → 고정 IP 서버 1대가 대신 보냄
// 하는 일: 챗봇이 보낸 문자 본문을 솔라피로 전달(수신자·발신번호는 이 서버 설정으로 고정 — 다른 번호로는 못 보냄), 결과 조회 전달
// 의존성 없음(Node 20+ 내장 모듈만). 앞단 Caddy가 HTTPS를 맡고 이 프로그램은 127.0.0.1에서만 받음
// 환경변수(/etc/sms-relay.env, 저장소에 적지 않음): SOLAPI_API_KEY, SOLAPI_API_SECRET, SOLAPI_SENDER, STAFF_TO, RELAY_TOKEN, PORT(기본 8080), MAX_PER_HOUR(기본 60)
//   STAFF_TO: 담당자 번호. 쉼표로 여러 명(최대 5명, 12-18 매니저 3명). 첫 번호의 결과만 챗봇에 돌려줌(보드 결과 추적은 첫 번호 기준), 나머지는 같이 보내고 실패는 로그에 건수만
//   개발자 장애 문자(#287): OPS_TO(개발자 번호 — 없으면 장애 문자는 거절하고 담당자 번호로 보내지 않음), MAX_OPS_PER_HOUR(기본 6)·MAX_OPS_PER_DAY(기본 20, 손님 접수 문자 한도와 따로),
//   OPS_STATE_FILE(장애 문자 보낸 시각 기록 — 재시작해도 상한 유지. 없거나 저장이 안 되면 장애 문자는 보내지 않음)
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');

const API = 'https://api.solapi.com';
const PORT = Number(process.env.PORT || 8080);
const MAX_PER_HOUR = Number(process.env.MAX_PER_HOUR || 60);
const digits = (s) => String(s || '').replace(/\D/g, '');
const SENDER = digits(process.env.SOLAPI_SENDER);
// 쉼표 목록 → 휴대폰 번호만, 중복 제거, 최대 5명
const parseStaff = (s) => [...new Set(String(s || '').split(',').map(digits).filter((n) => /^01\d{8,9}$/.test(n)))].slice(0, 5);
const STAFF = parseStaff(process.env.STAFF_TO);
const OPS_TO = /^01\d{8,9}$/.test(digits(process.env.OPS_TO)) ? digits(process.env.OPS_TO) : '';
const MAX_OPS_PER_DAY = Number(process.env.MAX_OPS_PER_DAY || 20);
const OPS_STATE_FILE = String(process.env.OPS_STATE_FILE || '');
const MAX_OPS_PER_HOUR = Number(process.env.MAX_OPS_PER_HOUR || 6);
const TOKEN = String(process.env.RELAY_TOKEN || '');
const KEY = String(process.env.SOLAPI_API_KEY || '');
const SECRET = String(process.env.SOLAPI_API_SECRET || '');

function authHeader() {
  const date = new Date().toISOString();
  const salt = crypto.randomBytes(32).toString('hex');
  const signature = crypto.createHmac('sha256', SECRET).update(date + salt).digest('hex');
  return `HMAC-SHA256 apiKey=${KEY}, date=${date}, salt=${salt}, signature=${signature}`;
}

// 공유 토큰 확인(길이·내용 모두 일정 시간 비교)
function authorized(req) {
  const got = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(TOKEN);
  // 바이트 길이로 비교 — 문자열 길이가 같아도 한글 등은 바이트 수가 달라 timingSafeEqual이 예외를 던짐(GPT 검수 7543023799)
  if (want.length < 32 || got.length !== want.length) return false;
  return crypto.timingSafeEqual(got, want);
}

// 발송 폭주 방지(직원 알림은 하루 수십 건 — 넘으면 이상 상황)
// 장애 문자는 따로 셈 — 장애가 몰려도 손님 접수 문자 한도를 먹지 않게(#287)
const sent = [];
const DAY = 24 * 3600 * 1000;
// 장애 문자 보낸 시각(24시간치) — 파일에서 읽어 재시작해도 이어서 셈
// 파일 없음(ENOENT) = 처음 시작 → 빈 기록. 읽기 실패·JSON 손상·숫자 아닌 값 = 기존 기록 확인 불가 → 장애 문자 중단(opsBroken). 손님 접수 문자는 영향 없음
let opsBroken = false;
const opsSent = (() => {
  if (!OPS_STATE_FILE) return [];
  let raw;
  try { raw = fs.readFileSync(OPS_STATE_FILE, 'utf8'); }
  catch (e) { if (e && e.code === 'ENOENT') return []; opsBroken = true; console.error('ops state unreadable'); return []; }
  try {
    const a = JSON.parse(raw);
    if (!Array.isArray(a) || !a.every((t) => Number.isSafeInteger(t) && t > 0)) throw new Error('bad');
    return a.filter((t) => Date.now() - t < DAY).sort((x, y) => x - y);
  } catch { opsBroken = true; console.error('ops state corrupt'); return []; }
})();
const opsReady = () => !!(OPS_TO && OPS_STATE_FILE && !opsBroken);
// 장애 문자 상한(1시간·24시간) — 넘으면 true
function opsOver(now = Date.now()) {
  while (opsSent.length && now - opsSent[0] >= DAY) opsSent.shift();
  return opsSent.filter((t) => now - t < 3600 * 1000).length >= MAX_OPS_PER_HOUR || opsSent.length >= MAX_OPS_PER_DAY;
}
// 보내기 전에 기록을 파일에 먼저 남김(임시 파일 → 이름 바꾸기). 실패하면 보내지 않음
function opsRecord(now) {
  opsSent.push(now);
  try { fs.writeFileSync(OPS_STATE_FILE + '.tmp', JSON.stringify(opsSent)); fs.renameSync(OPS_STATE_FILE + '.tmp', OPS_STATE_FILE); return true; }
  catch { opsSent.pop(); console.error('ops state save failed'); return false; }
}
function overLimit(now = Date.now()) {
  while (sent.length && now - sent[0] > 3600 * 1000) sent.shift();
  return sent.length >= MAX_PER_HOUR;
}

const reply = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };

function readBody(req, limit = 8 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function send(req, res) {
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return reply(res, 400, { errorCode: 'BadRequest', errorMessage: 'invalid body' }); }
  const m = (body && body.message) || {};
  const text = String(m.text || '');
  const type = m.type === 'LMS' ? 'LMS' : m.type === 'SMS' ? 'SMS' : '';
  if (!type || !text || text.length > 1000) return reply(res, 400, { errorCode: 'BadRequest', errorMessage: 'type/text' });
  // purpose: 'ops'(개발자 장애 문자)면 OPS_TO, 그 밖은 STAFF_TO. 다른 값은 거절(#287)
  const ops = m.purpose === 'ops';
  if (m.purpose !== undefined && !ops) return reply(res, 400, { errorCode: 'BadRequest', errorMessage: 'purpose' });
  if (ops && !opsReady()) return reply(res, 400, { errorCode: 'OpsRecipientMissing', errorMessage: 'OPS_TO/OPS_STATE_FILE' });
  const now = Date.now();
  if (ops ? opsOver(now) : overLimit(now)) return reply(res, 429, { errorCode: 'RelayRateLimit', errorMessage: 'too many messages' });
  if (ops) { if (!opsRecord(now)) return reply(res, 503, { errorCode: 'OpsStateUnavailable', errorMessage: 'state' }); }
  else sent.push(now);
  // 수신자·발신번호는 이 서버 설정만 씀(요청에 들어온 번호는 무시)
  const base = { from: SENDER, type, text, ...(type === 'LMS' ? { subject: String(m.subject || (ops ? '챗봇 장애' : '푸드트럭 상담')).slice(0, 40) } : {}) };
  const tos = ops ? [OPS_TO] : STAFF;
  // 받는 사람마다 따로 보냄(동시에). 응답은 첫 번호 결과 — 챗봇 결과 판정·조회가 메시지 하나를 따라가므로 모양을 바꾸지 않음
  const results = await Promise.all(tos.map((to) => sendOne({ ...base, to })));
  const extraFail = results.slice(1).filter((x) => x.status !== 200).length;
  if (extraFail) console.error(`staff extra send failed: ${extraFail}/${results.length - 1}`);   // 번호·본문은 남기지 않음
  return reply(res, results[0].status, results[0].body);
}

async function sendOne(message) {
  try {
    const r = await fetch(API + '/messages/v4/send', { method: 'POST', headers: { Authorization: authHeader(), 'Content-Type': 'application/json' }, body: JSON.stringify({ message }), signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => null);
    // 응답은 솔라피 모양 그대로(번호 칸은 뺌) — 챗봇의 결과 판정(classify)을 그대로 씀
    if (j && typeof j === 'object') { delete j.to; delete j.from; }
    return { status: r.status, body: j || {} };
  } catch (e) {
    return { status: 504, body: { errorCode: 'RelayUpstream', errorMessage: String((e && e.name) || 'error') } };
  }
}

async function list(req, res, url) {
  const ids = url.searchParams.getAll('messageIds[]').filter((x) => /^[A-Za-z0-9]{8,64}$/.test(x)).slice(0, 100);
  if (!ids.length) return reply(res, 400, { errorCode: 'BadRequest', errorMessage: 'messageIds[]' });
  const q = new URLSearchParams([...ids.map((id) => ['messageIds[]', id]), ['limit', String(ids.length)]]);
  try {
    const r = await fetch(`${API}/messages/v4/list?${q}`, { headers: { Authorization: authHeader() }, signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || typeof j !== 'object') return reply(res, r.ok ? 502 : r.status, j || {});
    // 목록이 없거나 객체가 아니면 정상 빈 목록으로 바꾸지 않고 502 — 직접 조회와 같은 엄격 검증(GPT 재검수 7543250368)
    const ml = j.messageList;
    if (!ml || typeof ml !== 'object' || Array.isArray(ml)) return reply(res, 502, { errorCode: 'RelayUpstreamSchema', errorMessage: 'messageList' });
    // 결과 확인에 필요한 칸만(번호·본문은 보내지 않음)
    const out = {};
    for (const [id, m] of Object.entries(ml)) {
      if (!m || typeof m !== 'object') continue;
      out[id] = { statusCode: m.statusCode, status: m.status, reason: m.reason, type: m.type, replacement: m.replacement, replacements: Array.isArray(m.replacements) ? m.replacements.length : 0 };
    }
    return reply(res, 200, { messageList: out });
  } catch (e) {
    return reply(res, 504, { errorCode: 'RelayUpstream', errorMessage: String((e && e.name) || 'error') });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://relay');
  if (req.method === 'GET' && url.pathname === '/health') return reply(res, 200, { ok: true, ops: opsReady() });   // ops: 장애 문자 수신자 준비 여부(번호는 알려 주지 않음)
  if (!authorized(req)) return reply(res, 401, { errorCode: 'Unauthorized', errorMessage: 'token' });
  if (req.method === 'POST' && url.pathname === '/v1/send') return send(req, res);
  if (req.method === 'GET' && url.pathname === '/v1/list') return list(req, res, url);
  return reply(res, 404, { errorCode: 'NotFound' });
});

if (require.main === module) {
  const missing = [!KEY && 'SOLAPI_API_KEY', !SECRET && 'SOLAPI_API_SECRET'].filter(Boolean);
  if (missing.length || !SENDER || !STAFF.length || TOKEN.length < 32) {
    console.error('설정 부족:', [...missing, !SENDER && 'SOLAPI_SENDER', !STAFF.length && 'STAFF_TO(휴대폰 번호, 쉼표로 여러 명)', TOKEN.length < 32 && 'RELAY_TOKEN(32자 이상)'].filter(Boolean).join(', '));
    process.exit(1);
  }
  server.listen(PORT, '127.0.0.1', () => console.log('sms-relay listening on 127.0.0.1:' + PORT));
}

module.exports = { server, parseStaff };
