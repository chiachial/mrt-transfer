// node tools/test.js：用人造看板驗證「綠線要等很久時，改推東門」等核心行為
const fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '..');
const D = new Function(fs.readFileSync(path.join(root, 'data.js'), 'utf8') + ';return MRT_DATA')();
const E = require('../engine.js')(D);
const now = Date.parse('2026-12-22T14:00:00+08:00') / 1000;
const row = (s, d, m) => ({ StationID: s, DestinationStationID: d, EstimateTime: m, ServiceStatus: 0, SrcUpdateTime: '2026-12-22T14:00:00+08:00' });
const base = [row('R10', 'R01', 0), row('O06', 'O01', 8)];
const go = (rows, o = {}) => E.plan(rows, '台北車站', '古亭', { now, walkIn: 0, ...o });
const via = r => r.legs.map(l => E.names[l.b]).join('>');

assert.equal(via(go([...base, row('G10', 'G01', 6)])[0]), '中正紀念堂>古亭');   // 綠線剛好接上
assert.equal(via(go([...base, row('G10', 'G01', 18)])[0]), '東門>古亭');        // 綠線要等很久
// 下一班綠線會在你到之前開走：要用上游車站的車推算再下一班
const g = go([...base, row('G10', 'G01', 1), row('G16', 'G01', 1)]).find(r => via(r) === '中正紀念堂>古亭');
assert.equal(g.legs[1].train.kind, 'track');
assert.equal(g.legs[1].train.src, 'G16');
// 同一班車出現在相鄰站看板，不能算成兩班
const same = E.trainsAt(E.indexBoard([row('G10', 'G01', 4), row('G11', 'G01', 2)]), 'G10', 'G01', now).filter(t => t.kind !== 'headway');
assert.equal(same.length, 1);
// 在車上：方向與區間車終點
const rows = [...base, row('G10', 'G01', 6), row('G14', 'G01', 6)];
assert(go(rows, { onboard: true, dest: 'R01' }).every(r => r.legs[0].b !== 'R11'));
assert(go(rows, { onboard: true, dest: 'R28' }).every(r => r.legs[0].b !== 'R08'));
// 在車上且正停在轉乘站：要能在本站下車換線
const via2 = (from, to, dest, rs) => E.plan(rs, from, to, { now, onboard: true, dest }).map(r => E.names[r.legs[0].b] + r.legs.length);
assert.equal(via2('民權西路', '忠孝新生', 'R01', [row('O11', 'O01', 4), row('BL12', 'BL23', 9)])[0], '民權西路2');
assert(via2('中正紀念堂', '古亭', 'R01', [row('G10', 'G01', 4), row('O06', 'O01', 6)]).includes('中正紀念堂2'));
assert.equal(via2('大橋頭', '台北橋', 'O54', [row('O12', 'O21', 4)])[0], '大橋頭2'); // 支線同站換車
// 行駛中：下一站台大醫院 (R09)，站間 67 秒
const sec = rs => E.secToNext(E.indexBoard(rs), '台大醫院', 'R01', now);
assert.equal(sec([row('R09', 'R01', 1)]), 60);     // 看板有這班車
assert.equal(sec([row('R09', 'R01', 0)]), 0);      // 正在進站
assert.equal(sec([row('R09', 'R01', 8)]), 33.5);   // 看板對不上，取站間一半
assert.equal(sec([]), 33.5);
const mv = (from, to, dest, rs) => E.plan(rs, from, to, { now, onboard: true, dest, readyAt: E.startTrip(rs, from, dest, now, true).eta });
const m = mv('台大醫院', '古亭', 'R01', [row('R09', 'R01', 1), row('G10', 'G01', 6), row('O06', 'O01', 8)]);
assert.equal(m[0].legs[0].ready, now + 60);
assert.deepEqual(new Set(m.map(via)), new Set(['中正紀念堂>古亭', '東門>古亭']));
// 下一站就是轉乘站，可以直接在那裡下車
assert.equal(mv('中正紀念堂', '古亭', 'R01', [row('R08', 'R01', 1), row('G10', 'G01', 5), row('O06', 'O01', 9)])[0].legs[0].b, 'R08');
// 區間車到終點大安，下車等同線下一班往象山
assert(E.destsFrom('大安', true).includes('R05') && !E.destsFrom('大安').includes('R05'));
assert.equal(via(mv('大安', '象山', 'R05', [row('R05', 'R05', 1), row('R05', 'R01', 5)])[0]), '大安>象山');
// 上班路線：古亭→景安換環狀線→橋和
const cm = [row('Y11', 'Y20', 11), row('Y07', 'Y20', 9), row('Y11', 'Y07', 3)];
const trip = E.startTrip(cm, '古亭', 'O01', now, false);
const ride = E.leg('O05', 'O02').ride + 33;               // 古亭停站 33 秒後開
const c1 = E.plan(cm, '古亭', '橋和', { now, onboard: true, dest: 'O01', readyAt: trip.eta })[0];
assert.equal(via(c1), '景安>橋和');
assert.equal(c1.legs[0].arr, now + ride);
assert(c1.legs[1].chances.every(x => x.dest === 'Y20' && x.t >= c1.legs[0].arr)); // 只列對的方向、下車後才進站的車
assert.equal(c1.legs[1].chances[0].t, now + 660);         // 走太久會錯過的那班也要列出
assert.equal(c1.legs[1].train.t, now + 540 + 515);     // 官方步行 6 分：搭大坪林開出的下一班
// 走 2 分鐘就搭得上前一班
const c2 = E.plan(cm, '古亭', '橋和', { now, onboard: true, dest: 'O01', readyAt: now, transferSec: { 'O02|Y11': 120 } })[0];
assert.equal(c2.legs[1].train.t, now + 660);
// 自動換下一站，抵達景安時間不變；到景安後停住
for (const [dt, name] of [[20, '古亭'], [60, '頂溪'], [260, '永安市場'], [400, '景安'], [900, '景安']]) {
  const t = E.advanceTrip(trip, now + dt, '景安');
  assert.equal(E.names[t.at], name);
  const p = E.plan([row('Y11', 'Y20', 30)], name, '橋和', { now: now + dt, onboard: true, dest: 'O01', readyAt: t.eta })[0];
  assert.equal(p.legs[0].arr, now + ride);
}
// 看板校正：差 1 分鐘內採用，差太多不採用
assert.equal(E.syncTrip([row('O02', 'O01', 2)], { at: 'O02', dest: 'O01', eta: now + 80 }, now).eta, now + 120);
assert.equal(E.syncTrip([row('O02', 'O01', 6)], { at: 'O02', dest: 'O01', eta: now + 80 }, now).eta, now + 80);
// 環狀線看板若缺終點代碼，改用「往○○」辨識
const hs = { ...row('Y11', undefined, 4), TripHeadSign: '往新北產業園區' };
assert.deepEqual(Object.keys(E.indexBoard([hs])), ['Y20']);
// 環狀線沒有即時資料：改用時刻表，並標明 table
const at = s => Date.parse(s + '+08:00') / 1000, hhmm = t => new Date((t + 28800) * 1000).toISOString().slice(11, 16);
const tt = (s, st = 'Y11', d = 'Y20') => E.trainsAt({}, st, d, at(s)).filter(x => x.t >= at(s));
const tb = E.plan([], '古亭', '橋和', { now, onboard: true, dest: 'O01', readyAt: now })[0];
assert.equal(tb.legs[1].train.kind, 'table'); assert(tb.estimated);
assert.deepEqual(tt('2026-12-28T08:00:00').slice(0, 3).map(x => hhmm(x.t)), ['08:04', '08:09', '08:14']); // 平日
for (const d of ['2026-12-25', '2026-12-27', '2027-02-08'])                                              // 國定假日、週日、補假
  assert.deepEqual(tt(d + 'T08:00:00').slice(0, 3).map(x => hhmm(x.t)), ['08:08', '08:19', '08:28'], d);
assert.equal(hhmm(tt('2026-12-29T00:01:00').at(-1).t), '00:08');                                         // 過午夜仍算前一天
assert.deepEqual(tt('2026-12-29T00:20:00'), []);                                                         // 末班車後
assert.equal(hhmm(tt('2026-12-29T05:30:00')[0].t), '06:02');                                             // 首班
// 有即時資料時以即時為主，時刻表只接在後面，不重複同一班
const mix = E.trainsAt(E.indexBoard([row('Y11', 'Y20', 3)]), 'Y11', 'Y20', now);
assert.equal(mix[0].kind, 'board'); assert(mix.length > 3 && mix.slice(1).every(x => x.kind === 'table' && x.t > mix[0].t + 150));
// 表定時間不能拿來校正你搭的車
assert.equal(E.syncTrip([], { at: 'Y11', dest: 'Y20', eta: now + 80 }, now).eta, now + 80);
// 末班車後不外推班次；沒有任何即時資料就不給建議
const late = Date.parse('2026-12-23T00:50:00+08:00') / 1000;
const lt = E.trainsAt({ G01: { G10: late + 60 } }, 'G10', 'G01', late);
assert.equal(lt.length, 1);
assert.deepEqual(go([]), []);
// 上車後的下一站：含支線與區間車，且一定在「下一站」選單裡
assert.equal(E.nextStop('古亭', 'O01'), '頂溪'); assert.equal(E.nextStop('台北橋', 'O01'), '大橋頭');
assert.equal(E.nextStop('三重國小', 'O01'), '大橋頭'); assert.equal(E.nextStop('大橋頭', 'O54'), '三重國小');
assert.equal(E.nextStop('南勢角', 'O01'), null);
for (const n of Object.keys(E.idsByName)) for (const d of E.destsFrom(n, false))
  assert(E.stopsTo(d, true).some(s => E.names[s] === E.nextStop(n, d)), n + d);
// 選了車之後的車站選單：依行車順序、含兩條支線、只列這班車會停的站
const sn = (d, m) => E.stopsTo(d, m).map(s => E.names[s]);
assert.deepEqual(sn('O01', true).slice(-5), ['古亭', '頂溪', '永安市場', '景安', '南勢角']);
assert.equal(sn('O01', false).at(-1), '景安');
assert(sn('O01', false).includes('迴龍') && sn('O01', false).includes('蘆洲'));
assert(!sn('O21', false).includes('蘆洲'));
for (const d of E.dests) for (const m of [true, false]) {   // 選單列出的站，都要能選這班車，反之亦然
  const l = sn(d, m); assert.equal(new Set(l).size, l.length);
  for (const n of Object.keys(E.idsByName)) assert.equal(l.includes(n), E.destsFrom(n, m).includes(d), d + n + m);
}
// 進站倒數：各方向都列、依時間排、最多兩班、已開走的不列
const ar = E.arrivals([row('G09', 'G01', 4), row('G09', 'G19', 2), row('O05', 'O01', 1)], '古亭', now);
assert.deepEqual(ar.map(x => x.at + x.dest), ['O05O01', 'G09G19', 'G09G01']);
assert(ar.every(x => x.trains.length <= 2 && x.trains[0].kind === 'board'));
assert.deepEqual(E.arrivals([], '古亭', now), []);
assert(E.arrivals([row('O05', 'O01', 1)], '古亭', now + 120).every(x => x.trains.every(t => t.t > now + 90)));
assert.equal(E.arrivals([row('O01', 'O01', 1)], '南勢角', now).length, 0);
// 建議車廂：和網路攻略對得上（板南往頂埔第 4、5 節交界、紅線往廣慈第 3 節前段或第 5、6 節之間）
const cars = new Function(fs.readFileSync(path.join(root, 'cars.js'), 'utf8') + ';return MRT_CARS')();
const C = require('../engine.js')({ ...D, cars });
const n = (a, b, to) => C.cars(a, b, to).groups.map(g => g.cars.map(c => c.n + (c.front ? '前' : '後')).join());
assert(n('BL13', 'BL12', { a: 'R10', b: 'R11' })[0].endsWith('4後')); assert(n('R11', 'R10')[0].startsWith('3前'));
assert.deepEqual(C.cars('G09', 'G10', { a: 'R08', b: 'R10' }), { near: true });
assert.deepEqual(C.cars('R10', 'R08', { a: 'G10', b: 'G09' }), { near: true });
assert.deepEqual(n('O05', 'O02', { a: 'Y11', b: 'Y13' }), ['2前']);
assert.deepEqual(n('Y11', 'Y13'), ['2前']); assert.equal(C.cars('G09', 'G08'), null);
for (const [id, dirs] of Object.entries(cars)) for (const [rear, front, goal] of Object.values(dirs)) {
  assert(D.names[id], id);
  const all = Object.entries(goal).flatMap(([k, v]) => k === 'near' ? [] : k === 'x' ? v.flatMap(e => e[1]) : v);
  assert(all.length && all.every(x => (x - rear) * (x - front) <= 0), id + ' 位置超出月台');
}
// 機捷：直達車與普通車分開算，班次對得上官方時刻表
{
  const T = '2026-12-28T10:00:00', t0 = at(T), E2 = E;
  const live = (s, d, m) => ({ StationID: s, DestinationStationID: d, EstimateTime: m, ServiceStatus: 0, SrcUpdateTime: T + '+08:00' });
  const p = E.plan([], '台北車站', '機場第二航廈', { now: t0 });
  assert.equal(p[0].legs[0].line, 'AE'); assert.equal(p[0].legs.length, 1);                      // 直達最快
  assert(Math.abs(p[0].arrive - p[0].legs[0].dep - 2340) <= 60);                                 // 官方 39 分
  const loc = p.find(r => r.legs.length === 1 && r.legs[0].line === 'A');
  assert(!loc || Math.abs(loc.arrive - loc.legs[0].dep - 3060) <= 240);                          // 普通車 51 分
  assert(E.plan([], '台北車站', '泰山', { now: t0 }).every(r => r.legs.at(-1).line === 'A'));    // 直達不停泰山
  assert(E.paths('三重', '機場第二航廈').some(x => x.legs.map(l => E.lineOf(l.a)).join() === 'A,AE'));
  assert(E.paths('古亭', '老街溪').some(x => x.legs.length === 4));                              // 直達換普通不佔轉乘次數
  // 看板分辨直達／普通；起點站和加班車的處理
  const h = (s, d) => E.trainsAt({}, s, d, t0).filter(x => x.t >= t0).map(x => (x.t - t0) / 60);
  const b = E.indexBoard([live('A3', 'A1', h('AE03', 'AE01')[0] + 1), live('A3', 'A1', h('A03', 'A01')[0] + 1), live('A3', 'A1', h('A03', 'A01')[1] + 1), live('A1', 'A13', 3), live('A5', 'A1', 7)]);
  assert.equal(b.AE01.AE03.length, 1); assert.equal(b.A01.A03.length, 2); assert.equal(b.A01.A05.length, 1); assert(!b.A13 && !b.AE13);
  const u = E.trainsAt(b, 'A03', 'A01', t0); assert.deepEqual(u.slice(0, 3).map(x => x.kind), ['board', 'board', 'table']);
  assert(u.every((x, i) => !i || x.t > u[i - 1].t));
  assert.equal(E.nextStop('台北車站', 'AE13'), '新北產業園區'); assert.equal(E.nextStop('台北車站', 'A22'), '三重');
}
// 所有起訖站都有路線
const names = Object.keys(E.idsByName);
for (const a of names) for (const b of names) if (a !== b) assert(E.paths(a, b).length, a + b);
// 捷運圖：每個站名剛好放一次、轉折點對得到相鄰站、站與站不重疊
const M = new Function(fs.readFileSync(path.join(root, 'map.js'), 'utf8') + ';return MRT_MAP')();
assert.deepEqual(Object.keys(M.pos).map(i => D.names[i]).sort(), [...new Set(Object.values(D.names))].sort());
const near = new Set(Object.values(D.patterns).flatMap(p => p.slice(1).map((b, i) => [p[i], b].sort().join('|'))));
for (const k of Object.keys(M.bends)) assert(near.has(k), k);
const pts = Object.entries(M.pos);
for (const [a, p] of pts) for (const [b, q] of pts) if (a < b) assert(Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.9, a + b);
console.log('ok');
