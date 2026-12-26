// 北捷／環狀線／機捷即時看板中繼 (Cloudflare Workers)
// 金鑰放在 Worker 的 Secret：TDX_CLIENT_ID、TDX_CLIENT_SECRET，不要寫進這個檔案。
// 只提供 GET /board/TRTC、/board/NTMC（環狀線）、/board/TYMC（機捷），其他一律拒絕。
const TDX = 'https://tdx.transportdata.tw';
const ORIGINS = ['https://chiachial.github.io'];
const FRESH = 45e3;    // 這段時間內的查詢共用同一份看板
const IDLE = 1800e3;   // 來源停擺（資料超過 15 分鐘沒更新）時，隔多久才再查一次
const STALE = 120e3;   // TDX 暫時失敗時，最多沿用多舊的看板
const FIELDS = 'StationID,DestinationStationID,DestinationStaionID,TripHeadSign,EstimateTime,ServiceStatus,SrcUpdateTime';

// 環狀線：TDX 的看板自 2026-10 停擺，先查新北捷運「環狀線列車動態」網頁用的到站時間（不用金鑰、不耗 TDX 額度），失敗才退回 TDX。
// 那不是正式開放的 API，可能隨時改掉；共用快取，最多 20 秒查一次。
const Y_URL = 'https://trainstatus.ntmetro.com.tw/roadmap/circular_time.php', Y_FRESH = 20e3, Y_RETRY = 60e3;
// 轉成和 TDX 看板相同的欄位。t：現在；剛進站 1 分鐘內的保留，更早的是上一班，不要
function circularRows(list, t) {
  const src = new Date(t).toISOString(), day = 864e5, zero = Math.floor((t + 288e5) / day) * day - 288e5;
  return list.flatMap(x => {
    const m = /^(\d\d):(\d\d):(\d\d)$/.exec(x.Estimated_Arrivaltime), dest = { 1: 'Y20', 2: 'Y07' }[x.PDir];
    if (!m || !dest || !/^Y\d\d$/.test(x.SID)) return [];
    if (x.SID === { 1: 'Y07', 2: 'Y20' }[x.PDir]) return []; // 起點站報的是列車進終點站的時間，不是發車時間
    let at = zero + (m[1] * 3600 + m[2] * 60 + +m[3]) * 1000;
    at += Math.round((t - at) / day) * day; // 跨午夜：取離現在最近的那一天
    if (at < t - 60e3 || at > t + 3600e3) return [];
    return [{ StationID: x.SID, DestinationStationID: dest, EstimateTime: (at - t) / 60e3, ServiceStatus: 0, SrcUpdateTime: src }];
  });
}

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
  let circular = null, circularFail = -Infinity;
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

  // 環狀線到站時間；拿不到就回傳 null
  async function loadCircular() {
    if (circular && now() - circular.at < Y_FRESH) return circular.body;
    if (now() - circularFail >= Y_RETRY) {
      try {
        const r = await doFetch(Y_URL, { signal: AbortSignal.timeout(4000) });
        if (!r.ok) throw Error('status ' + r.status);
        const rows = circularRows(await r.json(), now());
        if (!rows.length) throw Error('no trains');
        circular = { body: JSON.stringify(rows), at: now() };
        return circular.body;
      } catch (e) { circularFail = now(); console.error('circular', e.message); }
    }
    return circular && now() - circular.at < STALE ? circular.body : null;
  }

  return async function handle(req, env, ctx) {
    const origin = req.headers.get('Origin'), ok = ORIGINS.includes(origin);
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' };
    if (ok) Object.assign(headers, { 'Access-Control-Allow-Origin': origin, 'Access-Control-Expose-Headers': 'X-Quota-Left' });
    const send = body => new Response(body, { headers: left === null ? headers : { ...headers, 'X-Quota-Left': String(left) } });
    const fail = (status, error) => new Response(JSON.stringify({ error }), { status, headers });
    if (!ok) return fail(403, 'forbidden');
    if (req.method !== 'GET') return fail(405, 'method');
    const m = new URL(req.url).pathname.match(/^\/board\/(TRTC|NTMC|TYMC)$/);
    if (!m) return fail(404, 'not found');
    if (m[1] === 'NTMC') { const body = await loadCircular(); if (body) return send(body); }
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
