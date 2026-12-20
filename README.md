# HACHI 音樂存檔站 (hachi-music)

個人專用的 HACHI 歌回時間軸索引與 Musicdex 風格連播播放器，部署於 GitHub Pages，資料與自訂歌單同步於 Supabase。

## 功能特色
- **曲目搜尋**：即時搜尋歌名、原唱或場次標題，支援類型標籤篩選（原創、翻唱、Midnight、Honeycomb、演唱會、其他歌回）與「未標結束時間」篩選。
- **場次與作品列表**：依類型與日期瀏覽每場歌回、演唱會與 MV，展開查看完整曲目並一鍵播放整場。
- **常駐 YouTube 播放器**：桌機側邊固定、手機底部迷你播放條（可展開不中斷播放），支援待播清單、隨機、循環與依結束時間自動切下一首。
- **邊聽邊補結束時間**：播放器內建「記下結束時間」與手動秒數儲存，即時寫回 Supabase。
- **自訂歌單**：建立、重新命名、刪除歌單與調整曲目順序，跨裝置同步。

## 安全設計
- 僅在前端使用 Supabase Publishable Key，所有資料表啟用 Row-Level Security（RLS）並鎖定單一擁有者 UUID，完全撤銷 `anon` 權限。
- 鎖定 `@supabase/supabase-js` 版本並啟用 SRI 與 Content-Security-Policy。
