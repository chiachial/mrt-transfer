# 即時看板中繼

讓家人不用填金鑰就能用。TDX 金鑰只放在 Cloudflare 的 Secret，不寫進程式或網頁。

1. Cloudflare 主控台建立一個 Worker，把 `worker.js` 全部貼上並部署。
2. 在該 Worker 的設定新增兩個變數，類型選 **Secret**：`TDX_CLIENT_ID`、`TDX_CLIENT_SECRET`。
3. 把 Worker 網址（結尾不加 `/`）填進 `index.html` 的 `RELAY`。

**額度顯示（選用）**：TDX 不提供每月剩餘量，由中繼自己估算。建立一個 D1 資料庫、執行 `schema.sql`，再以 `DB` 為名綁定到 Worker，回應就會帶 `X-Quota-Left`（本月約剩百分之幾）。沒綁定就不記帳，其他功能不變。

**環狀線**：TDX 的環狀線看板停擺，`/board/NTMC` 先用新北捷運[列車動態網頁](https://trainstatus.ntmetro.com.tw/roadmap/circular.php)的到站時間（非正式 API，最多 20 秒查一次），失敗才退回 TDX；兩者都沒有即時資料時，網頁會改用時刻表。

只接受 `ORIGINS` 列出的網站，只提供 `/board/TRTC`、`/board/NTMC`、`/board/TYMC`。測試：`node relay/test.mjs`
