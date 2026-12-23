# Android APK 正式簽章與發版（給專案擁有者）

手機只准「同一把金鑰簽的」新版直接蓋在舊版上。金鑰不一樣，手機會說不能安裝，只能先移除，移除就會刪掉手機裡的心智圖。
所以 `main` 發出去的每一個 APK 都要用同一把正式金鑰簽；做不到就停，不發。

## 誰放什麼、放在哪裡

| 東西 | 放在哪裡 |
|---|---|
| 金鑰檔 `mindflow-release.jks` 和密碼 | 專案擁有者自己保管：隨身碟一份、密碼管理器一份。不放進專案、不放進任何會同步上 GitHub 的資料夾 |
| `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD` | GitHub 的 environment「`release`」，不放 repository 或 organization 層 |
| 這把金鑰的指紋、手機 App 要不要自己跳更新 | [`mobile/android/release-signing.json`](../mobile/android/release-signing.json) |

environment「`release`」只准一條部署分支規則：類型 Branch、名稱 `main`，不加標籤規則。GitHub 會擋住其他分支、標籤和 PR，它們拿不到這四個值。
repository 層不能有同名的值：environment 少一個時，GitHub 會改用 repository 層的，而那一層每個分支都讀得到。
environment 的規則和值在免費方案只適用於公開 repository；repository 改成私有之後會失效，手機版會停在「簽章還沒設好」。

## 第一次設定（順序不能換）

1. 建好 environment「`release`」和分支規則。
2. 這份 workflow 進 `main`。這時四個值還沒放，手機版會停在紅色「簽章還沒設好」，這是正常的；電腦版照常發。
3. 專案擁有者跑金鑰小工具：做金鑰、把四個值直接送進 `release`、印出指紋。小工具重跑不會重做金鑰。
4. 把指紋寫進 `mobile/android/release-signing.json` 的 `certificateSha256`（64 個小寫英數字，沒有冒號），`offerUpdateInApp` 維持 `false`，進 `main`。
   這一次會用正式金鑰簽，而且只放 `MindFlow.apk`，手機上的舊 App 不會跳更新。
5. 先抓 `latest` 上的 `MindFlow.apk`，用 `apksigner verify --print-certs` 核對指紋等於 `certificateSha256`。一樣才跟大家說可以換；移除之後才發現裝錯就來不及了。
   然後每支手機照「手機換到固定簽章」的步驟換一次（備份、同步、移除、裝新的、放回來）。
6. 全部換好之後，把 `offerUpdateInApp` 改成 `true`，進 `main`。從這一版開始，手機 App 會自己跳「有新版」，按下去直接裝就好。

## 每次在 main 發版時會檢查什麼

`sign-release` 簽好之後，`publish` 先檢查，全部過了才上傳。沒過就停，線上的檔不動，電腦版（`release.yml`）照常發。

| 線上的手機版 | `certificateSha256` | 結果 |
|---|---|---|
| 簽章一樣 | 空的，或寫的就是這一把 | 發 |
| 簽章不一樣 | 寫的就是這一把 | 發（換簽章的那一次），執行頁面有黃色提醒 |
| 簽章不一樣 | 空的 | 停 |
| 還沒有手機版 | 寫的就是這一把 | 發 |
| 還沒有手機版 | 空的 | 停 |
| 查不到、抓不到、沒抓完整、壞掉 | 不管寫什麼 | 停 |
| 不管什麼情況 | 寫的是別把 | 停（金鑰可能被換過） |

「線上的手機版」看的是 `latest` 裡上傳完成的 `MindFlow.apk` 和 `MindFlow-<版號>.apk`，有一個不一樣就算不一樣。

檢查都過了，但這時 `main` 已經有更新的版本：這一次不放，讓最新的那一次放。整次會是綠燈，旁邊有黃色的「這次沒有放上去」，摘要第一行也會寫。
比較新的那個版本沒動到手機（例如只改說明）就不會有新的一次，這時要按 Run workflow、選 `main` 再跑一次；按 Re-run 沒用，它會重跑舊的那個版本。有放上去的，摘要第一行是「手機版已經放上去」。

`offerUpdateInApp` 決定放哪些檔：

- `false`：只放 `MindFlow.apk`，其他檔都不動。App 的更新檢查只認 `MindFlow-<版號>.apk`（`js/mobile-update.mjs`），所以不會跳。
- `true`：兩個都放，再刪掉舊的 `MindFlow-<版號>.apk`。電腦版的檔不動。

## 看到紅字怎麼辦

紅字本身會寫原因和下一步。常見的：

| 紅字 | 怎麼辦 |
|---|---|
| 簽章還沒設好 | 重跑金鑰小工具（會補齊，不會重做金鑰），再按 Re-run all jobs |
| 簽章跟線上的不一樣 | 不是故意換金鑰：先查 `release` 的金鑰是不是被換過。是故意的：把紅字裡的指紋寫進設定檔 |
| 簽章跟設定檔寫的不是同一把 | 先查 `release` 的金鑰，不要直接改設定檔 |
| 查不到線上現在是哪一版／抓不下來／沒有抓完整 | 過幾分鐘按 Re-run failed jobs |
| 線上的檔壞掉了 | 確認之後先把那個檔從 `latest` 拿掉，再按 Re-run failed jobs |
| Invalid ANDROID_KEYSTORE_BASE64、Release keystore check failed、Release signing failed | 四個值對不起來：重跑金鑰小工具 |
| Release key refused、Not main | 只能在 `main`（大小寫完全相同）上發 |
| Unexpected APK identity、Unexpected APK permissions | 套件名稱、版本號或權限跟預期不同；查清楚是哪個改動，再改 workflow 裡的清單 |

## 金鑰或密碼不見了

沒有人救得回來，GitHub 上的值也讀不出來。只能做一把新的、把新指紋寫進設定檔，然後每支手機再備份、移除、重裝一次。
金鑰外流的話，拿到的人可以做出蓋得上去的假更新，一樣要換一把。

## 測試用的 APK

- PR、`main` 以外的分支：用當場做的一次性金鑰，只放在那次執行的 Artifacts（`MindFlow-pr<編號>-<版號>`、`MindFlow-test-<版號>`，14 天）。
  不會放進任何 Release，也不能蓋在正式版上。不要為了測它，在平常用的手機上移除正式版。
- `v*` 標籤不做手機版：標籤拿不到正式金鑰，標籤的 Release 又是大家下載的地方。要裝回舊版，用新的版號把舊程式再發一次。
- `mindflow-apk-unsigned` 沒有簽章，不能安裝，只給同一次執行的簽章 job 用。

## 版本號

| 項目 | 規則 | 第 57 次執行 |
|---|---|---|
| `versionCode` | `10000 + 執行編號` | `10057` |
| `versionName` | `1.1.<執行編號>`，PR 加 `-pr<編號>` | `1.1.57`、`1.1.57-pr12` |

手機不准裝號碼比較小的版本。workflow 改名或重建時執行編號會從 1 開始，要把 `10000` 改大。

## 還擋不住的事

1. 能推 `main` 的人（或程式）可以改 workflow，讓下一次簽章簽到他要的內容。要不要替 `main` 加分支保護，由專案擁有者決定。
2. 建置用到的套件被植入惡意程式時，做出來的 APK 還是會被簽。簽章前只查套件名稱、版本號和權限。金鑰本身拿不走：建置的 job 碰不到，簽章的 job 不跑專案裡的程式。
3. 分支名稱只跟 `main` 差在大小寫時，GitHub 的分支規則擋不擋，文件沒有寫。照現在的 workflow 拿不到金鑰（第一步就停），但能推分支的人可以改掉那一步。

## 在自己電腦跑簽章檢查的測試

`mobile/test/android-release-signature.test.mjs` 用真的 apksigner。設好 `ANDROID_HOME`（有 build-tools 36.0.0）和 `JAVA_HOME` 才會跑，沒有就跳過；
`android.yml` 的 build job 設了 `MINDFLOW_REQUIRE_APKSIGNER=1`，少了工具會直接失敗。
