(() => {
  const CHANNEL = 'QUICKLISTS_BRIDGE_V1';
  const STORAGE_KEYS = {
    FAVORITE_IDS: 'ql_favorite_playlist_ids',
    ENABLED: 'ql_enabled',
    FILTER_MODE: 'ql_filter_mode',
    HIDE_SHORTS: 'ql_hide_shorts',
    HIDE_LIVESTREAMS: 'ql_hide_livestreams',
    DISMISSED_IDS: 'ql_dismissed_video_ids',
    CACHE: 'ql_dashboard_cache_v1'
  };

  let requestSeq = 1;
  const pending = new Map();

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.channel !== CHANNEL || msg.direction !== 'TO_ISOLATED') return;
    if (!msg.id) return;

    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timer);

    if (msg.ok) {
      entry.resolve(msg.data);
    } else {
      const err = new Error(msg.error || 'Request failed');
      err.code = msg.code || 'ERROR';
      entry.reject(err);
    }
  });

  function callMain(type, payload = {}, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const id = `ql_${Date.now()}_${requestSeq++}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        const err = new Error('Timed out waiting for YouTube response.');
        err.code = 'TIMEOUT';
        reject(err);
      }, timeoutMs);

      pending.set(id, { resolve, reject, timer });
      window.postMessage(
        {
          channel: CHANNEL,
          direction: 'TO_MAIN',
          id,
          type,
          payload
        },
        '*'
      );
    });
  }

  function storageGet(area, keys) {
    return new Promise((resolve) => {
      try {
        chrome.storage[area].get(keys, (res) => {
          if (chrome.runtime.lastError) resolve({});
          else resolve(res || {});
        });
      } catch (_) {
        resolve({});
      }
    });
  }

  function storageSet(area, data) {
    return new Promise((resolve) => {
      try {
        chrome.storage[area].set(data, () => resolve());
      } catch (_) {
        resolve();
      }
    });
  }

  async function loadSettings() {
    const syncKeys = [
      STORAGE_KEYS.FAVORITE_IDS,
      STORAGE_KEYS.ENABLED,
      STORAGE_KEYS.FILTER_MODE,
      STORAGE_KEYS.HIDE_SHORTS,
      STORAGE_KEYS.HIDE_LIVESTREAMS
    ];
    const localKeys = [
      STORAGE_KEYS.FAVORITE_IDS,
      STORAGE_KEYS.HIDE_SHORTS,
      STORAGE_KEYS.HIDE_LIVESTREAMS,
      STORAGE_KEYS.DISMISSED_IDS
    ];
    const [syncData, localData] = await Promise.all([
      storageGet('sync', syncKeys),
      storageGet('local', localKeys)
    ]);

    const favoriteIds = Array.isArray(syncData[STORAGE_KEYS.FAVORITE_IDS])
      ? syncData[STORAGE_KEYS.FAVORITE_IDS]
      : Array.isArray(localData[STORAGE_KEYS.FAVORITE_IDS])
      ? localData[STORAGE_KEYS.FAVORITE_IDS]
      : [];

    const enabled = syncData[STORAGE_KEYS.ENABLED] !== false;
    const filterMode = syncData[STORAGE_KEYS.FILTER_MODE] || 'all';
    const hideShorts = Boolean(
      syncData[STORAGE_KEYS.HIDE_SHORTS] ?? localData[STORAGE_KEYS.HIDE_SHORTS] ?? false
    );
    const hideLivestreams = Boolean(
      syncData[STORAGE_KEYS.HIDE_LIVESTREAMS] ?? localData[STORAGE_KEYS.HIDE_LIVESTREAMS] ?? false
    );
    const dismissedVideoIds = Array.isArray(localData[STORAGE_KEYS.DISMISSED_IDS])
      ? localData[STORAGE_KEYS.DISMISSED_IDS]
      : [];

    return {
      favoriteIds,
      enabled,
      filterMode,
      hideShorts,
      hideLivestreams,
      dismissedVideoIds
    };
  }

  async function loadCache() {
    const res = await storageGet('local', [STORAGE_KEYS.CACHE]);
    const cache = res[STORAGE_KEYS.CACHE];
    if (!cache || typeof cache !== 'object') return null;
    return cache;
  }

  async function saveCache({ playlists, notifications, nextCtoken, membershipMap }) {
    const membershipObj = {};
    if (membershipMap instanceof Map) {
      for (const [vid, set] of membershipMap.entries()) {
        if (set && set.size > 0) membershipObj[vid] = Array.from(set);
      }
    }
    const payload = {
      playlists: Array.isArray(playlists) ? playlists.slice(0, 120) : [],
      notifications: Array.isArray(notifications) ? notifications.slice(0, 60) : [],
      nextCtoken: nextCtoken || null,
      membership: membershipObj,
      savedAt: Date.now()
    };
    await storageSet('local', { [STORAGE_KEYS.CACHE]: payload });
  }

  async function saveFavoriteIds(ids) {
    const clean = Array.from(new Set(ids)).filter(Boolean);
    await Promise.all([
      storageSet('sync', { [STORAGE_KEYS.FAVORITE_IDS]: clean }),
      storageSet('local', { [STORAGE_KEYS.FAVORITE_IDS]: clean })
    ]);
    return clean;
  }

  async function saveFilterMode(mode) {
    await storageSet('sync', { [STORAGE_KEYS.FILTER_MODE]: mode });
  }

  async function saveHideShorts(value) {
    const flag = Boolean(value);
    await Promise.all([
      storageSet('sync', { [STORAGE_KEYS.HIDE_SHORTS]: flag }),
      storageSet('local', { [STORAGE_KEYS.HIDE_SHORTS]: flag })
    ]);
  }

  async function saveHideLivestreams(value) {
    const flag = Boolean(value);
    await Promise.all([
      storageSet('sync', { [STORAGE_KEYS.HIDE_LIVESTREAMS]: flag }),
      storageSet('local', { [STORAGE_KEYS.HIDE_LIVESTREAMS]: flag })
    ]);
  }

  async function saveDismissedVideoIds(ids) {
    const trimmed = Array.from(new Set(ids)).slice(-300);
    await storageSet('local', { [STORAGE_KEYS.DISMISSED_IDS]: trimmed });
    return trimmed;
  }

  let homeClassEnabled = true;

  function isHomePath() {
    const p = window.location.pathname;
    return p === '/' || p === '';
  }

  function syncHomeActiveClass() {
    if (!document.documentElement) return;
    document.documentElement.classList.toggle('ql-home-active', homeClassEnabled && isHomePath());
  }

  syncHomeActiveClass();

  storageGet('sync', [STORAGE_KEYS.ENABLED]).then((res) => {
    homeClassEnabled = res[STORAGE_KEYS.ENABLED] !== false;
    syncHomeActiveClass();
  });

  if (chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'sync' && changes[STORAGE_KEYS.ENABLED]) {
        homeClassEnabled = changes[STORAGE_KEYS.ENABLED].newValue !== false;
        syncHomeActiveClass();
      }
    });
  }

  window.addEventListener('yt-navigate-start', () => setTimeout(syncHomeActiveClass, 0));
  window.addEventListener('yt-navigate-finish', syncHomeActiveClass);
  window.addEventListener('popstate', () => setTimeout(syncHomeActiveClass, 40));
  document.addEventListener('DOMContentLoaded', syncHomeActiveClass);

  window.QuickListsAPI = {
    STORAGE_KEYS,
    getPlaylists: (refresh = false) => callMain('GET_PLAYLISTS', { refresh }),
    getNotifications: (ctoken = null, refresh = false) =>
      callMain('GET_NOTIFICATIONS', { ctoken, refresh }),
    getPlaylistDetails: (playlistIds) => callMain('GET_PLAYLIST_DETAILS', { playlistIds }),
    checkVideoMembership: (videoIds) => callMain('CHECK_VIDEO_MEMBERSHIP', { videoIds }),
    addVideoToPlaylist: (playlistId, videoId) =>
      callMain('EDIT_PLAYLIST', { playlistId, videoId, action: 'add' }),
    removeVideoFromPlaylist: (playlistId, videoId) =>
      callMain('EDIT_PLAYLIST', { playlistId, videoId, action: 'remove' }),
    loadSettings,
    loadCache,
    saveCache,
    saveFavoriteIds,
    saveFilterMode,
    saveHideShorts,
    saveHideLivestreams,
    saveDismissedVideoIds
  };
})();