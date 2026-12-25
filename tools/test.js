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
const mv = (from, to, dest, rs) => E.plan(rs, from, to, { now, onboard: true, moving: true, dest });
const m = mv('台大醫院', '古亭', 'R01', [row('R09', 'R01', 1), row('G10', 'G01', 6), row('O06', 'O01', 8)]);
assert.equal(m[0].legs[0].ready, now + 60);
assert.deepEqual(new Set(m.map(via)), new Set(['中正紀念堂>古亭', '東門>古亭']));
// 下一站就是轉乘站，可以直接在那裡下車
assert.equal(mv('中正紀念堂', '古亭', 'R01', [row('R08', 'R01', 1), row('G10', 'G01', 5), row('O06', 'O01', 9)])[0].legs[0].b, 'R08');
// 區間車到終點大安，下車等同線下一班往象山
assert(E.destsFrom('大安', true).includes('R05') && !E.destsFrom('大安').includes('R05'));
assert.equal(via(mv('大安', '象山', 'R05', [row('R05', 'R05', 1), row('R05', 'R01', 5)])[0]), '大安>象山');
// 末班車後不外推班次；沒有任何即時資料就不給建議
const late = Date.parse('2026-12-23T00:50:00+08:00') / 1000;
const lt = E.trainsAt({ G01: { G10: late + 60 } }, 'G10', 'G01', late);
assert.equal(lt.length, 1);
assert.deepEqual(go([]), []);
// 所有起訖站都有路線
const names = Object.keys(E.idsByName);
for (const a of names) for (const b of names) if (a !== b) assert(E.paths(a, b).length, a + b);
console.log('ok');
