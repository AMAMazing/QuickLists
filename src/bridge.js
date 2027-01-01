(() => {
  if (window.__QUICKLISTS_BRIDGE_INSTALLED__) return;
  const P = window.__QUICKLISTS_PARSERS__;
  const Bell = window.__QUICKLISTS_BELL__;
  if (!P) return;
  window.__QUICKLISTS_BRIDGE_INSTALLED__ = true;

  const CHANNEL = 'QUICKLISTS_BRIDGE_V1';
  const ORIGIN = 'https://www.youtube.com';
  const nativeFetch = window.fetch.bind(window);
  let lastCapturedNotifData = null;
  let lastFreshNotifAt = 0;
  let prefetchState = { playlists: null, notifications: null, ts: 0 };

  function isHomePath(pathname = window.location.pathname) {
    return pathname === '/' || pathname === '';
  }

  function getCookie(name) {
    const parts = document.cookie ? document.cookie.split('; ') : [];
    const prefix = name + '=';
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].startsWith(prefix)) {
        return decodeURIComponent(parts[i].slice(prefix.length));
      }
    }
    return null;
  }

  async function sha1Hex(input) {
    const data = new TextEncoder().encode(input);
    const hashBuffer = await crypto.subtle.digest('SHA-1', data);
    const bytes = new Uint8Array(hashBuffer);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  async function buildAuthHeader() {
    const sapisid = getCookie('SAPISID');
    const sapisid1p = getCookie('__Secure-1PAPISID');
    const sapisid3p = getCookie('__Secure-3PAPISID');
    const primary = sapisid || sapisid3p || sapisid1p;
    if (!primary) return null;

    const ts = Math.floor(Date.now() / 1000);
    const tokens = [];
    const hPrimary = await sha1Hex(`${ts} ${primary} ${ORIGIN}`);
    tokens.push(`SAPISIDHASH ${ts}_${hPrimary}`);

    if (sapisid1p) {
      const h1 = await sha1Hex(`${ts} ${sapisid1p} ${ORIGIN}`);
      tokens.push(`SAPISID1PHASH ${ts}_${h1}`);
    }
    if (sapisid3p) {
      const h3 = await sha1Hex(`${ts} ${sapisid3p} ${ORIGIN}`);
      tokens.push(`SAPISID3PHASH ${ts}_${h3}`);
    }
    return tokens.join(' ');
  }

  async function waitForYtcfg(timeoutMs = 6000) {
    const start = Date.now();
    let partialCfg = null;
    while (Date.now() - start < timeoutMs) {
      const cfg = window.ytcfg;
      if (cfg && typeof cfg.get === 'function' && cfg.get('INNERTUBE_API_KEY') && cfg.get('INNERTUBE_CONTEXT')) {
        partialCfg = cfg;
        const hasSessionInfo =
          cfg.get('LOGGED_IN') !== undefined ||
          cfg.get('SESSION_INDEX') !== undefined ||
          cfg.get('DELEGATED_SESSION_ID') !== undefined;
        if (hasSessionInfo || Date.now() - start > 350) {
          return cfg;
        }
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    return partialCfg || window.ytcfg || null;
  }

  async function innertubeFetch(endpoint, payload = {}, timeoutMs = 12000) {
    const cfg = await waitForYtcfg();
    if (!cfg || typeof cfg.get !== 'function') {
      const err = new Error('YouTube configuration is not ready yet.');
      err.code = 'YTCFG_MISSING';
      throw err;
    }

    const loggedIn = cfg.get('LOGGED_IN');
    const authHeader = await buildAuthHeader();
    if (loggedIn === false || !authHeader) {
      const err = new Error('Sign in to YouTube to use QuickLists.');
      err.code = 'NOT_LOGGED_IN';
      throw err;
    }

    const apiKey = cfg.get('INNERTUBE_API_KEY');
    const baseContext = cfg.get('INNERTUBE_CONTEXT') || {};
    const clientName = String(cfg.get('INNERTUBE_CLIENT_NAME') || '1');
    const clientVersion = String(
      cfg.get('INNERTUBE_CLIENT_VERSION') ||
      (baseContext.client && baseContext.client.clientVersion) ||
      '2.20260101.00.00'
    );
    const sessionIndex = String(cfg.get('SESSION_INDEX') ?? '0');
    const delegatedSessionId = cfg.get('DELEGATED_SESSION_ID');
    const idToken = cfg.get('ID_TOKEN');
    const visitorData = cfg.get('VISITOR_DATA') || baseContext.client?.visitorData;

    const headers = {
      'Content-Type': 'application/json',
      'Authorization': authHeader,
      'X-Origin': ORIGIN,
      'X-Goog-AuthUser': sessionIndex,
      'X-Youtube-Client-Name': clientName,
      'X-Youtube-Client-Version': clientVersion,
      'X-Youtube-Bootstrap-Logged-In': 'true'
    };

    if (visitorData) headers['X-Goog-Visitor-Id'] = String(visitorData);
    if (delegatedSessionId) headers['X-Goog-PageId'] = String(delegatedSessionId);
    if (idToken) headers['X-Youtube-Identity-Token'] = String(idToken);

    const body = Object.assign({ context: baseContext }, payload);
    const url = `${ORIGIN}/youtubei/v1/${endpoint}?key=${encodeURIComponent(apiKey)}&prettyPrint=false`;

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const abortTimer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

    let res;
    try {
      res = await nativeFetch(url, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(body),
        signal: controller ? controller.signal : undefined
      });
    } finally {
      if (abortTimer) clearTimeout(abortTimer);
    }

    if (!res.ok) {
      const err = new Error(`YouTube API returned HTTP ${res.status}`);
      err.code = res.status === 401 || res.status === 403 ? 'AUTH_ERROR' : 'HTTP_ERROR';
      throw err;
    }

    return res.json();
  }

  async function fetchPlaylistsFresh() {
    const [addToResult, browseResult] = await Promise.allSettled([
      innertubeFetch('playlist/get_add_to_playlist', { excludeWatchLater: false }),
      innertubeFetch('browse', { browseId: 'FEplaylists' })
    ]);

    if (
      addToResult.status === 'rejected' &&
      (addToResult.reason?.code === 'NOT_LOGGED_IN' || addToResult.reason?.code === 'AUTH_ERROR')
    ) {
      throw addToResult.reason;
    }

    let metaMap = new Map();
    if (browseResult.status === 'fulfilled') {
      metaMap = P.extractBrowsePlaylistMetadata(browseResult.value);
    }

    const playlists = [];
    const seen = new Set();

    if (addToResult.status === 'fulfilled') {
      const options = P.findAllByKey(addToResult.value, 'playlistAddToOptionRenderer');
      for (const opt of options) {
        const id = opt.playlistId;
        if (!id || seen.has(id)) continue;
        seen.add(id);

        const meta = metaMap.get(id) || {};
        playlists.push({
          id,
          title: P.getText(opt.title) || meta.title || (id === 'WL' ? 'Watch Later' : 'Untitled Playlist'),
          privacy: opt.privacy || meta.privacy || 'PRIVATE',
          thumbnail: meta.thumbnail || '',
          videoCount: meta.videoCount ?? null,
          isWatchLater: id === 'WL',
          url: `/playlist?list=${encodeURIComponent(id)}`
        });
      }
    }

    if (playlists.length === 0 && metaMap.size === 0) {
      try {
        const libraryData = await innertubeFetch('browse', { browseId: 'FElibrary' });
        metaMap = P.extractBrowsePlaylistMetadata(libraryData);
      } catch (_) {}
    }

    if (playlists.length === 0 && metaMap.size > 0) {
      for (const [id, meta] of metaMap.entries()) {
        if (seen.has(id)) continue;
        seen.add(id);
        playlists.push({
          id,
          title: meta.title || (id === 'WL' ? 'Watch Later' : 'Untitled Playlist'),
          privacy: meta.privacy || 'PRIVATE',
          thumbnail: meta.thumbnail || '',
          videoCount: meta.videoCount ?? null,
          isWatchLater: id === 'WL',
          url: `/playlist?list=${encodeURIComponent(id)}`
        });
      }
    }

    return { playlists };
  }

  async function handleGetPlaylists({ refresh = false } = {}) {
    if (!refresh && prefetchState.playlists && Date.now() - prefetchState.ts < 20000) {
      try {
        const prefetched = await prefetchState.playlists;
        if (prefetched && Array.isArray(prefetched.playlists) && prefetched.playlists.length > 0) {
          return prefetched;
        }
      } catch (_) {}
      prefetchState.playlists = null;
    }
    return fetchPlaylistsFresh();
  }

  function getInitialNotifPayload() {
    try {
      const bell = document.querySelector('ytd-notification-topbar-button-renderer');
      const bellData = bell?.data || bell?.__data?.data || null;
      const bellPayload = P.extractNotifPayloadFromEndpoint(bellData?.menuRequest?.getNotificationMenuEndpoint);
      if (bellPayload) return bellPayload;
    } catch (_) {}

    try {
      const topbar = window.ytInitialData?.topbar;
      if (topbar) {
        const endpoints = P.findAllByKey(topbar, 'getNotificationMenuEndpoint');
        for (const ep of endpoints) {
          const initialPayload = P.extractNotifPayloadFromEndpoint(ep);
          if (initialPayload) return initialPayload;
        }
      }
    } catch (_) {}

    return { notificationsMenuRequestType: 'NOTIFICATIONS_MENU_REQUEST_TYPE_INBOX' };
  }

  async function fetchContinuationPage(cont) {
    if (cont.endpoint === 'browse') {
      return innertubeFetch('browse', { continuation: cont.token }, 7000);
    }
    try {
      const data = await innertubeFetch('notification/get_notification_menu', { ctoken: cont.token }, 7000);
      if (P.extractNotificationsFromData(data, new Set()).length > 0 || P.extractNextContinuation(data)) {
        return data;
      }
      return await innertubeFetch('notification/get_notification_menu', { continuation: cont.token }, 7000);
    } catch (_) {
      return innertubeFetch('notification/get_notification_menu', { continuation: cont.token }, 7000);
    }
  }

  function pushNotificationsToIsolated(notifications, nextCtoken, mode = 'prepend') {
    window.postMessage(
      {
        channel: CHANNEL,
        direction: 'TO_ISOLATED',
        event: 'NOTIFICATIONS_PUSH',
        data: { notifications, nextCtoken, mode }
      },
      '*'
    );
  }

  async function fetchNotificationsDirect() {
    const notifications = [];
    const seenVideoIds = new Set();

    const primaryPayload = getInitialNotifPayload();
    const firstData = await innertubeFetch('notification/get_notification_menu', primaryPayload, 6000);
    notifications.push(...P.extractNotificationsFromData(firstData, seenVideoIds));
    let nextCont = P.extractNextContinuation(firstData);

    // Follow 1 continuation hop if initial response is a wrapper with 0 items
    if (notifications.length === 0 && nextCont && nextCont.token) {
      try {
        const pageData = await fetchContinuationPage(nextCont);
        notifications.push(...P.extractNotificationsFromData(pageData, seenVideoIds));
        nextCont = P.extractNextContinuation(pageData);
      } catch (_) {}
    }

    const isDefaultInboxPayload =
      Object.keys(primaryPayload).length === 1 &&
      primaryPayload.notificationsMenuRequestType === 'NOTIFICATIONS_MENU_REQUEST_TYPE_INBOX';

    if (notifications.length === 0 && !isDefaultInboxPayload) {
      try {
        const fallbackData = await innertubeFetch(
          'notification/get_notification_menu',
          { notificationsMenuRequestType: 'NOTIFICATIONS_MENU_REQUEST_TYPE_INBOX' },
          6000
        );
        notifications.push(...P.extractNotificationsFromData(fallbackData, seenVideoIds));
        nextCont = P.extractNextContinuation(fallbackData) || nextCont;
      } catch (_) {}
    }

    if (notifications.length > 0) {
      lastFreshNotifAt = Date.now();
    }

    if (notifications.length > 0 && notifications.length < 15 && nextCont && nextCont.token) {
      const bgCont = nextCont;
      setTimeout(() => {
        fetchContinuationPage(bgCont)
          .then((bgData) => {
            const extra = P.extractNotificationsFromData(bgData, seenVideoIds);
            const afterBg = P.extractNextContinuation(bgData);
            if (extra.length > 0 || afterBg) {
              pushNotificationsToIsolated(extra, afterBg?.token || null, 'append');
            }
          })
          .catch(() => {});
      }, 0);
    }

    return {
      notifications,
      nextCtoken: nextCont?.token || null
    };
  }

  async function fetchNotificationsFirstPage({ allowBellFallback = true, forceBell = false } = {}) {
    if (!allowBellFallback || !Bell) {
      return fetchNotificationsDirect();
    }

    let directErr = null;
    let settled = false;
    let raceTimer = null;

    return new Promise((resolve, reject) => {
      const finish = (res) => {
        if (settled) return;
        settled = true;
        if (raceTimer) clearTimeout(raceTimer);
        resolve(res);
      };

      const startBellSync = (waitMs) => {
        Bell.triggerSilentBellSync({ force: forceBell, waitMs })
          .then((bellRes) => {
            if (bellRes && Array.isArray(bellRes.notifications) && bellRes.notifications.length > 0) {
              lastFreshNotifAt = Date.now();
              finish(bellRes);
            }
          })
          .catch(() => {});
      };

      const directPromise = fetchNotificationsDirect()
        .then((res) => {
          if (res && res.notifications.length > 0) {
            finish(res);
            return res;
          }
          return null;
        })
        .catch((err) => {
          directErr = err;
          if (err?.code === 'NOT_LOGGED_IN') {
            if (!settled) {
              settled = true;
              if (raceTimer) clearTimeout(raceTimer);
              reject(err);
            }
          }
          return null;
        });

      // If bell is already hydrated and direct fetch takes >250ms, race with silent bell press
      if (Bell.getHydratedBellButton()) {
        raceTimer = setTimeout(() => {
          if (!settled) startBellSync(1000);
        }, 250);
      }

      directPromise.then(async (directRes) => {
        if (settled || directRes) return;
        const bellRes = await Bell.triggerSilentBellSync({ force: forceBell, waitMs: 2500 }).catch(() => null);
        if (settled) return;
        if (bellRes && Array.isArray(bellRes.notifications) && bellRes.notifications.length > 0) {
          lastFreshNotifAt = Date.now();
          finish(bellRes);
          return;
        }
        if (lastCapturedNotifData) {
          const cached = P.extractNotificationsFromData(lastCapturedNotifData, new Set());
          if (cached.length > 0) {
            finish({ notifications: cached, nextCtoken: P.extractNextContinuation(lastCapturedNotifData)?.token || null });
            return;
          }
        }
        const domItems = P.extractNotificationsFromDom(new Set());
        if (domItems.length > 0) {
          finish({ notifications: domItems, nextCtoken: null });
          return;
        }
        if (directErr) {
          settled = true;
          if (raceTimer) clearTimeout(raceTimer);
          reject(directErr);
          return;
        }
        finish({ notifications: [], nextCtoken: null });
      });
    });
  }

  async function handleGetNotifications({ ctoken = null, refresh = false } = {}) {
    if (ctoken) {
      const seenVideoIds = new Set();
      const data = await fetchContinuationPage({
        token: ctoken,
        endpoint: 'notification/get_notification_menu'
      });
      const notifications = P.extractNotificationsFromData(data, seenVideoIds);
      const nextCont = P.extractNextContinuation(data);
      return {
        notifications,
        nextCtoken: nextCont?.token || null
      };
    }

    if (!refresh && prefetchState.notifications && Date.now() - prefetchState.ts < 20000) {
      try {
        const prefetched = await prefetchState.notifications;
        if (prefetched && Array.isArray(prefetched.notifications) && prefetched.notifications.length > 0) {
          return prefetched;
        }
      } catch (_) {}
      prefetchState.notifications = null;
    }

    return fetchNotificationsFirstPage({ allowBellFallback: true, forceBell: refresh });
  }

  function handleInterceptedNotifJson(json, isContinuationReq) {
    const items = P.extractNotificationsFromData(json, new Set());
    if (items.length === 0) return;
    const next = P.extractNextContinuation(json);
    const isFreshTop = !isContinuationReq || Boolean(Bell && Bell.isExpectingFreshBellResponse());
    if (isFreshTop) {
      lastCapturedNotifData = json;
      lastFreshNotifAt = Date.now();
    }
    if (Bell) Bell.notifyNetworkNotifications(items, next?.token || null);
    pushNotificationsToIsolated(items, next?.token || null, isFreshTop ? 'prepend' : 'append');
  }

  window.fetch = function (...args) {
    const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
    const isNotifReq = reqUrl.includes('/youtubei/v1/notification/get_notification_menu');
    let isContinuationReq = false;

    if (isNotifReq) {
      if (Bell) Bell.notifyNetworkRequestStarted();
      try {
        const rawBody = typeof args[1]?.body === 'string' ? args[1].body : '';
        if (rawBody && /"(?:ctoken|continuation)"\s*:/.test(rawBody)) {
          isContinuationReq = true;
        }
      } catch (_) {}
    }

    const promise = nativeFetch(...args);
    if (isNotifReq) {
      promise
        .then((res) => {
          if (!res || !res.ok) return;
          res
            .clone()
            .json()
            .then((json) => handleInterceptedNotifJson(json, isContinuationReq))
            .catch(() => {});
        })
        .catch(() => {});
    }
    return promise;
  };

  const nativeXhrOpen = XMLHttpRequest.prototype.open;
  const nativeXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__qlNotifUrl = typeof url === 'string' && url.includes('/youtubei/v1/notification/get_notification_menu');
    return nativeXhrOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    if (this.__qlNotifUrl) {
      if (Bell) Bell.notifyNetworkRequestStarted();
      const isCont = typeof body === 'string' && /"(?:ctoken|continuation)"\s*:/.test(body);
      this.addEventListener('load', () => {
        try {
          if (this.status >= 200 && this.status < 300 && this.responseText) {
            handleInterceptedNotifJson(JSON.parse(this.responseText), isCont);
          }
        } catch (_) {}
      });
    }
    return nativeXhrSend.call(this, body);
  };

  async function handleGetPlaylistDetails({ playlistIds = [] } = {}) {
    const details = {};
    const ids = Array.from(new Set(playlistIds)).filter(Boolean);

    const worker = async (playlistId) => {
      try {
        const data = await innertubeFetch('browse', { browseId: 'VL' + playlistId });
        const videoRenderers = P.findAllByKey(data, 'playlistVideoRenderer');
        const videoIds = [];
        let firstThumb = '';

        for (const vr of videoRenderers) {
          if (vr.videoId) {
            videoIds.push(vr.videoId);
            if (!firstThumb) {
              firstThumb =
                P.getBestThumbnail(vr.thumbnail) ||
                `https://i.ytimg.com/vi/${encodeURIComponent(vr.videoId)}/mqdefault.jpg`;
            }
          }
        }

        const header = P.findAllByKey(data, 'playlistHeaderRenderer')[0];
        let videoCount = null;
        if (header) {
          videoCount = P.parseCountNumber(P.getText(header.numVideosText));
          if (videoCount === null && Array.isArray(header.stats)) {
            for (const s of header.stats) {
              const txt = P.getText(s);
              if (/video/i.test(txt)) {
                videoCount = P.parseCountNumber(txt);
                break;
              }
            }
          }
        }

        if (videoCount === null) {
          const metaRows = P.findAllByKey(data, 'contentMetadataViewModel');
          for (const row of metaRows) {
            const parts = P.findAllByKey(row, 'metadataParts');
            const text = JSON.stringify(parts);
            const m = text.match(/([\d,]+)\s+video/i);
            if (m) {
              videoCount = P.parseCountNumber(m[1]);
              break;
            }
          }
        }

        const heroThumb =
          P.getBestThumbnail(header?.playlistHeaderBanner?.heroPlaylistThumbnailRenderer?.thumbnail) ||
          firstThumb;

        const continuations = P.findAllByKey(data, 'continuationItemRenderer');
        const hasContinuation = continuations.length > 0;

        details[playlistId] = {
          playlistId,
          videoIds,
          thumbnail: heroThumb,
          videoCount: videoCount ?? videoIds.length,
          hasContinuation
        };
      } catch (_) {
        details[playlistId] = {
          playlistId,
          videoIds: [],
          thumbnail: '',
          videoCount: null,
          hasContinuation: false
        };
      }
    };

    const concurrency = 6;
    for (let i = 0; i < ids.length; i += concurrency) {
      await Promise.all(ids.slice(i, i + concurrency).map(worker));
    }

    return { details };
  }

  async function handleCheckVideoMembership({ videoIds = [] } = {}) {
    const membership = {};
    const ids = Array.from(new Set(videoIds)).filter(Boolean);

    const worker = async (videoId) => {
      try {
        const data = await innertubeFetch('playlist/get_add_to_playlist', {
          videoIds: [videoId],
          excludeWatchLater: false
        });
        const options = P.findAllByKey(data, 'playlistAddToOptionRenderer');
        const matched = [];
        for (const opt of options) {
          if (
            opt.playlistId &&
            (opt.containsSelectedVideos === 'ALL' || opt.containsSelectedVideos === 'SOME')
          ) {
            matched.push(opt.playlistId);
          }
        }
        membership[videoId] = matched;
      } catch (_) {}
    };

    const concurrency = 6;
    for (let i = 0; i < ids.length; i += concurrency) {
      await Promise.all(ids.slice(i, i + concurrency).map(worker));
    }

    return { membership };
  }

  async function handleEditPlaylist({ playlistId, videoId, action }) {
    if (!playlistId || !videoId) {
      throw new Error('Missing playlistId or videoId');
    }

    const actions =
      action === 'remove'
        ? [{ removedVideoId: videoId, action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID' }]
        : [{ addedVideoId: videoId, action: 'ACTION_ADD_VIDEO' }];

    const data = await innertubeFetch('browse/edit_playlist', {
      playlistId,
      actions
    });

    const succeeded = data && data.status === 'STATUS_SUCCEEDED';
    if (!succeeded) {
      const msg =
        P.getText(data?.errorMessage) ||
        (data?.status ? `YouTube returned ${data.status}` : 'Could not update playlist.');
      throw new Error(msg);
    }

    const setVideoId =
      data?.playlistEditResults?.[0]?.playlistEditVideoAddedResultData?.setVideoId || null;

    return { status: data.status, setVideoId };
  }

  const HANDLERS = {
    GET_PLAYLISTS: handleGetPlaylists,
    GET_NOTIFICATIONS: handleGetNotifications,
    GET_PLAYLIST_DETAILS: handleGetPlaylistDetails,
    CHECK_VIDEO_MEMBERSHIP: handleCheckVideoMembership,
    EDIT_PLAYLIST: handleEditPlaylist
  };

  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.channel !== CHANNEL || msg.direction !== 'TO_MAIN') return;

    const { id, type, payload } = msg;
    const handler = HANDLERS[type];
    if (!handler) {
      window.postMessage(
        {
          channel: CHANNEL,
          direction: 'TO_ISOLATED',
          id,
          ok: false,
          code: 'UNKNOWN_ACTION',
          error: `Unknown action: ${type}`
        },
        '*'
      );
      return;
    }

    try {
      const data = await handler(payload || {});
      window.postMessage(
        {
          channel: CHANNEL,
          direction: 'TO_ISOLATED',
          id,
          ok: true,
          data
        },
        '*'
      );
    } catch (err) {
      window.postMessage(
        {
          channel: CHANNEL,
          direction: 'TO_ISOLATED',
          id,
          ok: false,
          code: err?.code || 'ERROR',
          error: err?.message || 'Unexpected error'
        },
        '*'
      );
    }
  });

  function startHomePrefetch(includePlaylists = true) {
    const startedAt = Date.now();
    prefetchState.ts = startedAt;

    waitForYtcfg(6000).then((cfg) => {
      if (!cfg || cfg.get('LOGGED_IN') === false) return;

      prefetchState.notifications = fetchNotificationsFirstPage({
        allowBellFallback: true,
        forceBell: false
      }).then((res) => {
        if (!res || !Array.isArray(res.notifications) || res.notifications.length === 0) {
          prefetchState.notifications = null;
        } else {
          pushNotificationsToIsolated(res.notifications, res.nextCtoken, 'prepend');
        }
        return res;
      });
      prefetchState.notifications.catch(() => {
        prefetchState.notifications = null;
      });

      if (includePlaylists) {
        prefetchState.playlists = fetchPlaylistsFresh().then((res) => {
          if (!res || !Array.isArray(res.playlists) || res.playlists.length === 0) {
            prefetchState.playlists = null;
          }
          return res;
        });
        prefetchState.playlists.catch(() => {
          prefetchState.playlists = null;
        });
      }
    });

    if (Bell) {
      Bell.waitForBellButton(4500).then((btn) => {
        if (!btn || !isHomePath() || lastFreshNotifAt >= startedAt) return;
        setTimeout(() => {
          if (!isHomePath() || lastFreshNotifAt >= startedAt) return;
          Bell.triggerSilentBellSync({ force: false, waitMs: 500 }).catch(() => {});
        }, 120);
      });
    }
  }

  if (isHomePath()) {
    startHomePrefetch(true);
  }

  window.addEventListener('yt-navigate-start', (event) => {
    const destUrl = event?.detail?.url || '';
    const goingHome =
      destUrl === '/' ||
      /^https:\/\/www\.youtube\.com\/(?:\?.*|#.*)?$/.test(destUrl);
    if (goingHome && Date.now() - lastFreshNotifAt > 12000) {
      startHomePrefetch(false);
    }
  });
})();