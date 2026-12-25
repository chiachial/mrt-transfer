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
assert.equal(c1.legs[1].train.t, now + 540 + 9 * 60);     // 官方步行 6 分：搭大坪林開出的下一班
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
// 環狀線看板若缺終點代碼，改用「往○○」辨識；無資料時不亂猜
const hs = { ...row('Y11', undefined, 4), TripHeadSign: '往新北產業園區' };
assert.deepEqual(Object.keys(E.indexBoard([hs])), ['Y20']);
assert.deepEqual(E.plan([], '古亭', '橋和', { now, onboard: true, dest: 'O01', readyAt: now }), []);
// 末班車後不外推班次；沒有任何即時資料就不給建議
const late = Date.parse('2026-12-23T00:50:00+08:00') / 1000;
const lt = E.trainsAt({ G01: { G10: late + 60 } }, 'G10', 'G01', late);
assert.equal(lt.length, 1);
assert.deepEqual(go([]), []);
// 所有起訖站都有路線
const names = Object.keys(E.idsByName);
for (const a of names) for (const b of names) if (a !== b) assert(E.paths(a, b).length, a + b);
console.log('ok');
