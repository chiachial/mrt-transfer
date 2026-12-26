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
  const s = { t: 1e12, tokens: 0, calls: [], status: 200, body: board(0), reject401: 0, tokenStatus: 200, y: null, ys: 0 };
  const relay = createRelay({ now: () => s.t, fetch: async (url, o) => {
    if (url.includes('/token')) {
      s.tokens++; assert.equal(o.body.get('client_secret'), 'fake-secret');
      return new Response(JSON.stringify({ access_token: 'T' + s.tokens, expires_in: 86400 }), { status: s.tokenStatus });
    }
    if (url.includes('ntmetro')) { s.ys++; assert.equal(o.headers, undefined); return s.y ? Response.json(s.y) : new Response('', { status: 500 }); }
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
await s.get('/board/TYMC'); assert.equal(s.calls.at(-1), 'TYMC Bearer T1');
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

// 環狀線：先用新北捷運的到站時間，不查 TDX；壞掉才退回 TDX
s = setup(); s.t = Date.parse('2026-12-26T23:59:30+08:00');
s.y = [['Y11', 1, '00:02:30'], ['Y11', 2, '23:59:00'], ['Y12', 2, '23:50:00'], ['Y13', 3, '00:01:00'], ['X', 1, '00:01:00'], ['Y07', 1, '00:01:00'], ['Y20', 2, '00:01:00']].map(([SID, PDir, e]) => ({ SID, PDir, Estimated_Arrivaltime: e, seconds: 0 }));
const y = await (await s.get('/board/NTMC')).json();
assert.deepEqual(y.map(x => [x.StationID, x.DestinationStationID, x.EstimateTime]), [['Y11', 'Y20', 3], ['Y11', 'Y07', -0.5]]);
assert.equal(Date.parse(y[0].SrcUpdateTime), s.t); assert.equal(s.calls.length + s.tokens, 0);
s.t += 19e3; await s.get('/board/NTMC'); assert.equal(s.ys, 1);          // 20 秒內共用
s.t += 2e3; s.y = null; assert.equal((await (await s.get('/board/NTMC')).json()).length, 2); assert.equal(s.ys, 2);
s.t += 30e3; await s.get('/board/NTMC'); assert.equal(s.ys, 2);          // 失敗後一分鐘內不重試
s.t += 100e3; s.body = JSON.stringify([{ StationID: 'Y07', SrcUpdateTime: '2026-10-07T11:09:09+08:00' }]);
assert.equal((await (await s.get('/board/NTMC')).json())[0].StationID, 'Y07'); assert.equal(s.calls.length, 1);
s.t += 61e3; s.y = [{ SID: 'Y11', PDir: 1, Estimated_Arrivaltime: '00:05:00' }];  // 恢復後馬上用回來
assert.equal((await (await s.get('/board/NTMC')).json())[0].StationID, 'Y11');
s.t += 21e3; s.y = { error: 1 }; assert.equal((await s.get('/board/NTMC')).status, 200); // 格式變了也不會壞
await s.get(); assert.equal(s.ys, 5);                                    // 北捷看板不碰這個來源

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
