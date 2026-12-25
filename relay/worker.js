// 北捷／環狀線即時看板中繼 (Cloudflare Workers)
// 金鑰放在 Worker 的 Secret：TDX_CLIENT_ID、TDX_CLIENT_SECRET，不要寫進這個檔案。
// 只提供 GET /board/TRTC 與 GET /board/NTMC，其他一律拒絕。
const TDX = 'https://tdx.transportdata.tw';
const ORIGINS = ['https://chiachial.github.io'];
const FRESH = 45e3;    // 這段時間內的查詢共用同一份看板
const IDLE = 1800e3;   // 來源停擺（資料超過 15 分鐘沒更新）時，隔多久才再查一次
const STALE = 120e3;   // TDX 暫時失敗時，最多沿用多舊的看板
const FIELDS = 'StationID,DestinationStationID,DestinationStaionID,TripHeadSign,EstimateTime,ServiceStatus,SrcUpdateTime';

// 額度記帳（選用）：綁定名為 DB 的 D1 資料庫才會啟用，只存每月次數與流量。
// TDX 只回報每分鐘剩餘，所以每月剩餘照它的規則估算：每 1,500 次或 150 MB 各算 1 點，兩者相加
const POINTS = 3, CALLS = 1500, BYTES = 150e6;
const ADD = `INSERT INTO usage (month, calls, bytes) VALUES (?1, 1, ?2)
  ON CONFLICT (month) DO UPDATE SET calls = calls + 1, bytes = bytes + ?2 RETURNING calls, bytes, base`;
const monthOf = t => new Date(t + 288e5).toISOString().slice(0, 7); // 台北時間的月份

const clean = v => String(v || '').trim(); // 貼金鑰時常多出空白或換行

export function createRelay({ fetch: doFetch, now = Date.now }) {
  // 跨請求只共用「結果」；Workers 不允許等待別的請求發起的連線，所以不共用進行中的 Promise
  const boards = {};
  let token = null, left = null; // left：本月約剩百分之幾，不知道就是 null

  async function getToken(env) {
    if (token && token.exp > now()) return token.value;
    const r = await doFetch(TDX + '/auth/realms/TDXConnect/protocol/openid-connect/token', {
      method: 'POST', signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clean(env.TDX_CLIENT_ID), client_secret: clean(env.TDX_CLIENT_SECRET) }),
    });
    if (!r.ok) throw Error('token ' + r.status + ' ' + String((await r.json().catch(() => ({}))).error || '').slice(0, 40));
    const j = await r.json();
    token = { value: j.access_token, exp: now() + (j.expires_in - 60) * 1000 };
    return token.value;
  }

  // 記帳出錯或太慢都不能影響班次
  async function count(env, ctx, bytes) {
    if (!env.DB) return;
    const job = (async () => {
      const u = await env.DB.prepare(ADD).bind(monthOf(now()), bytes).first();
      left = Math.max(0, Math.floor(100 * (1 - (u.calls / CALLS + u.bytes / BYTES + u.base) / POINTS)));
    })().catch(e => { left = null; console.error('usage', e.message); });
    ctx?.waitUntil?.(job);
    let timer;
    await Promise.race([job, new Promise(r => { timer = setTimeout(r, 1000); })]);
    clearTimeout(timer);
  }

  async function load(op, env, ctx) {
    const url = `${TDX}/api/basic/v2/Rail/Metro/LiveBoard/${op}?` + new URLSearchParams({ $select: FIELDS, $format: 'JSON' });
    const get = async () => doFetch(url, { headers: { Authorization: 'Bearer ' + await getToken(env) }, signal: AbortSignal.timeout(8000) });
    let r = await get();
    if (r.status === 401) { token = null; r = await get(); } // 憑證提早失效，重拿一次
    const body = await r.text();
    if (r.status !== 429) await count(env, ctx, new TextEncoder().encode(body).length); // 被限流擋下的不算
    if (!r.ok) throw Error('board ' + r.status);
    const rows = JSON.parse(body);
    if (!Array.isArray(rows)) throw Error('board format');
    const live = rows.some(x => now() - Date.parse(x.SrcUpdateTime) < 900e3);
    return (boards[op] = { body, at: now(), keep: live ? FRESH : IDLE });
  }

  return async function handle(req, env, ctx) {
    const origin = req.headers.get('Origin'), ok = ORIGINS.includes(origin);
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' };
    if (ok) Object.assign(headers, { 'Access-Control-Allow-Origin': origin, 'Access-Control-Expose-Headers': 'X-Quota-Left' });
    const send = body => new Response(body, { headers: left === null ? headers : { ...headers, 'X-Quota-Left': String(left) } });
    const fail = (status, error) => new Response(JSON.stringify({ error }), { status, headers });
    if (!ok) return fail(403, 'forbidden');
    if (req.method !== 'GET') return fail(405, 'method');
    const m = new URL(req.url).pathname.match(/^\/board\/(TRTC|NTMC)$/);
    if (!m) return fail(404, 'not found');
    const op = m[1], old = boards[op];
    if (old && now() - old.at < old.keep) return send(old.body);
    try {
      return send((await load(op, env, ctx)).body);
    } catch (e) {
      console.error(op, e.message); // 只記狀態碼，不記金鑰
      if (old && now() - old.at < STALE) return send(old.body);
      return fail(502, 'upstream');
    }
  };
}

const handle = createRelay({ fetch: (...a) => fetch(...a) });
export default { fetch: (req, env, ctx) => handle(req, env, ctx) };
