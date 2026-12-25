// node relay/test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
// worker.js 沒有 package.json 標示模組，改用 data URL 載入
const src = readFileSync(new URL('./worker.js', import.meta.url), 'utf8');
const { createRelay } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
console.error = () => {};
const env = { TDX_CLIENT_ID: 'fake-id', TDX_CLIENT_SECRET: ' fake-secret\n' };
const SITE = 'https://chiachial.github.io';
const board = ageSec => JSON.stringify([{ StationID: 'O05', SrcUpdateTime: new Date(1e12 - ageSec * 1000).toISOString() }]);
function setup() {
  const s = { t: 1e12, tokens: 0, calls: [], status: 200, body: board(0), reject401: 0, tokenStatus: 200 };
  const relay = createRelay({ now: () => s.t, fetch: async (url, o) => {
    if (url.includes('/token')) {
      s.tokens++; assert.equal(o.body.get('client_secret'), 'fake-secret');
      return new Response(JSON.stringify({ access_token: 'T' + s.tokens, expires_in: 86400 }), { status: s.tokenStatus });
    }
    s.calls.push(url.match(/LiveBoard\/(\w+)/)[1] + ' ' + o.headers.Authorization);
    if (s.reject401-- > 0) return new Response('', { status: 401 });
    return new Response(s.body, { status: s.status });
  } });
  s.env = env;
  s.get = (p = '/board/TRTC', o = {}) => relay(new Request('https://r.test' + p, { headers: { Origin: SITE }, ...o }), s.env);
  return s;
}
let s = setup();
const rs = [await s.get(), await s.get(), await s.get()];               // 接連查只打一次 TDX
assert(rs.every(r => r.status === 200 && r.headers.get('Access-Control-Allow-Origin') === SITE));
assert.equal(s.calls.length, 1); assert.equal(s.tokens, 1);
s.t += 44e3; await s.get(); assert.equal(s.calls.length, 1);             // 45 秒內共用
s.t += 2e3; await s.get(); assert.equal(s.calls.length, 2); assert.equal(s.tokens, 1);
await s.get('/board/NTMC'); assert.equal(s.calls.at(-1), 'NTMC Bearer T1');
s.t += 60e3; s.status = 500; assert.equal((await s.get()).status, 200);  // 短暫故障沿用舊看板
s.t += 100e3; const bad = await s.get(); assert.equal(bad.status, 502);  // 太舊就不用
assert(!/fake|Bearer|T1/.test(await bad.text()));                        // 錯誤不外洩金鑰
s = setup(); s.body = board(9e6);                                         // 來源停擺：半小時才再查一次
await s.get('/board/NTMC'); s.t += 1700e3; await s.get('/board/NTMC'); assert.equal(s.calls.length, 1);
s.t += 200e3; await s.get('/board/NTMC'); assert.equal(s.calls.length, 2);
s = setup(); s.reject401 = 1; assert.equal((await s.get()).status, 200); assert.equal(s.tokens, 2);
s = setup(); s.tokenStatus = 401; assert.equal((await s.get()).status, 502); assert.equal(s.calls.length, 0);
s.tokenStatus = 200; assert.equal((await s.get()).status, 200);          // 金鑰修好後會恢復
s = setup(); s.body = '{"message":"x"}'; assert.equal((await s.get()).status, 502);
s = setup();
for (const p of ['/', '/board/KRTC', '/board/TRTC/../../auth', '/board/TRTC%2F..']) assert.equal((await s.get(p)).status, 404);
assert.equal((await s.get('/board/TRTC', { method: 'POST', headers: { Origin: SITE } })).status, 405);
for (const h of [{}, { Origin: 'https://evil.test' }]) assert.equal((await s.get('/board/TRTC', { headers: h })).status, 403);
assert.equal(s.calls.length + s.tokens, 0);                              // 被拒絕的請求不會用到額度

// 額度記帳：用真的 SQLite 跑同一段 SQL（D1 也是 SQLite）
const db = new DatabaseSync(':memory:'); db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
const DB = { prepare: q => ({ bind: (...a) => ({ first: async () => db.prepare(q).get(...a) }) }) };
const left = async (...a) => (await s.get(...a)).headers.get('X-Quota-Left');
const row = m => db.prepare('SELECT calls, bytes, base FROM usage WHERE month = ?').get(m);
s = setup(); assert.equal(await left(), null);                           // 沒綁資料庫：照常、不顯示
s = setup(); s.env = { ...env, DB }; s.t = Date.parse('2026-12-31T23:58:00+08:00');
s.body = '[{"SrcUpdateTime":"2027-01-01T00:00:00+08:00"}]'.padEnd(150000);       // 150 KB
assert.equal(await left(), '99'); assert.equal(await left(), '99');      // 共用看板不重複記
assert.deepEqual({ ...row('2026-12') }, { calls: 1, bytes: 150000, base: 0 });
db.exec("UPDATE usage SET calls = 1499, bytes = 75000000, base = 0.6 WHERE month = '2026-12'");
s.t += 46e3; assert.equal(await left(), '29');                           // 1 + 0.501 + 0.6 點，共 3 點
s.t += 46e3; s.status = 429; await s.get(); assert.equal(row('2026-12').calls, 1500);
s.t += 1e3; s.status = 500; await s.get(); assert.equal(row('2026-12').calls, 1501);
s.t += 60e3; s.status = 200; assert.equal(await left(), '99');           // 台北時間跨月就歸零
assert.equal(row('2027-01').calls, 1); assert.equal(row('2026-12').calls, 1501);
db.exec("UPDATE usage SET base = 9 WHERE month = '2027-01'"); s.t += 46e3; assert.equal(await left(), '0');
const other = setup(); other.env = s.env; other.t = s.t; await other.get(); assert.equal(row('2027-01').calls, 3); // 不同機房加總在一起
s = setup(); s.env = { ...env, DB: { prepare() { throw Error('down') } } };  // 資料庫壞掉或卡住，班次照給
let r1 = await s.get(); assert.equal(r1.status, 200); assert.equal(r1.headers.get('X-Quota-Left'), null);
s = setup(); s.env = { ...env, DB: { prepare: () => ({ bind: () => ({ first: () => new Promise(() => {}) }) }) } };
const t0 = Date.now(); assert.equal((await s.get()).status, 200); assert(Date.now() - t0 < 2000);
console.log('relay ok');
