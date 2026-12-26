// 轉乘比較引擎：純函式，瀏覽器與 node 測試共用。時間單位一律為秒 (epoch)。
(function (root) {
  const SAME_TRAIN = 90;     // 推算時間差在此秒數內視為同一班車
  const HORIZON = 90 * 60;

  function createEngine(D) {
    const lineOf = id => id.match(/^[A-Z]+/)[0];
    const dwell = s => D.stop[s] || 25;
    const pats = [];
    for (const [route, ids] of Object.entries(D.patterns)) {
      pats.push({ route, ids }, { route, ids: ids.slice().reverse() });
    }
    const idsByName = {};
    for (const [id, n] of Object.entries(D.names)) (idsByName[n] = idsByName[n] || []).push(id);

    // 沿著 ids 從 i 到 j：i 進站 → j 進站（withFirstDwell）或 i 離站 → j 進站
    function rideSec(ids, i, j, withFirstDwell) {
      let t = 0;
      for (let k = i; k < j; k++) {
        t += D.run[ids[k] + '|' + ids[k + 1]];
        if (k > i || withFirstDwell) t += dwell(ids[k]);
      }
      return t;
    }
    const legCache = {};
    // a→b 可搭哪些終點的車、行車時間、經過站
    function leg(a, b) {
      const key = a + '|' + b;
      if (key in legCache) return legCache[key];
      let r = null;
      for (const p of pats) {
        const i = p.ids.indexOf(a), j = p.ids.indexOf(b);
        if (i < 0 || j <= i) continue;
        if (!r) r = { ride: rideSec(p.ids, i, j, false), via: p.ids.slice(i, j + 1), dests: new Set() };
        r.dests.add(p.ids[p.ids.length - 1]);
      }
      return (legCache[key] = r);
    }

    /* ---------- 即時看板 → 某站未來各班車 ---------- */
    // 終點以代碼為主；代碼缺漏或不認得時，用終點站名或「往○○」對照同一線的車站
    function destId(x) {
      const id = x.DestinationStationID || x.DestinationStaionID;
      if (D.names[id]) return id;
      const n = ((x.DestinationStationName || {}).Zh_tw || x.TripHeadSign || '').replace(/^往|站$/g, '');
      return (idsByName[n] || []).find(i => D.names[x.StationID] && lineOf(i) === lineOf(x.StationID));
    }
    // 機捷看板一次列出未來一小時的每班車，但不分直達／普通：對時刻表上最近的一班來判斷。
    // 時刻表上沒有的加班車當普通車。起點站報的是列車進終點站的時間，不是發車時間，不用
    const isAir = id => /^AE?$/.test(lineOf(id));
    function airRow(x, m) {
      const id = s => 'A' + s.match(/\d+/)[0].padStart(2, '0'), dest = x.DestinationStationID || x.DestinationStaionID;
      if (x.EstimateTime == null || x.ServiceStatus || !/^A\d+/.test(dest)) return;
      const s = id(x.StationID), d = id(dest), t = Date.parse(x.SrcUpdateTime) / 1000 + x.EstimateTime * 60;
      if (!patOf(s, d) && !patOf('AE' + s.slice(1), 'AE' + d.slice(1)) || /^A(01|22)$/.test(s)) return;
      const gap = (a, b) => Math.min(...(scheduled(a, b, t) || []).map(y => Math.abs(y.t - t)));
      const local = gap(s, d), express = gap('AE' + s.slice(1), 'AE' + d.slice(1)), fast = express <= 150 && express < local;
      const [a, b] = fast ? ['AE' + s.slice(1), 'AE' + d.slice(1)] : [s, d];
      if (D.names[b]) ((m[b] = m[b] || {})[a] = m[b][a] || []).push(t);
    }
    function indexBoard(rows) {
      const m = {};
      for (const x of rows) {
        if (/^A\d/.test(x.StationID)) { airRow(x, m); continue; }
        const dest = destId(x);
        if (x.EstimateTime == null || !dest || x.ServiceStatus) continue;
        const at = Date.parse(x.SrcUpdateTime) / 1000 + x.EstimateTime * 60;
        (m[dest] = m[dest] || {})[x.StationID] = at;
      }
      return m;
    }
    function tp(epoch) { // 台北時間
      const d = new Date((epoch + 8 * 3600) * 1000);
      return { min: d.getUTCHours() * 60 + d.getUTCMinutes(), dow: d.getUTCDay(), date: d.toISOString().slice(0, 10) };
    }
    const dayOf = ({ dow, date }) => (dow === 0 || dow === 6 || D.holidays.includes(date) ? 'we' : 'wd');
    const hm = s => { const [h, m] = s.split(':'); return +h * 60 + +m; };
    function headwaySec(station, dest, now) {
      const at = tp(now), min = at.min, day = dayOf(at);
      let rate = 0;
      for (const p of pats) {
        if (p.ids[p.ids.length - 1] !== dest || !p.ids.includes(station)) continue;
        const list = (D.headway[p.route] || {})[day] || [];
        const m = min < 240 ? 1439 : min; // 過午夜沿用 23 點後的班距
        const h = list.find(([a, b]) => m >= hm(a) && m < (hm(b) || 1440));
        if (h) rate += 1 / h[2];
      }
      return rate ? 60 / rate : 0;
    }
    function afterLastTrain(station, dest, t) {
      const l = D.last[station + '|' + dest];
      if (!l) return false;
      const svc = m => (m < 240 ? m + 1440 : m);
      return svc(tp(t).min) > svc(hm(l)) + 2;
    }

    // 有逐班時刻表的站：now 前 15 分到 HORIZON 內的表定班次。過午夜到 4 點屬於前一個營運日
    const tables = {};
    for (const [k, t] of Object.entries(D.table)) {
      tables[k] = {};
      for (const day in t) { let m = 0; tables[k][day] = t[day].map(x => (m += x)); }
    }
    function scheduled(station, dest, now) {
      const t = tables[station + '|' + dest];
      if (!t) return null;
      const svc = tp(now - 4 * 3600), zero = Date.parse(svc.date + 'T00:00:00+08:00') / 1000;
      return t[dayOf(svc)].map(m => ({ t: zero + m * 60, dest, src: null, kind: 'table' }))
        .filter(x => x.t > now - 900 && x.t < now + HORIZON);
    }
    const isLive = x => x.kind === 'board' || x.kind === 'track';

    // 回傳 [{t:進站時間, dest, kind:'board'|'track'|'headway'|'table', src}]
    // board=該站看板；track=由上游車站的列車推算；headway=依班距外推；table=時刻表
    function trainsAt(board, station, dest, now) {
      const live = board[dest], sched = scheduled(station, dest, now);
      if (!live) return sched || [];
      if (isAir(station)) {
        const out = (live[station] || []).slice().sort((a, b) => a - b).map(t => ({ t, dest, src: station, kind: 'board' }));
        return out.concat((sched || []).filter(x => !out.length || x.t > out[out.length - 1].t + 150));
      }
      const cand = {};
      for (const p of pats) {
        const n = p.ids.length, i = p.ids.indexOf(station);
        if (p.ids[n - 1] !== dest || i < 0) continue;
        for (let k = i; k >= 0; k--) {
          const s = p.ids[k];
          if (live[s] == null || cand[s]) continue;
          cand[s] = { src: s, dist: i - k, t: live[s] + rideSec(p.ids, k, i, true), down: new Set(p.ids.slice(k, i + 1)) };
        }
      }
      const out = [];
      for (const c of Object.values(cand).sort((a, b) => a.dist - b.dist)) {
        const ahead = out.filter(o => c.down.has(o.src));
        if (ahead.length && c.t < Math.max(...ahead.map(o => o.t)) + SAME_TRAIN) continue;
        out.push({ t: c.t, dest, src: c.src, kind: c.dist ? 'track' : 'board' });
      }
      out.sort((a, b) => a.t - b.t);
      // 有時刻表就用時刻表接在最後一班即時列車後面，不必用班距外推
      if (sched) return out.concat(sched.filter(x => !out.length || x.t > out[out.length - 1].t + 150));
      // 沒有公告班距的路線，用目前看到的最後兩班間隔
      const hw = headwaySec(station, dest, now) || (out.length > 1 ? out[out.length - 1].t - out[out.length - 2].t : 0);
      if (out.length && hw) {
        let t = out[out.length - 1].t;
        while ((t += hw) < now + HORIZON) {
          if (t < now) continue;
          if (afterLastTrain(station, dest, t)) break;
          out.push({ t, dest, src: null, kind: 'headway' });
        }
      }
      return out;
    }

    /* ---------- 列舉路線 ---------- */
    // onDest：人已在車上時，該班車的終點站 ID
    function paths(fromName, toName, onDest) {
      const goal = idsByName[toName] || [];
      let found = [], best = Infinity;
      function dfs(at, legs, t, seen, left, swapped) {
        for (const g of goal) {
          const l = lineOf(g) === lineOf(at) && leg(at, g);
          if (!l || (onDest && !legs.length && !l.dests.has(onDest))) continue;
          if (l.via.slice(1).some(s => seen.has(D.names[s]))) continue;
          const tt = t + l.ride;
          best = Math.min(best, tt);
          found.push({ legs: legs.concat({ a: at, b: g }), t: tt });
        }
        for (const [x, y, mins] of D.transfers) {
          if (lineOf(x) !== lineOf(at) || D.names[x] === toName || x === at) continue;
          const swap = isAir(x) && isAir(y); // 機捷直達換普通不算一次轉乘，但只換一次
          if (swap ? swapped : !left) continue;
          const l = leg(at, x);
          if (!l || (onDest && !legs.length && !l.dests.has(onDest))) continue;
          if (l.via.slice(1).some(s => seen.has(D.names[s]) || D.names[s] === toName)) continue;
          const tt = t + l.ride + mins * 60;
          if (tt > best + 900) continue;
          const s2 = new Set(seen);
          l.via.forEach(s => s2.add(D.names[s]));
          dfs(y, legs.concat({ a: at, b: x, walk: mins * 60 }), tt, s2, swap ? left : left - 1, swapped || swap);
        }
      }
      const starts = (idsByName[fromName] || []).filter(s => !onDest || lineOf(s) === lineOf(onDest));
      for (let max = 0; max <= 4; max++) {
        if (max > 2 && found.length) break;
        found = [];
        for (const s of starts) {
          dfs(s, [], 0, new Set([fromName]), max);
          // 人在車上、車停在轉乘站：也可以就在這站下車換線 (a===b 的一段代表下車)
          if (onDest && max) for (const [x, y, mins] of D.transfers) {
            if (x === s) dfs(y, [{ a: s, b: s, walk: mins * 60 }], mins * 60, new Set([fromName]), max - 1);
          }
          // 這班車只開到這站：下車等同線的下一班
          if (onDest === s && max) dfs(s, [{ a: s, b: s, walk: 0 }], 0, new Set([fromName]), max - 1);
        }
      }
      return found.filter(p => p.t <= best + 900
        // 支線轉乘 (同站同線) 若有直達車就不必換
        && !p.legs.some((l, i) => i && p.legs[i - 1].a !== p.legs[i - 1].b && lineOf(l.a) === lineOf(p.legs[i - 1].a) && leg(p.legs[i - 1].a, l.b)));
    }

    /* ---------- 套入即時列車 ---------- */
    // opt: {now, walkIn:秒, onboard:bool, readyAt:你的車到 fromName 的時間, dest:車的終點站ID, transferSec:{'R08|G10':秒}}
    function plan(rows, fromName, toName, opt) {
      if (fromName === toName) return [];
      const board = indexBoard(rows), memo = {};
      const trains = (s, d) => memo[s + '|' + d] || (memo[s + '|' + d] = trainsAt(board, s, d, opt.now));
      const next = (a, b, ready) => {
        const l = leg(a, b), all = [];
        for (const d of l.dests) if (d !== a) all.push(...trains(a, d));
        return all.filter(x => x.t + dwell(a) >= Math.max(ready, opt.now)).sort((x, y) => x.t - y.t);
      };
      function simulate(p, from, ready, firstOnboard) {
        const legs = [];
        let prevArr = null;
        for (let i = from; i < p.legs.length; i++) {
          const { a, b, walk } = p.legs[i], l = a === b ? { ride: 0, via: [a] } : leg(a, b);
          let dep, train = null, upcoming = [], chances = [];
          if (i === 0 && firstOnboard) dep = a === b ? ready : ready + dwell(a);
          else {
            upcoming = next(a, b, ready);
            if (!upcoming.length) return null;
            train = upcoming[0];
            // 下車後、你走到之前就進站的車也列出來，才知道走快一點搭不搭得上
            if (prevArr != null) {
              const c = next(a, b, prevArr).filter(x => x.t >= Math.max(prevArr, opt.now));
              chances = c.slice(0, Math.max(c.indexOf(train), 0) + 2);
            }
            dep = Math.max(train.t + dwell(a), ready);
          }
          const arr = dep + l.ride;
          const w = i < p.legs.length - 1 ? ((opt.transferSec || {})[b + '|' + p.legs[i + 1].a] ?? walk) : 0;
          legs.push({ a, b, line: lineOf(a), ready, dep, arr, train, walk: w, stops: l.via.length - 1,
            slack: train ? dep - ready : null, upcoming: upcoming.slice(0, 3), chances, prevArr });
          prevArr = arr;
          ready = arr + w;
        }
        return { legs, arrive: legs[legs.length - 1].arr };
      }
      const res = [];
      const start = opt.onboard ? opt.readyAt ?? opt.now : opt.now + (opt.walkIn || 0);
      for (const p of paths(fromName, toName, opt.onboard ? opt.dest : null)) {
        const r = simulate(p, 0, start, opt.onboard);
        if (!r) continue;
        // 趕不趕得上：即時資料約有 ±1 分誤差，把「差一點錯過」的代價算進排序
        r.score = r.arrive; r.risk = null;
        r.legs.forEach((g, i) => {
          if (!g.train || g.slack >= 60 || (i === 0 && !opt.walkIn)) return;
          const miss = simulate(p, i, g.dep + 1, false);
          if (!miss) return;
          const loss = miss.arrive - r.arrive;
          r.score += loss * (60 - g.slack) / 120;
          if (loss > 60 && (!r.risk || miss.arrive > r.risk.arrive)) r.risk = { at: g.a, arrive: miss.arrive };
        });
        r.estimated = r.legs.some(g => g.train && !isLive(g.train));
        r.key = p.legs.map(l => l.a + '-' + l.b).join('>');
        res.push(r);
      }
      res.sort((a, b) => a.score - b.score || a.legs.length - b.legs.length);
      // 直達換普通沒有比較快到，就不列
      const swaps = r => r.legs.some((g, i) => i && isAir(g.a) && isAir(r.legs[i - 1].a));
      return res.filter(r => !swaps(r) || !res.some(o => o.legs.length < r.legs.length && o.arrive <= r.arrive));
    }
    // 行駛中：這班車還有幾秒到下一站。你搭的就是下一班進站的車；
    // 看板時間超出站間行車時間代表對不上，改用站間時間的一半。
    function secToNext(board, name, dest, now) {
      let run = 0, at = null;
      for (const p of pats) {
        const i = p.ids.findIndex(s => D.names[s] === name);
        if (i > 0 && p.ids[p.ids.length - 1] === dest) { run = D.run[p.ids[i - 1] + '|' + p.ids[i]]; at = p.ids[i]; break; }
      }
      if (!at) return 0;
      const t = trainsAt(board, at, dest, now).find(x => isLive(x) && x.t > now - 45);
      const s = t ? t.t - now : Infinity;
      return s <= run + 45 ? Math.min(Math.max(s, 0), run) : run / 2;
    }
    /* ---------- 追蹤你搭的這班車 ---------- */
    const patOf = (at, dest) => pats.find(p => p.ids[p.ids.length - 1] === dest && p.ids.includes(at));
    // 在 name 搭上往 dest 的車之後，下一個停的站
    function nextStop(name, dest) {
      for (const s of idsByName[name] || []) {
        const p = patOf(s, dest);
        if (p && s !== dest) return D.names[p.ids[p.ids.indexOf(s) + 1]];
      }
      return null;
    }
    // trip: {at:下一站ID, dest, eta:到站時間}
    function startTrip(rows, name, dest, now, moving) {
      const at = (idsByName[name] || []).find(s => patOf(s, dest));
      return at ? { at, dest, eta: moving ? now + secToNext(indexBoard(rows), name, dest, now) : now } : null;
    }
    // 時間過了就自動換下一站；holdName 是要下車的站，到了就停住
    function advanceTrip(trip, now, holdName) {
      let { at, dest, eta } = trip;
      const ids = patOf(at, dest).ids;
      let i = ids.indexOf(at);
      while (i < ids.length - 1 && D.names[ids[i]] !== holdName && now > eta + dwell(ids[i])) {
        eta += dwell(ids[i]) + D.run[ids[i] + '|' + ids[i + 1]];
        i++;
      }
      return { at: ids[i], dest, eta };
    }
    // 有新看板時校正到站時間；差超過 90 秒視為別班車，不動
    function syncTrip(rows, trip, now) {
      if (trip.eta <= now) return trip;
      const t = trainsAt(indexBoard(rows), trip.at, trip.dest, now).filter(isLive)
        .sort((a, b) => Math.abs(a.t - trip.eta) - Math.abs(b.t - trip.eta))[0];
      return t && Math.abs(t.t - trip.eta) <= SAME_TRAIN ? { ...trip, eta: Math.max(t.t, now) } : trip;
    }
    // 停在某站的車有哪些終點；arriving=true 時改為即將進站的車（含以該站為終點的車）
    function destsFrom(name, arriving) {
      const r = new Set();
      for (const p of pats) for (const s of idsByName[name] || []) {
        const i = p.ids.indexOf(s);
        if (arriving ? i > 0 : i >= 0 && i < p.ids.length - 1) r.add(p.ids[p.ids.length - 1]);
      }
      return [...r];
    }
    // 往 dest 的車依序會停的站；支線同終點時，支線的站插在匯入主線之前。arriving 同 destsFrom
    function stopsTo(dest, arriving) {
      let out = [];
      for (const p of pats) {
        if (p.ids[p.ids.length - 1] !== dest) continue;
        const ids = arriving ? p.ids.slice(1) : p.ids.slice(0, -1);
        const own = ids.filter(s => !out.includes(s)), join = ids.find(s => out.includes(s));
        out.splice(join ? out.indexOf(join) : out.length, 0, ...own);
      }
      return out;
    }
    // 某站各方向接下來的兩班車；剛到 30 秒內的仍算進站中。目前沒有車的方向不列
    function arrivals(rows, name, now) {
      const board = indexBoard(rows), r = [];
      for (const at of idsByName[name] || []) for (const dest of dests) {
        if (dest === at || !patOf(at, dest)) continue;
        const trains = trainsAt(board, at, dest, now).filter(x => x.t > now - 30).slice(0, 2);
        if (trains.length) r.push({ at, dest, trains });
      }
      return r.sort((a, b) => a.trains[0].t - b.trains[0].t);
    }
    // 坐 a→b 時離目標最近的車廂。to：接著要轉的 {a,b}，沒有就是出站。沒有資料回傳 null
    // 回傳 {near:true}（對面月台就是）或 {groups:[{exit, cars:[{n:從車頭數第幾節, front:前段}]}]}
    const isUp = (a, b) => Object.values(D.patterns).some(p => p.includes(a) && p.indexOf(b) > p.indexOf(a));
    function cars(a, b, to) {
      const at = ((D.cars || {})[b] || {})[isUp(a, b) ? 'up' : 'down'];
      if (!at || a === b) return null;
      const [rear, front, goal] = at, count = /^(BR|Y)$/.test(lineOf(b)) ? 4 : 6;
      const pick = spots => {
        const seen = new Set();
        return spots.map(x => {
          const p = Math.min(Math.max((front - x) / (front - rear), 0), 0.999) * count;
          return { n: Math.floor(p) + 1, front: p % 1 < 0.5 };
        }).filter(c => !seen.has(c.n) && seen.add(c.n)).slice(0, 2);
      };
      if (!to) return goal.x ? { groups: goal.x.map(([exit, s]) => ({ exit, cars: pick(s) })) } : null;
      const line = lineOf(to.a), key = line + (isUp(to.a, to.b) ? '+' : '-');
      if (goal.near === key) return { near: true };
      const s = goal[key] || goal[line];
      return s ? { groups: [{ exit: '', cars: pick(s) }] } : null;
    }
    const dests = [...new Set(pats.map(p => p.ids[p.ids.length - 1]))];
    return { arrivals, cars, stopsTo, dests, nextStop, startTrip, advanceTrip, syncTrip, secToNext, destsFrom, plan, paths, trainsAt, indexBoard, leg, lineOf, idsByName, names: D.names };
  }
  root.createMrtEngine = createEngine;
  if (typeof module !== 'undefined') module.exports = createEngine;
})(typeof self !== 'undefined' ? self : globalThis);
