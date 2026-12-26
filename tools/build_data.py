"""把 TDX 靜態資料轉成 data.js。用法: python build_data.py <存放 TDX JSON 的資料夾>
需要 S2STravelTime / LineTransfer / Frequency / StationOfRoute / FirstLastTimetable .json，
以及環狀線的 NTMC_S2STravelTime / NTMC_StationTimeTable .json、
機場捷運的 TYMC_StationOfRoute / TYMC_S2STravelTime / TYMC_StationTimeTable .json"""
import json, re, sys, pathlib
src = pathlib.Path(sys.argv[1])
L = lambda n: json.loads((src / f"{n}.json").read_text(encoding="utf-8"))
names, patterns, run, stop = {}, {}, {}, {}
for r in L("StationOfRoute"):
    if r["Direction"] == 0:
        patterns[r["RouteID"]] = [s["StationID"] for s in r["Stations"]]
    for s in r["Stations"]:
        names[s["StationID"]] = s["StationName"]["Zh_tw"]
for r in L("S2STravelTime"):
    for t in r["TravelTimes"]:
        a, b = t["FromStationID"], t["ToStationID"]
        run[f"{a}|{b}"] = run[f"{b}|{a}"] = t["RunTime"]
        if t["StopTime"]:
            stop[a] = t["StopTime"]
# TDX 尚無廣慈/奉天宮 (R01) 的站間時間，以鄰近站距估 120 秒
for k in ("R01|R02", "R02|R01"):
    run.setdefault(k, 120)
for p in patterns.values():
    for a, b in zip(p, p[1:]):
        assert f"{a}|{b}" in run, (a, b)
# 環狀線：站名固定，站間秒數與時刻表用 TDX 的新北捷運 (NTMC) 資料
Y = dict(zip([f"Y{i:02}" for i in range(7, 21)],
             "大坪林 十四張 秀朗橋 景平 景安 中和 橋和 中原 板新 板橋 新埔民生 頭前庄 幸福 新北產業園區".split()))
names.update(Y)
patterns["Y-1"] = list(Y)
for r in L("NTMC_S2STravelTime"):
    for t in r["TravelTimes"]:
        a, b = t["FromStationID"], t["ToStationID"]
        if a in Y and b in Y:
            run[f"{a}|{b}"] = run[f"{b}|{a}"] = t["RunTime"]
            if t["StopTime"]:
                stop[a] = t["StopTime"]
def mins(s):  # 過午夜算前一個營運日
    h, m = int(s[:2]), int(s[3:5])
    return (h + 24 if h < 4 else h) * 60 + m
table = {}
for t in L("NTMC_StationTimeTable"):
    if t["StationID"] in Y:
        day = "we" if t["ServiceDay"]["Sunday"] else "wd"
        table.setdefault(f'{t["StationID"]}|{t["DestinationStaionID"]}', {})[day] = [mins(x["ArrivalTime"]) for x in t["Timetables"]]
def ride(a, b):  # 進站到進站的分鐘數，往回算為負
    ids = list(Y); i, j = ids.index(a), ids.index(b)
    seg = lambda x, y: run[f"{x}|{y}"] + stop.get(x, 25)
    return sum(seg(x, y) for x, y in (zip(ids[i:], ids[i + 1:j + 1]) if i < j else zip(ids[i:j:-1], ids[i - 1::-1]))) / 60
# TDX 有幾站誤植了鄰站的時刻，改由可信的鄰站推算：(站, 終點, 日別): 參考站
COPIED = {("Y12", "Y20", "wd"): "Y11", ("Y12", "Y07", "wd"): "Y11", ("Y12", "Y20", "we"): "Y11",
          ("Y08", "Y20", "we"): "Y07", ("Y09", "Y20", "we"): "Y07", ("Y09", "Y07", "we"): "Y10", ("Y20", "Y07", "we"): "Y19"}
for (s, d, day), ref in COPIED.items():
    up = (s < ref) == (d == "Y20")  # s 在參考站的上游
    table[f"{s}|{d}"][day] = [round(m + (-ride(s, ref) if up else ride(ref, s))) for m in table[f"{ref}|{d}"][day]]
# 相鄰站的時刻要對得上行車時間
for d, ids in (("Y20", list(Y)), ("Y07", list(Y)[::-1])):
    for a, b in zip(ids, ids[1:]):
        for day in ("wd", "we"):
            A, B = table.get(f"{a}|{d}", {}).get(day), table.get(f"{b}|{d}", {}).get(day)
            if A and B:
                assert A == sorted(A), (a, d, day)
                ok = sum(any(abs(m + ride(a, b) - n) <= 1.6 for n in B) for m in A) / len(A)
                assert ok >= .9, ("時刻表對不上", day, a, b, round(ok, 2))
# 機場捷運：普通車 A、直達車 AE 當成兩條線，站號補零（A1→A01），站名去掉「站」
aid = lambda s, t=1: ("AE" if t == 2 else "A") + re.match(r"A(\d+)", s)[1].zfill(2)
for r in L("TYMC_StationOfRoute"):
    if r["Direction"] == 0 or r["RouteID"] == "A-3":  # A-3 只有深夜往機場第一航廈的單向車
        patterns[r["RouteID"]] = [aid(s["StationID"]) for s in r["Stations"]][::1 if r["Direction"] == 0 else -1]
    for s in r["Stations"]:
        n = s["StationName"]["Zh_tw"]
        names[aid(s["StationID"])] = n if n == "台北車站" else n.removesuffix("站")
express = [f"AE{i:02}" for i in (1, 3, 8, 12, 13, 18, 21)]
names.update({e: names["A" + e[2:]] for e in express})
patterns["AE-1"], patterns["AE-2"] = express[:5], express
for r in L("TYMC_S2STravelTime"):  # TDX 給任兩站的秒數（相鄰站不含停站）；停站＝累計差減去行駛，取兩方向平均
    T = {(aid(t["FromStationID"], r["TrainType"]), aid(t["ToStationID"], r["TrainType"])): t["RunTime"] for t in r["TravelTimes"]}
    ids, wait = (patterns["A-1"] if r["TrainType"] == 1 else express), {}
    for seq in (ids, ids[::-1]):
        for i, (a, b) in enumerate(zip(seq, seq[1:])):
            run[f"{a}|{b}"] = T[a, b]
            if i:
                wait.setdefault(a, []).append(T[seq[0], b] - T[seq[0], a] - T[a, b])
    stop.update({s: max(25, round(sum(w) / len(w))) for s, w in wait.items()})
air = {}
for t in L("TYMC_StationTimeTable"):
    day = "we" if t["ServiceDay"]["Sunday"] else "wd"
    for x in t["Timetables"]:
        s, d = (aid(t[k], x["TrainType"]) for k in ("StationID", "DestinationStaionID"))
        assert s in names and d in names, (s, d)
        air.setdefault(f"{s}|{d}", {"wd": set(), "we": set()})[day].add(mins(x["ArrivalTime"]))
table.update({k: {day: sorted(v) for day, v in t.items() if v} for k, t in air.items()})
# 平日放假的國定假日與補假（行政院人事行政總處 116 年辦公日曆表），行駛假日班表。每年要更新
holidays = """2026-12-25 2027-01-01 2027-02-04 2027-02-05 2027-02-08 2027-02-09 2027-02-10 2027-03-01 2027-04-05
2027-04-06 2027-04-30 2027-06-09 2027-09-15 2027-09-28 2027-10-11 2027-10-25 2027-12-24 2027-12-31""".split()
table = {k: {day: v[:1] + [y - x for x, y in zip(v, v[1:])] for day, v in t.items()} for k, t in table.items()}  # 存首班＋間隔
transfers = [[t["FromStationID"], t["ToStationID"], t["TransferTime"]] for t in L("LineTransfer")
             if t["FromStationID"] in names and t["ToStationID"] in names]
have = {(a, b) for a, b, _ in transfers}
transfers += [[b, a, m] for a, b, m in transfers if (b, a) not in have]  # 環狀線端的反向轉乘
# 機捷沒有公布轉乘步行時間，以下為估計值（分鐘）；直達車與普通車在同月台或對面月台換
for a, b, m in [("A01", "R10", 10), ("A01", "BL12", 10), ("A01", "G13", 8), ("A02", "O15", 5), ("A03", "Y20", 5)]:
    for x in (a, "AE" + a[1:]):
        if x in names:
            transfers += [[x, b, m], [b, x, m]]
for e in express[1:]:
    transfers += [["A" + e[2:], e, 1], [e, "A" + e[2:], 1]]
headway = {}
for f in L("Frequency"):
    day = "we" if f["ServiceDay"]["Sunday"] else "wd"
    headway.setdefault(f["RouteID"], {})[day] = [
        [h["StartTime"], h["EndTime"], (h["MinHeadwayMins"] + h["MaxHeadwayMins"]) / 2]
        for h in f["Headways"] if h["MaxHeadwayMins"]]
last = {}
for t in L("FirstLastTimetable"):
    k = f'{t["StationID"]}|{t["DestinationStaionID"]}'
    last[k] = max(last.get(k, ""), t["LastTrainTime"], key=lambda x: ("1" if x < "04:00" else "0") + x)
out = dict(names=names, patterns=patterns, run=run, stop=stop, transfers=transfers, headway=headway, last=last, table=table, holidays=holidays)
dst = pathlib.Path(__file__).resolve().parent.parent / "data.js"
dst.write_text("// 由 tools/build_data.py 產生，資料來源：交通部 TDX\nvar MRT_DATA = "
               + json.dumps(out, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")
print(len(names), "stations", dst.stat().st_size, "bytes")
