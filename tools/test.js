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
// 末班車後不外推班次；沒有任何即時資料就不給建議
const late = Date.parse('2026-12-23T00:50:00+08:00') / 1000;
const lt = E.trainsAt({ G01: { G10: late + 60 } }, 'G10', 'G01', late);
assert.equal(lt.length, 1);
assert.deepEqual(go([]), []);
// 所有起訖站都有路線
const names = Object.keys(E.idsByName);
for (const a of names) for (const b of names) if (a !== b) assert(E.paths(a, b).length, a + b);
console.log('ok');
