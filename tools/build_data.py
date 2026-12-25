"""把 TDX 靜態資料轉成 data.js。用法: python build_data.py <存放 TDX JSON 的資料夾>
需要 S2STravelTime / LineTransfer / Frequency / StationOfRoute / FirstLastTimetable .json"""
import json, sys, pathlib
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
# 環狀線：新北捷運公告「環狀線列車運行時間圖」的相鄰站分鐘數（含停站，以 25 秒計）
Y = [("Y07", "大坪林", 0), ("Y08", "十四張", 3), ("Y09", "秀朗橋", 2), ("Y10", "景平", 2), ("Y11", "景安", 2),
     ("Y12", "中和", 3), ("Y13", "橋和", 2), ("Y14", "中原", 2), ("Y15", "板新", 2), ("Y16", "板橋", 3),
     ("Y17", "新埔民生", 3), ("Y18", "頭前庄", 2), ("Y19", "幸福", 2), ("Y20", "新北產業園區", 2)]
names.update({i: n for i, n, _ in Y})
patterns["Y-1"] = [i for i, _, _ in Y]
for (a, _, _), (b, _, m) in zip(Y, Y[1:]):
    run[f"{a}|{b}"] = run[f"{b}|{a}"] = m * 60 - 25
transfers = [[t["FromStationID"], t["ToStationID"], t["TransferTime"]] for t in L("LineTransfer")
             if t["FromStationID"] in names and t["ToStationID"] in names]
have = {(a, b) for a, b, _ in transfers}
transfers += [[b, a, m] for a, b, m in transfers if (b, a) not in have]  # 環狀線端的反向轉乘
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
out = dict(names=names, patterns=patterns, run=run, stop=stop, transfers=transfers, headway=headway, last=last)
dst = pathlib.Path(__file__).resolve().parent.parent / "data.js"
dst.write_text("// 由 tools/build_data.py 產生，資料來源：交通部 TDX\nvar MRT_DATA = "
               + json.dumps(out, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")
print(len(names), "stations", dst.stat().st_size, "bytes")
