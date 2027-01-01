(() => {
  if (window.__QUICKLISTS_CONTENT_INSTALLED__) return;
  const API = window.QuickListsAPI;
  const R = window.QuickListsRender;
  if (!API || !R) return;
  window.__QUICKLISTS_CONTENT_INSTALLED__ = true;

  const HOST_ID = 'quicklists-root';
  const BRIDGE_CHANNEL = 'QUICKLISTS_BRIDGE_V1';
  const FAST_RETRY_DELAYS_MS = [150, 350, 750, 1400, 2500];
  const SLOW_RETRY_DELAY_MS = 5000;
  const MAX_TOTAL_RETRY_ATTEMPTS = 24;
  const SILENT_REFRESH_COOLDOWN_MS = 12000;

  const state = {
    enabled: true,
    settingsLoaded: false,
    loading: false,
    loadingMore: false,
    playlistsLoaded: false,
    notificationsLoaded: false,
    notifRetrying: false,
    error: null,
    notifError: null,
    playlists: [],
    favoriteIds: [],
    notifications: [],
    nextCtoken: null,
    filterMode: 'all',
    hideShorts: false,
    hideLivestreams: false,
    dismissedIds: new Set(),
    membershipByVideo: new Map(),
    justAddedByVideo: new Map(),
    busyKeys: new Set(),
    hasLargeFavorite: false,
    checkedMembershipVideos: new Set(),
    modalOpen: false,
    modalSearch: '',
    modalDraftIds: [],
    toastTimer: null
  };

  let hostEl = null;
  let shadowRoot = null;
  let appEl = null;
  let modalLayerEl = null;
  let toastEl = null;
  let loadPromise = null;
  let mountObserver = null;
  let mountRetryTimer = null;
  let saveCacheTimer = null;
  let notifRetryTimer = null;
  let notifRetryAttempt = 0;
  let notifRetryInFlight = false;
  let notifSilentRefreshInFlight = false;
  let notifAuthBlocked = false;
  let initialFetchStarted = false;
  let hasFreshNotifsThisSession = false;
  let lastNotifSyncAt = 0;

  function isHomePage() {
    const p = window.location.pathname;
    return p === '/' || p === '';
  }

  function renderApp() {
    R.renderApp(appEl, state);
  }

  function renderModal() {
    R.renderModal(modalLayerEl, state);
  }

  function updateModalListOnly() {
    R.updateModalListOnly(modalLayerEl, state);
  }

  function scheduleCacheSave() {
    if (saveCacheTimer) clearTimeout(saveCacheTimer);
    saveCacheTimer = setTimeout(() => {
      saveCacheTimer = null;
      if (!state.playlists.length && !state.notifications.length) return;
      API.saveCache({
        playlists: state.playlists,
        notifications: state.notifications,
        nextCtoken: state.nextCtoken,
        membershipMap: state.membershipByVideo
      });
    }, 350);
  }

  function showToast(message, isError = false) {
    if (state.toastTimer) clearTimeout(state.toastTimer);
    if (toastEl) {
      toastEl.textContent = message;
      toastEl.className = `ql-toast ql-toast--visible${isError ? ' ql-toast--error' : ''}`;
    }
    state.toastTimer = setTimeout(() => {
      if (toastEl) toastEl.classList.remove('ql-toast--visible');
    }, 2400);
  }

  function stopNotifRetry(resetAttempts = true) {
    if (notifRetryTimer) {
      clearTimeout(notifRetryTimer);
      notifRetryTimer = null;
    }
    if (resetAttempts) notifRetryAttempt = 0;
    if (state.notifRetrying) state.notifRetrying = false;
  }

  function scheduleNotifRetry(immediate = false) {
    if (notifRetryTimer || notifRetryInFlight) return;
    if (!state.enabled || !isHomePage() || notifAuthBlocked) return;
    if (state.notifications.length > 0) {
      stopNotifRetry(true);
      return;
    }
    if (document.hidden) return;
    if (notifRetryAttempt >= MAX_TOTAL_RETRY_ATTEMPTS) {
      if (state.notifRetrying) {
        state.notifRetrying = false;
        renderApp();
      }
      return;
    }

    const inFastPhase = notifRetryAttempt < FAST_RETRY_DELAYS_MS.length;
    const delay = immediate
      ? 60
      : inFastPhase
      ? FAST_RETRY_DELAYS_MS[notifRetryAttempt]
      : SLOW_RETRY_DELAY_MS;

    if (state.notifRetrying !== inFastPhase) {
      state.notifRetrying = inFastPhase;
      renderApp();
    }

    notifRetryTimer = setTimeout(() => {
      notifRetryTimer = null;
      runNotifRetryAttempt();
    }, delay);
  }

  async function runNotifRetryAttempt() {
    if (notifRetryInFlight) return;
    if (!state.enabled || !isHomePage() || notifAuthBlocked) {
      stopNotifRetry(false);
      return;
    }
    if (state.notifications.length > 0) {
      stopNotifRetry(true);
      return;
    }
    if (document.hidden) return;

    notifRetryInFlight = true;
    notifRetryAttempt += 1;

    try {
      const res = await API.getNotifications(null, true);
      const items = Array.isArray(res?.notifications) ? res.notifications : [];
      if (items.length > 0) {
        await mergeIncomingNotifications(items, res.nextCtoken || null, 'prepend');
        return;
      }
      state.notificationsLoaded = true;
    } catch (err) {
      state.notificationsLoaded = true;
      if (err?.code === 'NOT_LOGGED_IN' || err?.code === 'AUTH_ERROR') {
        notifAuthBlocked = true;
        stopNotifRetry(true);
        state.error = { code: err.code, message: err.message };
        renderApp();
        return;
      }
      state.notifError = err?.message || 'Unable to load notifications.';
    } finally {
      notifRetryInFlight = false;
    }

    if (state.notifications.length === 0) {
      if (notifRetryAttempt >= FAST_RETRY_DELAYS_MS.length && state.notifRetrying) {
        state.notifRetrying = false;
        renderApp();
      }
      scheduleNotifRetry(false);
    }
  }

  async function refreshNotificationsSilently(usePrefetch = true) {
    if (notifSilentRefreshInFlight || loadPromise || notifAuthBlocked) return;
    if (!state.enabled || !isHomePage() || document.hidden) return;
    if (Date.now() - lastNotifSyncAt < SILENT_REFRESH_COOLDOWN_MS) return;

    notifSilentRefreshInFlight = true;
    try {
      const res = await API.getNotifications(null, !usePrefetch);
      const items = Array.isArray(res?.notifications) ? res.notifications : [];
      if (items.length > 0) {
        await mergeIncomingNotifications(items, res.nextCtoken || null, 'prepend');
      }
    } catch (err) {
      if (err?.code === 'NOT_LOGGED_IN' || err?.code === 'AUTH_ERROR') {
        notifAuthBlocked = true;
      }
    } finally {
      notifSilentRefreshInFlight = false;
    }
  }

  function watchForPageManager() {
    if (mountObserver || !document.documentElement) return;
    mountObserver = new MutationObserver(() => {
      const pm = document.querySelector('ytd-page-manager#page-manager, ytd-page-manager');
      if (pm) {
        mountObserver.disconnect();
        mountObserver = null;
        syncRouteState();
      }
    });
    mountObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  function ensureHostMounted() {
    const pageManager =
      document.querySelector('ytd-page-manager#page-manager') ||
      document.querySelector('ytd-page-manager');

    if (!pageManager) {
      watchForPageManager();
      if (!mountRetryTimer) {
        mountRetryTimer = setTimeout(() => {
          mountRetryTimer = null;
          syncRouteState();
        }, 50);
      }
      return false;
    }

    if (mountObserver) {
      mountObserver.disconnect();
      mountObserver = null;
    }

    if (!hostEl) {
      hostEl = document.createElement('div');
      hostEl.id = HOST_ID;
      hostEl.style.display = 'none';
      hostEl.style.width = '100%';
      hostEl.style.position = 'relative';
      hostEl.style.zIndex = '1';

      shadowRoot = hostEl.attachShadow({ mode: 'open' });
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = chrome.runtime.getURL('src/styles.css');
      shadowRoot.appendChild(link);

      appEl = document.createElement('div');
      appEl.className = 'ql-shell';
      shadowRoot.appendChild(appEl);

      modalLayerEl = document.createElement('div');
      shadowRoot.appendChild(modalLayerEl);

      toastEl = document.createElement('div');
      toastEl.className = 'ql-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      shadowRoot.appendChild(toastEl);

      bindShadowEvents();
    }

    if (hostEl.parentElement !== pageManager) {
      pageManager.prepend(hostEl);
    }

    return true;
  }

  function openFavoritesModal() {
    state.modalOpen = true;
    state.modalSearch = '';
    const validIds = new Set(state.playlists.map((p) => p.id));
    state.modalDraftIds = state.favoriteIds.filter((id) => validIds.has(id));
    renderModal();
  }

  function closeFavoritesModal() {
    state.modalOpen = false;
    state.modalSearch = '';
    renderModal();
  }

  async function saveFavoritesModal() {
    const previousSet = new Set(state.favoriteIds);
    const saved = await API.saveFavoriteIds(state.modalDraftIds);
    state.favoriteIds = saved;
    closeFavoritesModal();
    renderApp();

    const newlyAdded = saved.filter((id) => !previousSet.has(id));
    if (newlyAdded.length > 0) {
      await hydrateFavoriteDetails(newlyAdded);
      if (state.hasLargeFavorite) {
        await verifyMembershipForVideos(state.notifications.map((n) => n.videoId), true);
      }
      renderApp();
      scheduleCacheSave();
    }
    showToast(`Saved ${saved.length} favorite ${saved.length === 1 ? 'playlist' : 'playlists'}`);
  }

  async function hydrateFavoriteDetails(playlistIds) {
    if (!playlistIds.length) return;
    const { details } = await API.getPlaylistDetails(playlistIds);
    const byId = new Map(state.playlists.map((p) => [p.id, p]));

    for (const plId of playlistIds) {
      const info = details && details[plId];
      if (!info) continue;

      const pl = byId.get(plId);
      if (pl) {
        if (!pl.thumbnail && info.thumbnail) pl.thumbnail = info.thumbnail;
        if (typeof info.videoCount === 'number') pl.videoCount = info.videoCount;
      }
      if (info.hasContinuation) state.hasLargeFavorite = true;
      for (const vid of info.videoIds || []) R.getVideoMembershipSet(state, vid).add(plId);
    }
  }

  async function verifyMembershipForVideos(videoIds, force = false) {
    const targets = force
      ? videoIds
      : videoIds.filter((id) => !state.checkedMembershipVideos.has(id));
    if (!targets.length || !state.favoriteIds.length) return;

    const { membership } = await API.checkVideoMembership(targets);
    for (const vid of targets) {
      state.checkedMembershipVideos.add(vid);
      const matched = membership && membership[vid];
      if (Array.isArray(matched)) {
        const set = R.getVideoMembershipSet(state, vid);
        for (const plId of matched) set.add(plId);
      }
    }
  }

  async function toggleVideoInPlaylist(videoId, playlistId) {
    const key = `${videoId}::${playlistId}`;
    if (state.busyKeys.has(key)) return;

    const memberSet = R.getVideoMembershipSet(state, videoId);
    const justAddedSet = R.getVideoJustAddedSet(state, videoId);
    const pl = state.playlists.find((p) => p.id === playlistId);
    const plName = pl ? pl.title : 'playlist';
    const isRemoving = memberSet.has(playlistId);

    state.busyKeys.add(key);
    renderApp();

    try {
      if (isRemoving) {
        await API.removeVideoFromPlaylist(playlistId, videoId);
        memberSet.delete(playlistId);
        justAddedSet.delete(playlistId);
        if (pl && typeof pl.videoCount === 'number' && pl.videoCount > 0) pl.videoCount -= 1;
        showToast(`Removed from ${plName}`);
      } else {
        await API.addVideoToPlaylist(playlistId, videoId);
        memberSet.add(playlistId);
        justAddedSet.add(playlistId);
        if (pl && typeof pl.videoCount === 'number') pl.videoCount += 1;
        showToast(`Added to ${plName}`);
      }
      scheduleCacheSave();
    } catch (err) {
      showToast(err?.message || 'Could not update playlist', true);
    } finally {
      state.busyKeys.delete(key);
      renderApp();
    }
  }

  async function dismissVideo(videoId) {
    state.dismissedIds.add(videoId);
    renderApp();
    await API.saveDismissedVideoIds(Array.from(state.dismissedIds));
  }

  async function restoreDismissed() {
    state.dismissedIds.clear();
    renderApp();
    await API.saveDismissedVideoIds([]);
    showToast('Restored hidden videos');
  }

  function notificationsDiffer(prevList, nextList) {
    if (prevList.length !== nextList.length) return true;
    for (let i = 0; i < nextList.length; i++) {
      const a = prevList[i];
      const b = nextList[i];
      if (!a || !b) return true;
      if (a.videoId !== b.videoId || a.isUnread !== b.isUnread || a.sentTimeText !== b.sentTimeText || a.title !== b.title) {
        return true;
      }
    }
    return false;
  }

  async function mergeIncomingNotifications(items, nextCtoken, mode = 'append') {
    if (!Array.isArray(items) || items.length === 0) {
      if (nextCtoken && !state.nextCtoken) {
        state.nextCtoken = nextCtoken;
        renderApp();
      }
      return;
    }

    const prevNotifications = state.notifications;
    const prevIds = new Set(prevNotifications.map((n) => n.videoId));
    let added = [];
    let changed = false;

    if (mode === 'prepend') {
      const freshList = [];
      const freshIds = new Set();
      for (const item of items) {
        if (item && item.videoId && !freshIds.has(item.videoId)) {
          freshIds.add(item.videoId);
          freshList.push(item);
          if (!prevIds.has(item.videoId)) added.push(item.videoId);
        }
      }

      if (freshList.length > 0) {
        const nextList = !hasFreshNotifsThisSession
          ? freshList
          : [...freshList, ...prevNotifications.filter((n) => n && n.videoId && !freshIds.has(n.videoId))].slice(0, 150);

        changed = notificationsDiffer(prevNotifications, nextList) || !state.notificationsLoaded || Boolean(state.notifError);
        state.notifications = nextList;
        if (!hasFreshNotifsThisSession) {
          state.nextCtoken = nextCtoken || null;
          added = freshList.map((n) => n.videoId);
        } else if (nextCtoken && (!state.nextCtoken || nextList.length === freshList.length)) {
          state.nextCtoken = nextCtoken;
        }
        hasFreshNotifsThisSession = true;
        lastNotifSyncAt = Date.now();
      }
    } else {
      for (const item of items) {
        if (item && item.videoId && !prevIds.has(item.videoId)) {
          prevIds.add(item.videoId);
          state.notifications.push(item);
          added.push(item.videoId);
          changed = true;
        }
      }
      if (nextCtoken && nextCtoken !== state.nextCtoken) {
        state.nextCtoken = nextCtoken;
        changed = true;
      }
    }

    if (state.notifications.length > 0) {
      stopNotifRetry(true);
      state.notificationsLoaded = true;
      state.notifError = null;
    }

    if (changed) {
      renderApp();
      scheduleCacheSave();
    }

    if (added.length > 0 && state.hasLargeFavorite && state.favoriteIds.length > 0) {
      await verifyMembershipForVideos(added);
      renderApp();
      scheduleCacheSave();
    }
  }

  async function loadMoreNotifications() {
    if (!state.nextCtoken || state.loadingMore) return;
    state.loadingMore = true;
    renderApp();

    try {
      const res = await API.getNotifications(state.nextCtoken, true);
      state.nextCtoken = res.nextCtoken || null;
      await mergeIncomingNotifications(res.notifications || [], res.nextCtoken || null, 'append');
    } catch (err) {
      showToast(err?.message || 'Could not load older notifications', true);
    } finally {
      state.loadingMore = false;
      renderApp();
    }
  }

  function applyCachedSnapshot(cache) {
    if (!cache) return;
    if (Array.isArray(cache.playlists) && cache.playlists.length > 0 && state.playlists.length === 0) {
      state.playlists = cache.playlists;
      state.playlistsLoaded = true;
    }
    if (Array.isArray(cache.notifications) && cache.notifications.length > 0 && state.notifications.length === 0) {
      state.notifications = cache.notifications;
      state.nextCtoken = cache.nextCtoken || null;
      state.notificationsLoaded = true;
    }
    if (cache.membership && typeof cache.membership === 'object') {
      for (const [vid, list] of Object.entries(cache.membership)) {
        if (Array.isArray(list)) {
          const set = R.getVideoMembershipSet(state, vid);
          for (const plId of list) set.add(plId);
        }
      }
    }
  }

  async function loadDashboardData(isRefresh = false) {
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
      stopNotifRetry(true);
      notifAuthBlocked = false;
      state.loading = true;
      state.error = null;
      state.notifError = null;
      if (isRefresh) {
        hasFreshNotifsThisSession = false;
        state.hasLargeFavorite = false;
        state.checkedMembershipVideos.clear();
      }
      renderApp();

      const notifTask = API.getNotifications(null, isRefresh)
        .then(async (notifRes) => {
          const incoming = Array.isArray(notifRes?.notifications) ? notifRes.notifications : [];
          if (incoming.length > 0) {
            await mergeIncomingNotifications(incoming, notifRes.nextCtoken || null, 'prepend');
          } else {
            state.notificationsLoaded = true;
            if (state.notifications.length === 0) {
              scheduleNotifRetry(false);
            }
            renderApp();
          }
        })
        .catch((err) => {
          state.notificationsLoaded = true;
          if (err?.code === 'NOT_LOGGED_IN' || err?.code === 'AUTH_ERROR') {
            notifAuthBlocked = true;
            stopNotifRetry(true);
            state.error = { code: err.code, message: err.message };
          } else {
            state.notifError = err?.message || 'Unable to load notifications.';
            if (state.notifications.length === 0) {
              scheduleNotifRetry(false);
            }
          }
          renderApp();
        });

      const playlistTask = API.getPlaylists(isRefresh)
        .then(async (plRes) => {
          const prevById = new Map(state.playlists.map((p) => [p.id, p]));
          state.playlists = (plRes.playlists || []).map((pl) => {
            const prev = prevById.get(pl.id);
            if (prev) {
              if (!pl.thumbnail && prev.thumbnail) pl.thumbnail = prev.thumbnail;
              if (pl.videoCount === null && typeof prev.videoCount === 'number') {
                pl.videoCount = prev.videoCount;
              }
            }
            return pl;
          });
          state.playlistsLoaded = true;
          state.error = null;
          renderApp();
          scheduleCacheSave();

          if (window.location.hash === '#quicklists-manage') {
            history.replaceState(null, '', window.location.pathname + window.location.search);
            openFavoritesModal();
          }

          const validFavoriteIds = R.getFavoritePlaylists(state).map((p) => p.id);
          if (validFavoriteIds.length > 0) {
            if (isRefresh) {
              state.membershipByVideo.clear();
              for (const [vid, set] of state.justAddedByVideo.entries()) {
                const target = R.getVideoMembershipSet(state, vid);
                for (const plId of set) target.add(plId);
              }
            }
            await hydrateFavoriteDetails(validFavoriteIds);
            renderApp();
            scheduleCacheSave();
          }
        })
        .catch((err) => {
          state.playlistsLoaded = true;
          if (!state.playlists.length) {
            state.error = {
              code: err?.code || 'ERROR',
              message: err?.message || 'Unable to connect to YouTube.'
            };
          }
          renderApp();
        });

      await Promise.allSettled([notifTask, playlistTask]);

      state.loading = false;
      loadPromise = null;
      renderApp();

      if (state.hasLargeFavorite && state.notifications.length > 0 && state.favoriteIds.length > 0) {
        verifyMembershipForVideos(state.notifications.map((n) => n.videoId))
          .then(() => {
            renderApp();
            scheduleCacheSave();
          })
          .catch(() => {});
      }
    })();

    return loadPromise;
  }

  function bindShadowEvents() {
    shadowRoot.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const orderBtn = target.closest('[data-order-dir]');
      if (orderBtn) {
        event.stopPropagation();
        const dir = orderBtn.getAttribute('data-order-dir');
        const plId = orderBtn.getAttribute('data-playlist-id');
        const idx = state.modalDraftIds.indexOf(plId);
        if (idx !== -1) {
          const swapWith = dir === 'up' ? idx - 1 : idx + 1;
          if (swapWith >= 0 && swapWith < state.modalDraftIds.length) {
            const copy = [...state.modalDraftIds];
            [copy[idx], copy[swapWith]] = [copy[swapWith], copy[idx]];
            state.modalDraftIds = copy;
            updateModalListOnly();
          }
        }
        return;
      }

      const modalItem = target.closest('[data-modal-playlist-id]');
      if (modalItem) {
        const plId = modalItem.getAttribute('data-modal-playlist-id');
        if (plId) {
          const idx = state.modalDraftIds.indexOf(plId);
          if (idx === -1) state.modalDraftIds.push(plId);
          else state.modalDraftIds.splice(idx, 1);
          updateModalListOnly();
        }
        return;
      }

      const chip = target.closest('.ql-chip[data-video-id][data-playlist-id]');
      if (chip) {
        const videoId = chip.getAttribute('data-video-id');
        const playlistId = chip.getAttribute('data-playlist-id');
        if (videoId && playlistId) toggleVideoInPlaylist(videoId, playlistId);
        return;
      }

      const dismissBtn = target.closest('[data-dismiss-id]');
      if (dismissBtn) {
        const videoId = dismissBtn.getAttribute('data-dismiss-id');
        if (videoId) dismissVideo(videoId);
        return;
      }

      const toggleBtn = target.closest('[data-toggle]');
      if (toggleBtn) {
        const kind = toggleBtn.getAttribute('data-toggle');
        if (kind === 'shorts') {
          state.hideShorts = !state.hideShorts;
          API.saveHideShorts(state.hideShorts);
          renderApp();
        } else if (kind === 'livestreams') {
          state.hideLivestreams = !state.hideLivestreams;
          API.saveHideLivestreams(state.hideLivestreams);
          renderApp();
        }
        return;
      }

      const filterBtn = target.closest('[data-filter]');
      if (filterBtn) {
        const mode = filterBtn.getAttribute('data-filter');
        if (mode && mode !== state.filterMode) {
          state.filterMode = mode;
          API.saveFilterMode(mode);
          renderApp();
        }
        return;
      }

      const actionEl = target.closest('[data-action]');
      if (actionEl) {
        const action = actionEl.getAttribute('data-action');
        if (action === 'backdrop-close' && target !== actionEl) return;
        if (action === 'open-favorites') openFavoritesModal();
        else if (action === 'close-modal' || action === 'backdrop-close') closeFavoritesModal();
        else if (action === 'save-modal') saveFavoritesModal();
        else if (action === 'refresh') loadDashboardData(true);
        else if (action === 'load-more') loadMoreNotifications();
        else if (action === 'restore-dismissed') restoreDismissed();
      }
    });

    shadowRoot.addEventListener('input', (event) => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.classList.contains('ql-modal-search')) {
        state.modalSearch = target.value;
        updateModalListOnly();
      }
    });
  }

  function syncHostVisibility() {
    if (!hostEl) return;
    const show = state.enabled && isHomePage();
    hostEl.style.display = show ? 'block' : 'none';
    if (!show) {
      stopNotifRetry(false);
      if (state.modalOpen) closeFavoritesModal();
    }
  }

  function syncRouteState() {
    if (!isHomePage()) {
      syncHostVisibility();
      return;
    }
    if (!state.settingsLoaded) return;
    if (!ensureHostMounted()) return;
    syncHostVisibility();
    renderApp();

    if (state.enabled && !initialFetchStarted) {
      initialFetchStarted = true;
      loadDashboardData(false);
    } else if (state.enabled && state.notifications.length === 0 && !loadPromise) {
      notifRetryAttempt = 0;
      scheduleNotifRetry(true);
    } else if (state.enabled && !loadPromise) {
      refreshNotificationsSilently(true);
    }

    if (state.enabled && state.playlistsLoaded && window.location.hash === '#quicklists-manage') {
      history.replaceState(null, '', window.location.pathname + window.location.search);
      openFavoritesModal();
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.channel !== BRIDGE_CHANNEL || msg.direction !== 'TO_ISOLATED') return;
    if (msg.event === 'NOTIFICATIONS_PUSH' && msg.data) {
      mergeIncomingNotifications(
        msg.data.notifications || [],
        msg.data.nextCtoken || null,
        msg.data.mode || 'prepend'
      );
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.enabled && isHomePage() && !loadPromise) {
      if (state.notifications.length === 0) scheduleNotifRetry(true);
      else if (initialFetchStarted) refreshNotificationsSilently(false);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.modalOpen) closeFavoritesModal();
  });

  window.addEventListener('yt-navigate-start', () => setTimeout(syncRouteState, 0));
  window.addEventListener('yt-navigate-finish', () => syncRouteState());
  window.addEventListener('popstate', () => setTimeout(syncRouteState, 40));
  window.addEventListener('hashchange', () => syncRouteState());
  document.addEventListener('DOMContentLoaded', () => syncRouteState());

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'QL_OPEN_FAVORITES_MODAL' && isHomePage() && state.enabled) {
      if (!state.playlistsLoaded) loadDashboardData(false).then(() => openFavoritesModal());
      else openFavoritesModal();
      sendResponse({ ok: true });
    }
  });

  chrome.storage.onChanged.addListener((changes) => {
    let needsRender = false;
    if (changes[API.STORAGE_KEYS.ENABLED]) {
      state.enabled = changes[API.STORAGE_KEYS.ENABLED].newValue !== false;
      syncRouteState();
      needsRender = true;
    }
    if (changes[API.STORAGE_KEYS.FAVORITE_IDS]) {
      const nextFavs = changes[API.STORAGE_KEYS.FAVORITE_IDS].newValue;
      if (Array.isArray(nextFavs)) {
        state.favoriteIds = nextFavs;
        needsRender = true;
      }
    }
    if (changes[API.STORAGE_KEYS.HIDE_SHORTS]) {
      state.hideShorts = Boolean(changes[API.STORAGE_KEYS.HIDE_SHORTS].newValue);
      needsRender = true;
    }
    if (changes[API.STORAGE_KEYS.HIDE_LIVESTREAMS]) {
      state.hideLivestreams = Boolean(changes[API.STORAGE_KEYS.HIDE_LIVESTREAMS].newValue);
      needsRender = true;
    }
    if (changes[API.STORAGE_KEYS.DISMISSED_IDS]) {
      const nextDismissed = changes[API.STORAGE_KEYS.DISMISSED_IDS].newValue;
      if (Array.isArray(nextDismissed)) {
        state.dismissedIds = new Set(nextDismissed);
        needsRender = true;
      }
    }
    if (needsRender && state.enabled && isHomePage()) renderApp();
  });

  Promise.all([API.loadSettings(), API.loadCache()]).then(([settings, cache]) => {
    state.enabled = settings.enabled;
    state.favoriteIds = settings.favoriteIds;
    state.filterMode = settings.filterMode;
    state.hideShorts = settings.hideShorts;
    state.hideLivestreams = settings.hideLivestreams;
    state.dismissedIds = new Set(settings.dismissedVideoIds);
    applyCachedSnapshot(cache);
    state.settingsLoaded = true;
    syncRouteState();
  });
})();