/* HACHI Music Archive — v1.0.0 */
(() => {
  "use strict";

  const CFG = window.HACHI_CONFIG;
  const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });


  // ---- Search normalization (v1.1) ----
  // NFKC (full-width -> half-width), lowercase, Katakana -> Hiragana, strip punctuation/symbols, collapse spaces.
  function normalizeForSearch(str) {
    if (str == null) return "";
    let s = String(str).normalize("NFKC").toLowerCase();
    s = s.replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
    s = s.replace(/[\p{P}\p{S}\p{C}]+/gu, " ");
    return s.replace(/\s+/g, " ").trim();
  }

  function buildSongSearchIndex(s) {
    const parts = [s.title || "", s.original_artist || "", ...(Array.isArray(s.aliases) ? s.aliases : []), (s._video && s._video.title) || ""];
    const normParts = parts.map(normalizeForSearch).filter(Boolean);
    s._searchNorm = normParts.join(" ");
    s._searchCompact = normParts.map((p) => p.replace(/ /g, "")).join(" ");
  }

  // ---- State ----
  const state = {
    user: null,
    videos: [],
    videoById: new Map(),
    songs: [],
    songsById: new Map(),
    songsByVideo: new Map(),
    playlists: [],
    playlistItems: new Map(), // playlist_id -> array of { id, song_id, position }
    activeTab: "songs",
    // Song filters
    songQuery: "",
    songType: "全部",
    onlyMissingEnd: false,
    songLimit: 80,
    filteredSongs: [],
    // Video filters
    videoQuery: "",
    videoType: "全部",
    videoSort: "desc",
    videoLimit: 40,
    expandedVideos: new Set(),
    // Playlist UI
    selectedPlaylistId: null,
    modalSongId: null,
    // Player
    queue: [], // array of song objects
    queueIndex: -1,
    shuffle: false,
    repeat: "off", // off | all | one
    isPlaying: false,
    ytReady: false,
    ytPlayer: null,
    pendingPlaySong: null,
    autoAdvancedForKey: null,
    pollTimer: null
  };

  // ---- DOM helpers ----
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    if (str == null) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatSec(sec) {
    if (sec == null || Number.isNaN(sec)) return "--:--";
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
    const rr = String(r).padStart(2, "0");
    return h > 0 ? `${h}:${mm}:${rr}` : `${mm}:${rr}`;
  }

  function parseTimeInput(str) {
    const clean = (str || "").trim();
    if (!clean) return null;
    if (/^\d+$/.test(clean)) return parseInt(clean, 10);
    const parts = clean.split(":").map((p) => Number(p));
    if (parts.some((n) => !Number.isInteger(n) || n < 0)) return null;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return null;
  }

  function formatDate(iso) {
    if (!iso) return "";
    return String(iso).slice(0, 10);
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2800);
  }

  function showAuthMessage(msg, kind = "") {
    const el = $("auth-message");
    el.textContent = msg;
    el.className = "auth-message" + (kind ? " " + kind : "");
    el.hidden = !msg;
  }

  // ---- Theme ----
  function initTheme() {
    const saved = localStorage.getItem("hachi_theme") || "dark";
    applyTheme(saved);
    $("btn-theme").addEventListener("click", () => {
      const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      applyTheme(next);
      localStorage.setItem("hachi_theme", next);
    });
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    $("btn-theme").textContent = theme === "dark" ? "☀️" : "🌙";
  }

  // ---- Auth ----
  function bindAuthEvents() {
    $("login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = $("login-email").value.trim();
      const password = $("login-password").value;
      if (!email || !password) {
        showAuthMessage("請輸入電子郵件與密碼。", "error");
        return;
      }
      showAuthMessage("登入中…");
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) {
        showAuthMessage("登入失敗：" + error.message, "error");
      } else {
        showAuthMessage("");
      }
    });

    $("btn-magic-link").addEventListener("click", async () => {
      const email = $("login-email").value.trim();
      if (!email) {
        showAuthMessage("請先輸入你的電子郵件。", "error");
        return;
      }
      showAuthMessage("寄送登入連結中…");
      const redirectTo = window.location.origin + window.location.pathname;
      const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo } });
      if (error) {
        showAuthMessage("寄送失敗：" + error.message, "error");
      } else {
        showAuthMessage("已寄出免密碼登入連結，請到信箱點擊連結登入。", "ok");
      }
    });

    $("btn-reset-pw").addEventListener("click", async () => {
      const email = $("login-email").value.trim();
      if (!email) {
        showAuthMessage("請先輸入你的電子郵件。", "error");
        return;
      }
      showAuthMessage("寄送設定密碼信件中…");
      const redirectTo = window.location.origin + window.location.pathname;
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) {
        showAuthMessage("寄送失敗：" + error.message, "error");
      } else {
        showAuthMessage("已寄出密碼設定／重設信，請到信箱點擊連結回來設定新密碼。", "ok");
      }
    });

    $("recovery-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pw = $("new-password").value;
      const msgEl = $("recovery-msg");
      if (pw.length < 8) {
        msgEl.textContent = "密碼長度至少需要 8 碼。";
        msgEl.className = "auth-message error";
        msgEl.hidden = false;
        return;
      }
      const { error } = await sb.auth.updateUser({ password: pw });
      if (error) {
        msgEl.textContent = "設定失敗：" + error.message;
        msgEl.className = "auth-message error";
        msgEl.hidden = false;
      } else {
        $("recovery-modal").hidden = true;
        $("new-password").value = "";
        showToast("密碼已更新！");
      }
    });

    $("btn-cancel-recovery").addEventListener("click", () => {
      $("recovery-modal").hidden = true;
    });

    $("btn-logout").addEventListener("click", async () => {
      stopPolling();
      if (state.ytPlayer && typeof state.ytPlayer.stopVideo === "function") {
        try { state.ytPlayer.stopVideo(); } catch (_) {}
      }
      await sb.auth.signOut();
      state.user = null;
      state.videos = [];
      state.songs = [];
      state.playlists = [];
      state.queue = [];
      state.queueIndex = -1;
      $("app-shell").hidden = true;
      $("auth-view").hidden = false;
      showToast("已登出");
    });
  }

  let dataLoadedForUid = null;
  function handleAuthSession(session, event) {
    if (event === "PASSWORD_RECOVERY") {
      $("recovery-modal").hidden = false;
    }
    if (session && session.user) {
      state.user = session.user;
      $("auth-view").hidden = true;
      $("app-shell").hidden = false;
      if (dataLoadedForUid !== session.user.id) {
        dataLoadedForUid = session.user.id;
        // Defer DB calls outside onAuthStateChange callback to avoid auth lock deadlock
        setTimeout(() => { loadAllData(); }, 0);
      }
    } else {
      dataLoadedForUid = null;
      state.user = null;
      $("app-shell").hidden = true;
      $("auth-view").hidden = false;
    }
  }

  // ---- Data Loading ----
  async function fetchAllPaginated(table, selectCols, orderCol, ascending = true) {
    const pageSize = 1000;
    let all = [];
    let from = 0;
    while (true) {
      let q = sb.from(table).select(selectCols).range(from, from + pageSize - 1);
      if (orderCol) q = q.order(orderCol, { ascending });
      const { data, error } = await q;
      if (error) throw error;
      if (!data || data.length === 0) break;
      all = all.concat(data);
      if (data.length < pageSize) break;
      from += pageSize;
    }
    return all;
  }

  async function loadAllData() {
    $("stats-bar").textContent = "載入曲庫資料中…";
    try {
      const [videos, songs, playlists, plItems] = await Promise.all([
        fetchAllPaginated("videos", "id,artist_id,title,published_at,duration_sec,video_type,thumbnail_url,source", "published_at", false),
        fetchAllPaginated("songs", "id,video_id,artist_id,title,original_artist,aliases,start_sec,end_sec,end_sec_source,source,notes", "start_sec", true),
        fetchAllPaginated("playlists", "id,user_id,name,created_at", "created_at", false),
        fetchAllPaginated("playlist_items", "id,playlist_id,song_id,position", "position", true)
      ]);

      state.videos = videos;
      state.videoById = new Map(videos.map((v) => [v.id, v]));

      state.songsById = new Map();
      state.songsByVideo = new Map();
      // Attach video metadata to each song and sort by video published_at desc, then start_sec asc
      for (const s of songs) {
        const v = state.videoById.get(s.video_id);
        s._video = v || { id: s.video_id, title: "", published_at: "", video_type: "其他" };
        buildSongSearchIndex(s);
        state.songsById.set(s.id, s);
        if (!state.songsByVideo.has(s.video_id)) state.songsByVideo.set(s.video_id, []);
        state.songsByVideo.get(s.video_id).push(s);
      }
      songs.sort((a, b) => {
        const da = a._video.published_at || "";
        const db = b._video.published_at || "";
        if (da !== db) return db.localeCompare(da);
        return a.start_sec - b.start_sec;
      });
      state.songs = songs;

      state.playlists = playlists;
      state.playlistItems = new Map();
      for (const pl of playlists) state.playlistItems.set(pl.id, []);
      for (const item of plItems) {
        if (!state.playlistItems.has(item.playlist_id)) state.playlistItems.set(item.playlist_id, []);
        state.playlistItems.get(item.playlist_id).push(item);
      }
      if (playlists.length > 0 && !state.selectedPlaylistId) {
        state.selectedPlaylistId = playlists[0].id;
      }

      updateStatsBar();
      renderSongs();
      renderVideos();
      renderPlaylists();
      ensureYouTubeApiLoaded();
    } catch (err) {
      console.error("Failed to load data:", err);
      $("stats-bar").textContent = "載入失敗：" + (err.message || "請確認帳號權限");
      showToast("載入資料失敗：" + (err.message || "權限不足"));
    }
  }

  function updateStatsBar() {
    const missingEnd = state.songs.filter((s) => s.end_sec == null).length;
    const estimated = state.songs.filter(isEstimated).length;
    $("stats-bar").textContent = `共 ${state.videos.length} 場影片 · ${state.songs.length} 首曲目（未標結束 ${missingEnd} 首 · 推估 ${estimated} 首）`;
  }

  // ---- Tabs ----
  function bindTabEvents() {
    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.tab;
        state.activeTab = target;
        document.querySelectorAll(".tab").forEach((b) => {
          const active = b.dataset.tab === target;
          b.classList.toggle("active", active);
          b.setAttribute("aria-selected", active ? "true" : "false");
        });
        $("tab-songs").hidden = target !== "songs";
        $("tab-videos").hidden = target !== "videos";
        $("tab-playlists").hidden = target !== "playlists";
      });
    });
  }

  // ---- TAB 1: Songs ----
  function getFilteredSongs() {
    const qNorm = normalizeForSearch(state.songQuery);
    const tokens = qNorm ? qNorm.split(" ").filter(Boolean) : [];
    const qCompact = qNorm.replace(/ /g, "");
    return state.songs.filter((s) => {
      if (state.songType !== "全部" && s._video.video_type !== state.songType) return false;
      if (state.onlyMissingEnd && !(s.end_sec == null || isEstimated(s))) return false;
      if (tokens.length > 0) {
        const allTokens = tokens.every((tk) => s._searchNorm.includes(tk) || s._searchCompact.includes(tk));
        const compactHit = qCompact.length > 0 && s._searchCompact.includes(qCompact);
        if (!allTokens && !compactHit) return false;
      }
      return true;
    });
  }

  function renderSongs() {
    const list = getFilteredSongs();
    state.filteredSongs = list;
    const shown = list.slice(0, state.songLimit);
    $("song-result-count").textContent = `符合 ${list.length} 首曲目（顯示前 ${shown.length} 首）`;

    const container = $("song-list");
    if (shown.length === 0) {
      container.innerHTML = '<p class="empty-state">找不到符合條件的曲目，試試其他關鍵字或類型。</p>';
      $("song-load-more-wrap").hidden = true;
      return;
    }

    const currentSongId = state.queueIndex >= 0 && state.queue[state.queueIndex] ? state.queue[state.queueIndex].id : null;
    container.innerHTML = shown.map((s) => renderSongRowHtml(s, currentSongId)).join("");
    $("song-load-more-wrap").hidden = shown.length >= list.length;
  }

  function isEstimated(s) {
    return !!s && s.end_sec != null && typeof s.end_sec_source === "string" && s.end_sec_source.startsWith("estimated_");
  }

  function endBadgeHtml(s) {
    if (!s) return "";
    if (isEstimated(s)) {
      const tip = s.end_sec_source === "estimated_itunes" ? "依 iTunes 原曲長度推估" : "依 HACHI 過往同曲長度推估";
      return ` <span class="badge-estimate" title="${tip}">推估</span>`;
    }
    if (s.end_sec == null && s.end_sec_source === "short_skipped") {
      return ` <span class="badge-short" title="短版／無伴奏版本，長度與原曲不同，未自動推估">短版／待補</span>`;
    }
    return "";
  }

  function renderSongRowHtml(s, currentSongId) {
    const v = s._video;
    const isPlaying = s.id === currentSongId;
    const timeRange = s.end_sec != null
      ? `${formatSec(s.start_sec)} ~ ${formatSec(s.end_sec)}（${formatSec(s.end_sec - s.start_sec)}）${endBadgeHtml(s)}`
      : `${formatSec(s.start_sec)} 起 · <span class="tag-no-end">未標結束時間</span>${endBadgeHtml(s)}`;
    return `
      <article class="song-row${isPlaying ? " playing" : ""}" data-song-id="${escapeHtml(s.id)}">
        <div class="song-main">
          <div class="song-title-line">
            <span class="badge badge-${escapeHtml(v.video_type)}">${escapeHtml(v.video_type)}</span>
            <span class="song-title">${escapeHtml(s.title)}</span>
            ${s.original_artist ? `<span class="song-orig">/ ${escapeHtml(s.original_artist)}</span>` : ""}
          </div>
          <div class="song-meta">
            <span>${formatDate(v.published_at)}</span>
            <span>${timeRange}</span>
            <span>${escapeHtml(v.title)}</span>
          </div>
        </div>
        <div class="song-actions">
          <button type="button" class="btn btn-primary btn-xs" data-action="play-song" data-song-id="${escapeHtml(s.id)}" title="立即播放">▶</button>
          <button type="button" class="btn btn-secondary btn-xs" data-action="queue-song" data-song-id="${escapeHtml(s.id)}" title="加入待播清單">＋待播</button>
          <button type="button" class="btn btn-ghost btn-xs" data-action="add-pl-song" data-song-id="${escapeHtml(s.id)}" title="加入自訂歌單">＋歌單</button>
          <button type="button" class="btn btn-ghost btn-xs" data-action="edit-song" data-song-id="${escapeHtml(s.id)}" title="編輯歌名、原唱與別名">✎ 編輯</button>
        </div>
      </article>
    `;
  }

  function bindSongEvents() {
    let searchTimer = null;
    $("song-search").addEventListener("input", (e) => {
      state.songQuery = e.target.value;
      $("btn-clear-search").hidden = !state.songQuery;
      state.songLimit = 80;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(renderSongs, 120);
    });

    $("btn-clear-search").addEventListener("click", () => {
      $("song-search").value = "";
      state.songQuery = "";
      $("btn-clear-search").hidden = true;
      state.songLimit = 80;
      renderSongs();
    });

    $("filter-missing-end").addEventListener("change", (e) => {
      state.onlyMissingEnd = e.target.checked;
      state.songLimit = 80;
      renderSongs();
    });

    $("song-type-chips").addEventListener("click", (e) => {
      const btn = e.target.closest(".chip");
      if (!btn) return;
      state.songType = btn.dataset.type;
      state.songLimit = 80;
      $("song-type-chips").querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === btn));
      renderSongs();
    });

    $("btn-load-more-songs").addEventListener("click", () => {
      state.songLimit += 80;
      renderSongs();
    });

    $("btn-play-filtered").addEventListener("click", () => {
      const batch = state.filteredSongs.slice(0, 50);
      if (batch.length === 0) {
        showToast("目前沒有可播放的曲目");
        return;
      }
      playSongList(batch, 0);
      showToast(`已開始連播 ${batch.length} 首曲目`);
    });
  }

  // ---- TAB 2: Videos ----
  function getFilteredVideos() {
    const q = state.videoQuery.trim().toLowerCase();
    const list = state.videos.filter((v) => {
      if (state.videoType !== "全部" && v.video_type !== state.videoType) return false;
      if (q) {
        const hay = normalizeForSearch((v.title || "") + " " + formatDate(v.published_at));
        const hayCompact = hay.replace(/ /g, "");
        const qn = normalizeForSearch(q);
        const toks = qn.split(" ").filter(Boolean);
        const ok = toks.every((tk) => hay.includes(tk) || hayCompact.includes(tk)) || hayCompact.includes(qn.replace(/ /g, ""));
        if (qn && !ok) return false;
      }
      return true;
    });
    list.sort((a, b) => {
      const da = a.published_at || "";
      const db = b.published_at || "";
      return state.videoSort === "desc" ? db.localeCompare(da) : da.localeCompare(db);
    });
    return list;
  }

  function renderVideos() {
    const list = getFilteredVideos();
    const shown = list.slice(0, state.videoLimit);
    $("video-result-count").textContent = `共 ${list.length} 場影片（顯示前 ${shown.length} 場）`;

    const container = $("video-list");
    if (shown.length === 0) {
      container.innerHTML = '<p class="empty-state">找不到符合條件的場次或作品。</p>';
      $("video-load-more-wrap").hidden = true;
      return;
    }

    const currentSongId = state.queueIndex >= 0 && state.queue[state.queueIndex] ? state.queue[state.queueIndex].id : null;
    container.innerHTML = shown.map((v) => {
      const tracks = state.songsByVideo.get(v.id) || [];
      const expanded = state.expandedVideos.has(v.id);
      let tracksHtml = "";
      if (expanded) {
        tracksHtml = `
          <div class="video-tracks">
            <div class="video-tracks-top">
              <span class="muted">共 ${tracks.length} 首曲目</span>
              <div class="song-actions">
                ${tracks.length > 0 ? `
                  <button type="button" class="btn btn-primary btn-xs" data-action="play-video" data-video-id="${escapeHtml(v.id)}">▶ 播放整場</button>
                  <button type="button" class="btn btn-secondary btn-xs" data-action="queue-video" data-video-id="${escapeHtml(v.id)}">＋整場加入待播</button>
                ` : ""}
                <a class="btn btn-ghost btn-xs" href="https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}" target="_blank" rel="noopener noreferrer">YouTube ↗</a>
              </div>
            </div>
            ${tracks.length > 0
              ? `<div class="track-mini-list">${tracks.map((s) => renderSongRowHtml(s, currentSongId)).join("")}</div>`
              : '<p class="empty-state small">這場影片目前尚未收錄曲目時間軸。</p>'}
          </div>
        `;
      }

      return `
        <article class="video-card" data-video-id="${escapeHtml(v.id)}">
          <div class="video-header" data-action="toggle-video" data-video-id="${escapeHtml(v.id)}">
            <img class="video-thumb" src="${escapeHtml(v.thumbnail_url || ("https://i.ytimg.com/vi/" + v.id + "/hqdefault.jpg"))}" alt="" loading="lazy" />
            <div class="video-info">
              <div class="video-title">${escapeHtml(v.title)}</div>
              <div class="video-meta">
                <span class="badge badge-${escapeHtml(v.video_type)}">${escapeHtml(v.video_type)}</span>
                <span>${formatDate(v.published_at)}</span>
                ${v.duration_sec ? `<span>片長 ${formatSec(v.duration_sec)}</span>` : ""}
                <span>${tracks.length} 首曲目</span>
                <span>${expanded ? "▴ 收合" : "▾ 展開曲目"}</span>
              </div>
            </div>
          </div>
          ${tracksHtml}
        </article>
      `;
    }).join("");

    $("video-load-more-wrap").hidden = shown.length >= list.length;
  }

  function bindVideoEvents() {
    let t = null;
    $("video-search").addEventListener("input", (e) => {
      state.videoQuery = e.target.value;
      state.videoLimit = 40;
      clearTimeout(t);
      t = setTimeout(renderVideos, 120);
    });

    $("video-sort").addEventListener("change", (e) => {
      state.videoSort = e.target.value;
      renderVideos();
    });

    $("video-type-chips").addEventListener("click", (e) => {
      const btn = e.target.closest(".chip");
      if (!btn) return;
      state.videoType = btn.dataset.type;
      state.videoLimit = 40;
      $("video-type-chips").querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === btn));
      renderVideos();
    });

    $("btn-load-more-videos").addEventListener("click", () => {
      state.videoLimit += 40;
      renderVideos();
    });
  }

  // ---- TAB 3: Custom Playlists ----
  function renderPlaylists() {
    const sidebar = $("playlist-sidebar");
    if (state.playlists.length === 0) {
      sidebar.innerHTML = '<p class="empty-state small">還沒有自訂歌單</p>';
      $("playlist-detail").innerHTML = '<p class="empty-state">先在上方建立一個歌單，就能把喜歡的曲目收進來並跨裝置同步。</p>';
      return;
    }

    if (!state.selectedPlaylistId || !state.playlists.some((p) => p.id === state.selectedPlaylistId)) {
      state.selectedPlaylistId = state.playlists[0].id;
    }

    sidebar.innerHTML = state.playlists.map((pl) => {
      const items = state.playlistItems.get(pl.id) || [];
      const active = pl.id === state.selectedPlaylistId;
      return `
        <button type="button" class="pl-nav-item${active ? " active" : ""}" data-action="select-playlist" data-playlist-id="${escapeHtml(pl.id)}">
          <span class="pl-nav-name">${escapeHtml(pl.name)}</span>
          <span class="muted">${items.length}</span>
        </button>
      `;
    }).join("");

    renderPlaylistDetail();
  }

  function renderPlaylistDetail() {
    const pl = state.playlists.find((p) => p.id === state.selectedPlaylistId);
    const detail = $("playlist-detail");
    if (!pl) {
      detail.innerHTML = '<p class="empty-state">請選擇一份歌單。</p>';
      return;
    }

    const items = (state.playlistItems.get(pl.id) || []).slice().sort((a, b) => a.position - b.position);
    const rowsHtml = items.length === 0
      ? '<p class="empty-state">這份歌單目前是空的，請到「曲目搜尋」或「場次與作品」點「＋歌單」加入曲目。</p>'
      : items.map((item, idx) => {
          const s = state.songsById.get(item.song_id);
          if (!s) return "";
          const v = s._video;
          return `
            <article class="song-row" data-pl-item-id="${escapeHtml(item.id)}">
              <div class="song-main">
                <div class="song-title-line">
                  <span class="muted">#${idx + 1}</span>
                  <span class="badge badge-${escapeHtml(v.video_type)}">${escapeHtml(v.video_type)}</span>
                  <span class="song-title">${escapeHtml(s.title)}</span>
                  ${s.original_artist ? `<span class="song-orig">/ ${escapeHtml(s.original_artist)}</span>` : ""}
                </div>
                <div class="song-meta">
                  <span>${formatDate(v.published_at)}</span>
                  <span>${formatSec(s.start_sec)} ~ ${s.end_sec != null ? formatSec(s.end_sec) : "未標結束"}${endBadgeHtml(s)}</span>
                </div>
              </div>
              <div class="song-actions">
                <button type="button" class="btn btn-primary btn-xs" data-action="play-pl-from" data-pl-index="${idx}" title="從這首播放">▶</button>
                <button type="button" class="btn btn-ghost btn-xs" data-action="pl-move-up" data-item-id="${escapeHtml(item.id)}" ${idx === 0 ? "disabled" : ""} title="上移">↑</button>
                <button type="button" class="btn btn-ghost btn-xs" data-action="pl-move-down" data-item-id="${escapeHtml(item.id)}" ${idx === items.length - 1 ? "disabled" : ""} title="下移">↓</button>
                <button type="button" class="btn btn-danger btn-xs" data-action="pl-remove-item" data-item-id="${escapeHtml(item.id)}" title="移除">✕</button>
              </div>
            </article>
          `;
        }).join("");

    detail.innerHTML = `
      <div class="pl-detail-header">
        <h2 class="pl-detail-title">${escapeHtml(pl.name)} <span class="muted">（${items.length} 首）</span></h2>
        <div class="pl-detail-actions">
          <button type="button" class="btn btn-primary btn-xs" data-action="play-playlist" ${items.length === 0 ? "disabled" : ""}>▶ 播放歌單</button>
          <button type="button" class="btn btn-secondary btn-xs" data-action="queue-playlist" ${items.length === 0 ? "disabled" : ""}>＋全部待播</button>
          <button type="button" class="btn btn-ghost btn-xs" data-action="rename-playlist">重新命名</button>
          <button type="button" class="btn btn-danger btn-xs" data-action="delete-playlist">刪除歌單</button>
        </div>
      </div>
      <div class="song-list">${rowsHtml}</div>
    `;
  }

  function bindPlaylistEvents() {
    $("create-playlist-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("new-playlist-name");
      const name = input.value.trim();
      if (!name || !state.user) return;
      const { data, error } = await sb
        .from("playlists")
        .insert({ user_id: state.user.id, name })
        .select("id,user_id,name,created_at")
        .single();
      if (error) {
        showToast("建立歌單失敗：" + error.message);
        return;
      }
      state.playlists.unshift(data);
      state.playlistItems.set(data.id, []);
      state.selectedPlaylistId = data.id;
      input.value = "";
      renderPlaylists();
      showToast(`已建立歌單「${name}」`);
    });

    $("btn-close-add-pl").addEventListener("click", () => {
      $("add-playlist-modal").hidden = true;
      state.modalSongId = null;
    });
  }

  function openAddToPlaylistModal(songId) {
    const s = state.songsById.get(songId);
    if (!s) return;
    state.modalSongId = songId;
    $("add-pl-song-label").textContent = `${s.title}${s.original_artist ? " / " + s.original_artist : ""}`;
    const listEl = $("add-pl-list");
    if (state.playlists.length === 0) {
      listEl.innerHTML = '<p class="empty-state small">尚未建立歌單，請先到「我的歌單」分頁建立。</p>';
    } else {
      listEl.innerHTML = state.playlists.map((pl) => `
        <button type="button" class="btn btn-secondary btn-full" data-action="confirm-add-pl" data-playlist-id="${escapeHtml(pl.id)}">
          ＋ 加入「${escapeHtml(pl.name)}」
        </button>
      `).join("");
    }
    $("add-playlist-modal").hidden = false;
  }

  async function addSongToPlaylist(playlistId, songId) {
    const items = state.playlistItems.get(playlistId) || [];
    const nextPos = items.length > 0 ? Math.max(...items.map((i) => i.position)) + 1 : 0;
    const { data, error } = await sb
      .from("playlist_items")
      .insert({ playlist_id: playlistId, song_id: songId, position: nextPos })
      .select("id,playlist_id,song_id,position")
      .single();
    if (error) {
      showToast("加入歌單失敗：" + error.message);
      return;
    }
    items.push(data);
    state.playlistItems.set(playlistId, items);
    $("add-playlist-modal").hidden = true;
    state.modalSongId = null;
    renderPlaylists();
    const pl = state.playlists.find((p) => p.id === playlistId);
    showToast(`已加入歌單「${pl ? pl.name : ""}」`);
  }

  async function movePlaylistItem(itemId, delta) {
    const plId = state.selectedPlaylistId;
    if (!plId) return;
    const items = (state.playlistItems.get(plId) || []).slice().sort((a, b) => a.position - b.position);
    const idx = items.findIndex((i) => i.id === itemId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= items.length) return;

    const a = items[idx];
    const b = items[targetIdx];
    const posA = a.position;
    const posB = b.position;
    const [r1, r2] = await Promise.all([
      sb.from("playlist_items").update({ position: posB }).eq("id", a.id),
      sb.from("playlist_items").update({ position: posA }).eq("id", b.id)
    ]);
    if (r1.error || r2.error) {
      showToast("調整順序失敗");
      return;
    }
    a.position = posB;
    b.position = posA;
    items.sort((x, y) => x.position - y.position);
    state.playlistItems.set(plId, items);
    renderPlaylistDetail();
  }

  async function removePlaylistItem(itemId) {
    const plId = state.selectedPlaylistId;
    if (!plId) return;
    const { error } = await sb.from("playlist_items").delete().eq("id", itemId);
    if (error) {
      showToast("移除失敗：" + error.message);
      return;
    }
    const items = (state.playlistItems.get(plId) || []).filter((i) => i.id !== itemId);
    state.playlistItems.set(plId, items);
    renderPlaylists();
    showToast("已從歌單移除");
  }

  // ---- Global delegated clicks for lists & modals ----
  function bindDelegatedClicks() {
    document.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-action]");
      if (!btn) return;
      const action = btn.dataset.action;

      if (action === "play-song") {
        const s = state.songsById.get(btn.dataset.songId);
        if (s) playSingleSong(s);
      } else if (action === "queue-song") {
        const s = state.songsById.get(btn.dataset.songId);
        if (s) {
          state.queue.push(s);
          renderQueue();
          showToast(`已加入待播：${s.title}`);
        }
      } else if (action === "edit-song") {
        openEditSongModal(btn.dataset.songId);
      } else if (action === "add-pl-song") {
        openAddToPlaylistModal(btn.dataset.songId);
      } else if (action === "confirm-add-pl") {
        if (state.modalSongId) await addSongToPlaylist(btn.dataset.playlistId, state.modalSongId);
      } else if (action === "toggle-video") {
        const vid = btn.dataset.videoId;
        if (state.expandedVideos.has(vid)) state.expandedVideos.delete(vid);
        else state.expandedVideos.add(vid);
        renderVideos();
      } else if (action === "play-video") {
        const tracks = state.songsByVideo.get(btn.dataset.videoId) || [];
        if (tracks.length > 0) {
          playSongList(tracks, 0);
          showToast(`開始播放整場（${tracks.length} 首）`);
        }
      } else if (action === "queue-video") {
        const tracks = state.songsByVideo.get(btn.dataset.videoId) || [];
        if (tracks.length > 0) {
          state.queue.push(...tracks);
          renderQueue();
          showToast(`已將整場 ${tracks.length} 首加入待播`);
        }
      } else if (action === "select-playlist") {
        state.selectedPlaylistId = btn.dataset.playlistId;
        renderPlaylists();
      } else if (action === "play-playlist" || action === "play-pl-from") {
        const items = (state.playlistItems.get(state.selectedPlaylistId) || []).slice().sort((a, b) => a.position - b.position);
        const tracks = items.map((i) => state.songsById.get(i.song_id)).filter(Boolean);
        const startIdx = action === "play-pl-from" ? Number(btn.dataset.plIndex || 0) : 0;
        if (tracks.length > 0) playSongList(tracks, startIdx);
      } else if (action === "queue-playlist") {
        const items = (state.playlistItems.get(state.selectedPlaylistId) || []).slice().sort((a, b) => a.position - b.position);
        const tracks = items.map((i) => state.songsById.get(i.song_id)).filter(Boolean);
        if (tracks.length > 0) {
          state.queue.push(...tracks);
          renderQueue();
          showToast(`已加入 ${tracks.length} 首至待播`);
        }
      } else if (action === "rename-playlist") {
        const pl = state.playlists.find((p) => p.id === state.selectedPlaylistId);
        if (!pl) return;
        const nextName = window.prompt("輸入新的歌單名稱：", pl.name);
        if (!nextName || !nextName.trim() || nextName.trim() === pl.name) return;
        const { error } = await sb.from("playlists").update({ name: nextName.trim() }).eq("id", pl.id);
        if (error) { showToast("重新命名失敗：" + error.message); return; }
        pl.name = nextName.trim();
        renderPlaylists();
        showToast("已更新歌單名稱");
      } else if (action === "delete-playlist") {
        const pl = state.playlists.find((p) => p.id === state.selectedPlaylistId);
        if (!pl) return;
        if (!window.confirm(`確定要刪除歌單「${pl.name}」嗎？`)) return;
        const { error } = await sb.from("playlists").delete().eq("id", pl.id);
        if (error) { showToast("刪除失敗：" + error.message); return; }
        state.playlists = state.playlists.filter((p) => p.id !== pl.id);
        state.playlistItems.delete(pl.id);
        state.selectedPlaylistId = state.playlists[0]?.id || null;
        renderPlaylists();
        showToast("已刪除歌單");
      } else if (action === "pl-move-up") {
        await movePlaylistItem(btn.dataset.itemId, -1);
      } else if (action === "pl-move-down") {
        await movePlaylistItem(btn.dataset.itemId, 1);
      } else if (action === "pl-remove-item") {
        await removePlaylistItem(btn.dataset.itemId);
      } else if (action === "q-jump") {
        const idx = Number(btn.dataset.qIndex);
        if (idx >= 0 && idx < state.queue.length) playQueueIndex(idx);
      } else if (action === "q-up") {
        moveQueueItem(Number(btn.dataset.qIndex), -1);
      } else if (action === "q-down") {
        moveQueueItem(Number(btn.dataset.qIndex), 1);
      } else if (action === "q-remove") {
        removeQueueItem(Number(btn.dataset.qIndex));
      }
    });
  }

  // ---- YouTube IFrame Player ----
  let ytScriptRequested = false;
  function ensureYouTubeApiLoaded() {
    if (window.YT && window.YT.Player) {
      initYouTubePlayer();
      return;
    }
    if (ytScriptRequested) return;
    ytScriptRequested = true;
    window.onYouTubeIframeAPIReady = () => {
      initYouTubePlayer();
    };
    const tag = document.createElement("script");
    tag.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(tag);
  }

  function initYouTubePlayer() {
    if (state.ytPlayer) return;
    state.ytPlayer = new window.YT.Player("yt-player", {
      width: "100%",
      height: "100%",
      playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
      events: {
        onReady: () => {
          state.ytReady = true;
          if (state.pendingPlaySong) {
            const s = state.pendingPlaySong;
            state.pendingPlaySong = null;
            loadSongIntoYT(s);
          }
        },
        onStateChange: (ev) => {
          const YTState = window.YT.PlayerState;
          if (ev.data === YTState.PLAYING) {
            state.isPlaying = true;
            updatePlayPauseButtons();
            startPolling();
          } else if (ev.data === YTState.PAUSED) {
            state.isPlaying = false;
            updatePlayPauseButtons();
          } else if (ev.data === YTState.ENDED) {
            state.isPlaying = false;
            updatePlayPauseButtons();
            advanceNext(true);
          }
        },
        onError: (ev) => {
          showToast(`YouTube 無法嵌入播放（代碼 ${ev.data}），可點「YouTube ↗」直接開啟。`);
        }
      }
    });
  }

  function loadSongIntoYT(song) {
    $("yt-placeholder").hidden = true;
    state.autoAdvancedForKey = null;
    if (!state.ytReady || !state.ytPlayer || typeof state.ytPlayer.loadVideoById !== "function") {
      state.pendingPlaySong = song;
      return;
    }
    const opts = { videoId: song.video_id, startSeconds: song.start_sec || 0 };
    state.ytPlayer.loadVideoById(opts);
  }

  function playSingleSong(song) {
    const existingIdx = state.queue.findIndex((q) => q.id === song.id);
    if (existingIdx >= 0) {
      playQueueIndex(existingIdx);
    } else {
      state.queue.push(song);
      playQueueIndex(state.queue.length - 1);
    }
  }

  function playSongList(songs, startIndex = 0) {
    state.queue = songs.slice();
    playQueueIndex(startIndex);
  }

  function playQueueIndex(idx) {
    if (idx < 0 || idx >= state.queue.length) return;
    state.queueIndex = idx;
    const song = state.queue[idx];
    updateNowPlayingUI(song);
    renderQueue();
    if (state.activeTab === "songs") renderSongs();
    loadSongIntoYT(song);
  }

  function updateNowPlayingUI(song) {
    const hasSong = !!song;
    $("btn-mark-end").disabled = !hasSong;
    $("btn-save-manual-end").disabled = !hasSong;
    $("btn-clear-end").disabled = !hasSong || song.end_sec == null;
    $("btn-done-next").disabled = !hasSong;
    $("btn-open-yt").disabled = !hasSong;

    if (!hasSong) {
      $("np-title").textContent = "尚未選擇曲目";
      $("np-sub").textContent = "可從「曲目搜尋」或「場次與作品」點播";
      $("np-range-label").textContent = "--:-- ~ --:--";
      $("np-end-badge").innerHTML = "";
      $("np-current-time").textContent = "0:00";
      $("np-progress-fill").style.width = "0%";
      $("mini-title").textContent = "尚未播放";
      $("mini-sub").textContent = "點擊展開播放器";
      $("manual-end-input").value = "";
      return;
    }

    const v = song._video;
    $("np-title").textContent = song.title;
    $("np-sub").textContent = `${song.original_artist ? song.original_artist + " · " : ""}${v.video_type} · ${formatDate(v.published_at)}`;
    $("np-range-label").textContent = `${formatSec(song.start_sec)} ~ ${song.end_sec != null ? formatSec(song.end_sec) : "未標結束"}`;
    $("np-end-badge").innerHTML = endBadgeHtml(song);
    $("manual-end-input").value = song.end_sec != null ? formatSec(song.end_sec) : "";
    $("mini-title").textContent = song.title;
    $("mini-sub").textContent = `${song.original_artist || v.video_type} · ${formatDate(v.published_at)}`;
  }

  function updatePlayPauseButtons() {
    const icon = state.isPlaying ? "⏸" : "▶";
    $("btn-play-pause").textContent = icon;
    $("btn-mini-play").textContent = icon;
  }

  function startPolling() {
    if (state.pollTimer) return;
    state.pollTimer = setInterval(() => {
      if (!state.ytPlayer || typeof state.ytPlayer.getCurrentTime !== "function") return;
      const song = state.queue[state.queueIndex];
      if (!song) return;
      const cur = state.ytPlayer.getCurrentTime();
      if (typeof cur !== "number" || Number.isNaN(cur)) return;

      $("np-current-time").textContent = formatSec(cur);
      if (song.end_sec != null && song.end_sec > song.start_sec) {
        const pct = Math.max(0, Math.min(100, ((cur - song.start_sec) / (song.end_sec - song.start_sec)) * 100));
        $("np-progress-fill").style.width = pct.toFixed(1) + "%";
        const key = `${state.queueIndex}:${song.id}`;
        if (state.isPlaying && cur >= song.end_sec && state.autoAdvancedForKey !== key) {
          state.autoAdvancedForKey = key;
          advanceNext(true);
        }
      } else {
        $("np-progress-fill").style.width = "0%";
      }
    }, 500);
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function advanceNext(auto = false) {
    if (state.queue.length === 0) return;
    if (auto && state.repeat === "one") {
      playQueueIndex(state.queueIndex);
      return;
    }
    if (state.shuffle && state.queue.length > 1) {
      let nextIdx = state.queueIndex;
      while (nextIdx === state.queueIndex) {
        nextIdx = Math.floor(Math.random() * state.queue.length);
      }
      playQueueIndex(nextIdx);
      return;
    }
    const next = state.queueIndex + 1;
    if (next < state.queue.length) {
      playQueueIndex(next);
    } else if (state.repeat === "all") {
      playQueueIndex(0);
    } else if (auto && state.ytPlayer && typeof state.ytPlayer.pauseVideo === "function") {
      state.ytPlayer.pauseVideo();
      showToast("待播清單已全部播完");
    }
  }

  function advancePrev() {
    if (state.queue.length === 0) return;
    const prev = state.queueIndex - 1;
    if (prev >= 0) playQueueIndex(prev);
    else if (state.repeat === "all") playQueueIndex(state.queue.length - 1);
  }

  function renderQueue() {
    $("queue-title").textContent = `待播清單 (${state.queue.length})`;
    const listEl = $("queue-list");
    if (state.queue.length === 0) {
      listEl.innerHTML = '<p class="empty-state small">待播清單是空的</p>';
      return;
    }
    listEl.innerHTML = state.queue.map((s, idx) => `
      <div class="queue-item${idx === state.queueIndex ? " active" : ""}">
        <div class="queue-item-info" data-action="q-jump" data-q-index="${idx}">
          <div class="queue-item-title">${idx === state.queueIndex ? "▶ " : ""}${escapeHtml(s.title)}</div>
          <div class="queue-item-sub">${escapeHtml(s.original_artist || s._video.video_type)} · ${formatSec(s.start_sec)} ~ ${s.end_sec != null ? formatSec(s.end_sec) : "未標"}${endBadgeHtml(s)}</div>
        </div>
        <div class="queue-item-btns">
          <button type="button" class="btn btn-ghost btn-xs" data-action="q-up" data-q-index="${idx}" ${idx === 0 ? "disabled" : ""} title="上移">↑</button>
          <button type="button" class="btn btn-ghost btn-xs" data-action="q-down" data-q-index="${idx}" ${idx === state.queue.length - 1 ? "disabled" : ""} title="下移">↓</button>
          <button type="button" class="btn btn-danger btn-xs" data-action="q-remove" data-q-index="${idx}" title="移除">✕</button>
        </div>
      </div>
    `).join("");
  }

  function moveQueueItem(idx, delta) {
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= state.queue.length) return;
    const tmp = state.queue[idx];
    state.queue[idx] = state.queue[target];
    state.queue[target] = tmp;
    if (state.queueIndex === idx) state.queueIndex = target;
    else if (state.queueIndex === target) state.queueIndex = idx;
    renderQueue();
  }

  function removeQueueItem(idx) {
    if (idx < 0 || idx >= state.queue.length) return;
    state.queue.splice(idx, 1);
    if (state.queue.length === 0) {
      state.queueIndex = -1;
      updateNowPlayingUI(null);
    } else if (idx < state.queueIndex) {
      state.queueIndex -= 1;
    } else if (idx === state.queueIndex) {
      state.queueIndex = Math.min(idx, state.queue.length - 1);
      playQueueIndex(state.queueIndex);
      return;
    }
    renderQueue();
  }

  // ---- Mark / Save / Clear End Time ----
  async function persistSongEndSec(song, newEndSec) {
    if (newEndSec != null && newEndSec <= song.start_sec) {
      showToast(`結束時間必須大於開唱時間（${formatSec(song.start_sec)}）`);
      return;
    }
    // Manual save marks the end time as confirmed; clearing restores the short-version flag if applicable.
    const newSource = newEndSec != null ? "manual" : (song.end_sec_source === "short_skipped" ? "short_skipped" : null);
    const { error } = await sb.from("songs").update({ end_sec: newEndSec, end_sec_source: newSource }).eq("id", song.id);
    if (error) {
      showToast("儲存結束時間失敗：" + error.message);
      return false;
    }
    song.end_sec = newEndSec;
    song.end_sec_source = newSource;
    updateStatsBar();
    updateNowPlayingUI(song);
    renderQueue();
    if (state.activeTab === "songs") renderSongs();
    if (state.activeTab === "videos") renderVideos();
    if (state.activeTab === "playlists") renderPlaylistDetail();
    showToast(newEndSec != null ? `已記下結束時間：${formatSec(newEndSec)}` : "已清除結束時間");
    return true;
  }

  // v1.2: 「唱完了・下一首」 — save current playback time as confirmed end, then go to the next queue item.
  let doneNextBusy = false;
  async function markDoneAndNext() {
    const song = state.queue[state.queueIndex];
    if (!song || doneNextBusy) return;
    const idxAtClick = state.queueIndex;
    const cur = state.ytPlayer && typeof state.ytPlayer.getCurrentTime === "function"
      ? Math.floor(state.ytPlayer.getCurrentTime())
      : 0;
    if (cur <= song.start_sec) {
      showToast(`目前秒數（${formatSec(cur)}）尚未超過開唱時間（${formatSec(song.start_sec)}），請播到唱完再按。`);
      return;
    }
    doneNextBusy = true;
    $("btn-done-next").disabled = true;
    try {
      const { error } = await sb.from("songs").update({ end_sec: cur, end_sec_source: "manual" }).eq("id", song.id);
      if (error) {
        showToast("儲存結束時間失敗：" + error.message);
        return;
      }
      song.end_sec = cur;
      song.end_sec_source = "manual";
      updateStatsBar();
      renderQueue();
      if (state.activeTab === "songs") renderSongs();
      if (state.activeTab === "videos") renderVideos();
      if (state.activeTab === "playlists") renderPlaylistDetail();
      showToast(`已記下「${song.title}」結束時間：${formatSec(cur)}`);
      if (state.queueIndex === idxAtClick) {
        const next = idxAtClick + 1;
        if (next < state.queue.length) {
          playQueueIndex(next);
        } else {
          updateNowPlayingUI(song);
          showToast("已是待播清單最後一首");
        }
      }
    } finally {
      doneNextBusy = false;
      $("btn-done-next").disabled = state.queueIndex < 0;
    }
  }

  function bindPlayerEvents() {
    const togglePlay = () => {
      if (!state.ytPlayer || state.queueIndex < 0) return;
      if (state.isPlaying) state.ytPlayer.pauseVideo();
      else state.ytPlayer.playVideo();
    };

    $("btn-play-pause").addEventListener("click", togglePlay);
    $("btn-mini-play").addEventListener("click", togglePlay);
    $("btn-next").addEventListener("click", () => advanceNext(false));
    $("btn-mini-next").addEventListener("click", () => advanceNext(false));
    $("btn-prev").addEventListener("click", advancePrev);

    $("btn-shuffle").addEventListener("click", () => {
      state.shuffle = !state.shuffle;
      $("btn-shuffle").classList.toggle("is-active", state.shuffle);
      $("btn-shuffle").title = state.shuffle ? "隨機播放：開" : "隨機播放：關";
      showToast(state.shuffle ? "隨機播放：開" : "隨機播放：關");
    });

    $("btn-repeat").addEventListener("click", () => {
      const order = ["off", "all", "one"];
      state.repeat = order[(order.indexOf(state.repeat) + 1) % order.length];
      const btn = $("btn-repeat");
      btn.classList.toggle("is-active", state.repeat !== "off");
      btn.textContent = state.repeat === "one" ? "🔂" : "🔁";
      const label = state.repeat === "off" ? "循環：關" : state.repeat === "all" ? "循環：整份清單" : "循環：單曲重複";
      btn.title = label;
      showToast(label);
    });

    $("btn-done-next").addEventListener("click", () => markDoneAndNext());

    $("btn-mark-end").addEventListener("click", async () => {
      const song = state.queue[state.queueIndex];
      if (!song) return;
      const cur = state.ytPlayer && typeof state.ytPlayer.getCurrentTime === "function"
        ? Math.floor(state.ytPlayer.getCurrentTime())
        : 0;
      if (cur <= song.start_sec) {
        showToast(`目前秒數（${formatSec(cur)}）尚未超過開唱時間（${formatSec(song.start_sec)}），可播到唱完再按，或直接手動輸入秒數。`);
        return;
      }
      await persistSongEndSec(song, cur);
    });

    $("btn-save-manual-end").addEventListener("click", async () => {
      const song = state.queue[state.queueIndex];
      if (!song) return;
      const sec = parseTimeInput($("manual-end-input").value);
      if (sec == null) {
        showToast("時間格式錯誤，請輸入 mm:ss 或 hh:mm:ss（例如 14:32）");
        return;
      }
      await persistSongEndSec(song, sec);
    });

    $("btn-clear-end").addEventListener("click", async () => {
      const song = state.queue[state.queueIndex];
      if (!song) return;
      await persistSongEndSec(song, null);
    });

    $("btn-clear-queue").addEventListener("click", () => {
      state.queue = [];
      state.queueIndex = -1;
      updateNowPlayingUI(null);
      renderQueue();
      showToast("已清空待播清單");
    });

    $("btn-open-yt").addEventListener("click", () => {
      const song = state.queue[state.queueIndex];
      if (!song) return;
      window.open(`https://www.youtube.com/watch?v=${encodeURIComponent(song.video_id)}&t=${song.start_sec || 0}s`, "_blank", "noopener,noreferrer");
    });

    // Mobile drawer expand / collapse
    $("btn-expand-player").addEventListener("click", () => {
      $("player-panel").classList.add("expanded");
    });
    $("btn-collapse-player").addEventListener("click", () => {
      $("player-panel").classList.remove("expanded");
    });
  }


  // ---- Song edit modal (v1.1) ----
  let editingSongId = null;

  function parseAliasesInput(text) {
    const seen = new Set();
    const out = [];
    for (const raw of String(text || "").split(/[,，\n\r]+/)) {
      const v = raw.trim();
      if (!v) continue;
      const key = v.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(v.slice(0, 200));
    }
    return out.slice(0, 60);
  }

  function openEditSongModal(songId) {
    const s = state.songsById.get(songId);
    if (!s) return;
    editingSongId = songId;
    const v = s._video || {};
    $("edit-song-context").textContent = `${formatDate(v.published_at)} · ${v.title || ""}`;
    $("edit-song-title").value = s.title || "";
    $("edit-song-artist").value = s.original_artist || "";
    $("edit-song-aliases").value = (Array.isArray(s.aliases) ? s.aliases : []).join("\n");
    $("edit-song-msg").hidden = true;
    $("edit-song-modal").hidden = false;
    setTimeout(() => $("edit-song-title").focus(), 0);
  }

  function closeEditSongModal() {
    $("edit-song-modal").hidden = true;
    editingSongId = null;
  }

  function rerenderAfterSongEdit(song) {
    renderQueue();
    if (state.queueIndex >= 0 && state.queue[state.queueIndex] && state.queue[state.queueIndex].id === song.id) {
      updateNowPlayingUI(song);
    }
    renderSongs();
    renderVideos();
    renderPlaylistDetail();
  }

  function bindEditSongEvents() {
    $("btn-cancel-edit-song").addEventListener("click", closeEditSongModal);
    $("edit-song-modal").addEventListener("click", (e) => {
      if (e.target === $("edit-song-modal")) closeEditSongModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !$("edit-song-modal").hidden) closeEditSongModal();
    });
    $("edit-song-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const s = editingSongId ? state.songsById.get(editingSongId) : null;
      if (!s) return;
      const msg = $("edit-song-msg");
      const title = $("edit-song-title").value.trim();
      const artistRaw = $("edit-song-artist").value.trim();
      const aliases = parseAliasesInput($("edit-song-aliases").value);
      if (!title) {
        msg.textContent = "歌名不可空白。";
        msg.hidden = false;
        return;
      }
      const saveBtn = $("btn-save-edit-song");
      saveBtn.disabled = true;
      const payload = { title, original_artist: artistRaw || null, aliases };
      const { data, error } = await sb.from("songs").update(payload).eq("id", s.id).select("id,title,original_artist,aliases");
      saveBtn.disabled = false;
      if (error || !data || data.length === 0) {
        msg.textContent = "儲存失敗：" + (error ? error.message : "沒有更新任何資料，請確認登入帳號");
        msg.hidden = false;
        return;
      }
      s.title = data[0].title;
      s.original_artist = data[0].original_artist;
      s.aliases = data[0].aliases || [];
      buildSongSearchIndex(s);
      closeEditSongModal();
      rerenderAfterSongEdit(s);
      showToast("已儲存曲目修改");
    });
  }

  // ---- Boot ----
  function init() {
    initTheme();
    bindAuthEvents();
    bindTabEvents();
    bindSongEvents();
    bindVideoEvents();
    bindPlaylistEvents();
    bindPlayerEvents();
    bindDelegatedClicks();
    bindEditSongEvents();

    sb.auth.onAuthStateChange((event, session) => {
      handleAuthSession(session, event);
    });

    sb.auth.getSession().then(({ data }) => {
      handleAuthSession(data.session, "INITIAL_SESSION");
    });
  }

  init();
})();
