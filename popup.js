(() => {
  const KEYS = {
    FAVORITE_IDS: 'ql_favorite_playlist_ids',
    ENABLED: 'ql_enabled',
    HIDE_SHORTS: 'ql_hide_shorts',
    HIDE_LIVESTREAMS: 'ql_hide_livestreams',
    DISMISSED_IDS: 'ql_dismissed_video_ids'
  };

  const toggleEl = document.getElementById('toggle-enabled');
  const hideShortsEl = document.getElementById('toggle-hide-shorts');
  const hideLiveEl = document.getElementById('toggle-hide-live');
  const favCountEl = document.getElementById('fav-count');
  const restoreBtn = document.getElementById('restore-btn');
  const openHomeBtn = document.getElementById('open-home-btn');
  const manageFavsBtn = document.getElementById('manage-favs-btn');

  function loadState() {
    chrome.storage.sync.get(
      [KEYS.ENABLED, KEYS.FAVORITE_IDS, KEYS.HIDE_SHORTS, KEYS.HIDE_LIVESTREAMS],
      (syncRes) => {
        chrome.storage.local.get(
          [KEYS.FAVORITE_IDS, KEYS.HIDE_SHORTS, KEYS.HIDE_LIVESTREAMS, KEYS.DISMISSED_IDS],
          (localRes) => {
            const enabled = syncRes[KEYS.ENABLED] !== false;
            const favs = Array.isArray(syncRes[KEYS.FAVORITE_IDS])
              ? syncRes[KEYS.FAVORITE_IDS]
              : Array.isArray(localRes[KEYS.FAVORITE_IDS])
              ? localRes[KEYS.FAVORITE_IDS]
              : [];
            const hideShorts = Boolean(
              syncRes[KEYS.HIDE_SHORTS] ?? localRes[KEYS.HIDE_SHORTS] ?? false
            );
            const hideLive = Boolean(
              syncRes[KEYS.HIDE_LIVESTREAMS] ?? localRes[KEYS.HIDE_LIVESTREAMS] ?? false
            );
            const dismissed = Array.isArray(localRes[KEYS.DISMISSED_IDS])
              ? localRes[KEYS.DISMISSED_IDS]
              : [];

            toggleEl.checked = enabled;
            hideShortsEl.checked = hideShorts;
            hideLiveEl.checked = hideLive;
            favCountEl.textContent = String(favs.length);

            if (dismissed.length > 0) {
              restoreBtn.textContent = `Restore ${dismissed.length}`;
              restoreBtn.disabled = false;
            } else {
              restoreBtn.textContent = 'None';
              restoreBtn.disabled = true;
            }
          }
        );
      }
    );
  }

  toggleEl.addEventListener('change', () => {
    chrome.storage.sync.set({ [KEYS.ENABLED]: toggleEl.checked });
  });

  hideShortsEl.addEventListener('change', () => {
    const val = hideShortsEl.checked;
    chrome.storage.sync.set({ [KEYS.HIDE_SHORTS]: val });
    chrome.storage.local.set({ [KEYS.HIDE_SHORTS]: val });
  });

  hideLiveEl.addEventListener('change', () => {
    const val = hideLiveEl.checked;
    chrome.storage.sync.set({ [KEYS.HIDE_LIVESTREAMS]: val });
    chrome.storage.local.set({ [KEYS.HIDE_LIVESTREAMS]: val });
  });

  restoreBtn.addEventListener('click', () => {
    chrome.storage.local.set({ [KEYS.DISMISSED_IDS]: [] }, () => {
      restoreBtn.textContent = 'None';
      restoreBtn.disabled = true;
    });
  });

  function navigateToYouTubeHome(openManageModal) {
    const targetUrl = openManageModal
      ? 'https://www.youtube.com/#quicklists-manage'
      : 'https://www.youtube.com/';

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      const isYoutubeHome =
        tab &&
        typeof tab.url === 'string' &&
        /^https:\/\/www\.youtube\.com\/(?:\?.*|#.*)?$/.test(tab.url);

      if (isYoutubeHome && openManageModal) {
        chrome.tabs.sendMessage(tab.id, { type: 'QL_OPEN_FAVORITES_MODAL' }, () => {
          if (chrome.runtime.lastError) {
            chrome.tabs.update(tab.id, { url: targetUrl });
          }
          window.close();
        });
        return;
      }

      if (tab && typeof tab.url === 'string' && tab.url.startsWith('https://www.youtube.com/')) {
        chrome.tabs.update(tab.id, { url: targetUrl }, () => window.close());
      } else {
        chrome.tabs.create({ url: targetUrl }, () => window.close());
      }
    });
  }

  openHomeBtn.addEventListener('click', () => navigateToYouTubeHome(false));
  manageFavsBtn.addEventListener('click', () => navigateToYouTubeHome(true));

  loadState();
})();