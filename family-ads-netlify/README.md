# 家庭廣告牆（Netlify 版）

手機上傳圖片，平板全螢幕循環播放。前端是一個靜態頁面，後端是一個 Netlify Function，圖片和播放清單存在 Netlify Blobs。

## 專案結構

```
public/index.html            手機管理頁＋平板播放頁（同一個網址）
netlify/functions/api.mjs    Netlify Function 入口，路徑 /api/*
netlify/lib/handler.mjs      API 邏輯（驗證密碼、上傳、排序、刪除）
netlify.toml                 Netlify 設定
package.json                 相依套件 @netlify/blobs
```

## 部署步驟

需要 Netlify 帳號。以下兩種方式擇一。函式依賴 npm 套件，網頁上的「拖放部署」我沒有確認過會不會幫你打包，所以建議用 GitHub 或命令列。

### 方式 A：GitHub

1. 把這個資料夾放進一個新的 GitHub 儲存庫（建議設為私人）。
2. 在 Netlify 選 Add new project，Import from Git，選這個儲存庫。設定會自動讀取 `netlify.toml`，不用改。
3. 部署完成後，到專案的 Environment variables 新增 `FAMILY_PASSCODE`，值填全家共用的密碼。
4. 回到 Deploys，重新部署一次（環境變數要重新部署後才會生效）。

### 方式 B：命令列

```bash
npm install -g netlify-cli
cd family-ads-netlify
npm install
netlify login
netlify init                                   # 建立並連結一個新專案
netlify env:set FAMILY_PASSCODE "你的密碼"
netlify deploy --prod
```

## 使用

- 手機：打開網址，輸入密碼，按「選擇圖片」。每台裝置只需輸入一次密碼。
- 平板：打開 `你的網址/#play`，輸入密碼，按「全螢幕」。
  - iPad：用 Safari 的「加入主畫面」，從主畫面圖示打開，可以去掉網址列。
  - Android：用 Chrome 的「加到主畫面」。
- 手機改完後，平板每 60 秒檢查一次更新。想立刻同步，在播放畫面按「更新」。間隔可以改 `public/index.html` 開頭的 `POLL_SECONDS`，調短會增加函式呼叫次數。

## 本機測試

```bash
npm install
FAMILY_PASSCODE=test netlify dev
```

打開終端機顯示的網址（通常是 http://localhost:8888）。本機的 Blobs 是模擬的，資料不會進到正式站。

## 限制與安全

- 單張圖片上限約 4 MB。Netlify 函式的二進位請求實際上限約 4.5 MB。手機上傳時會自動縮小，GIF 不會縮，超過就會被拒絕。
- 密碼是全家共用的一組，放在環境變數，只在伺服器端比對。輸錯會延遲回應，但沒有鎖定機制，請不要用你在別處用過的密碼。
- 圖片網址是隨機 ID，不需要密碼就能讀。不知道網址的人看不到，但知道某張圖網址的人可以直接看那張圖。要管理清單（上傳、排序、刪除）一定要密碼。
- 圖片最多 200 張。
- 免費方案有每月額度，請在 Netlify 的用量頁面確認，並參考官方的[計費說明](https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans/)。這個專案的函式呼叫量主要來自平板每分鐘一次的檢查。
- Blobs 的資料是整個專案共用，不分部署。預覽部署（Deploy Preview）和正式站讀寫同一份資料，不要在預覽版測試刪除。
