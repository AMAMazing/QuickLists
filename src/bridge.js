(() => {
  if (window.__QUICKLISTS_BRIDGE_INSTALLED__) return;
  const P = window.__QUICKLISTS_PARSERS__;
  if (!P) return;
  window.__QUICKLISTS_BRIDGE_INSTALLED__ = true;

  const CHANNEL = 'QUICKLISTS_BRIDGE_V1';
  const ORIGIN = 'https://www.youtube.com';
  const nativeFetch = window.fetch.bind(window);
  let lastCapturedNotifData = null;
  let prefetchState = { playlists: null, notifications: null, ts: 0 };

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

  async function waitForYtcfg(timeoutMs = 8000) {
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
        if (hasSessionInfo || Date.now() - start > 1500) {
          return cfg;
        }
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    return partialCfg || window.ytcfg || null;
  }

  async function innertubeFetch(endpoint, payload = {}) {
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

    const res = await nativeFetch(url, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify(body)
    });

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
      return innertubeFetch('browse', { continuation: cont.token });
    }
    try {
      const data = await innertubeFetch('notification/get_notification_menu', { ctoken: cont.token });
      if (P.extractNotificationsFromData(data, new Set()).length > 0 || P.extractNextContinuation(data)) {
        return data;
      }
      return await innertubeFetch('notification/get_notification_menu', { continuation: cont.token });
    } catch (_) {
      return innertubeFetch('notification/get_notification_menu', { continuation: cont.token });
    }
  }

  function pushNotificationsToIsolated(notifications, nextCtoken) {
    window.postMessage(
      {
        channel: CHANNEL,
        direction: 'TO_ISOLATED',
        event: 'NOTIFICATIONS_PUSH',
        data: { notifications, nextCtoken }
      },
      '*'
    );
  }

  async function fetchNotificationsFirstPage() {
    const notifications = [];
    const seenVideoIds = new Set();

    const primaryPayload = getInitialNotifPayload();
    const firstData = await innertubeFetch('notification/get_notification_menu', primaryPayload);
    notifications.push(...P.extractNotificationsFromData(firstData, seenVideoIds));
    let nextCont = P.extractNextContinuation(firstData);

    // Follow up to 2 continuation hops if initial response is a wrapper with 0 items
    let hops = 0;
    while (notifications.length === 0 && nextCont && nextCont.token && hops < 2) {
      hops++;
      try {
        const pageData = await fetchContinuationPage(nextCont);
        notifications.push(...P.extractNotificationsFromData(pageData, seenVideoIds));
        nextCont = P.extractNextContinuation(pageData);
      } catch (_) {
        break;
      }
    }

    // If a specific bell payload yielded 0 items, try the default INBOX request type
    const isDefaultInboxPayload =
      Object.keys(primaryPayload).length === 1 &&
      primaryPayload.notificationsMenuRequestType === 'NOTIFICATIONS_MENU_REQUEST_TYPE_INBOX';

    if (notifications.length === 0 && !isDefaultInboxPayload) {
      try {
        const fallbackData = await innertubeFetch('notification/get_notification_menu', {
          notificationsMenuRequestType: 'NOTIFICATIONS_MENU_REQUEST_TYPE_INBOX'
        });
        notifications.push(...P.extractNotificationsFromData(fallbackData, seenVideoIds));
        const fallbackCont = P.extractNextContinuation(fallbackData);
        if (notifications.length === 0 && fallbackCont && fallbackCont.token) {
          const hopData = await fetchContinuationPage(fallbackCont);
          notifications.push(...P.extractNotificationsFromData(hopData, seenVideoIds));
          nextCont = P.extractNextContinuation(hopData) || nextCont;
        } else if (fallbackCont) {
          nextCont = fallbackCont;
        }
      } catch (_) {}
    }

    if (notifications.length === 0 && lastCapturedNotifData) {
      notifications.push(...P.extractNotificationsFromData(lastCapturedNotifData, seenVideoIds));
      if (!nextCont) nextCont = P.extractNextContinuation(lastCapturedNotifData);
    }

    if (notifications.length === 0) {
      notifications.push(...P.extractNotificationsFromDom(seenVideoIds));
    }

    // If page 1 had a small batch, stream page 2 in the background without blocking first paint
    if (notifications.length > 0 && notifications.length < 15 && nextCont && nextCont.token) {
      const bgCont = nextCont;
      setTimeout(() => {
        fetchContinuationPage(bgCont)
          .then((bgData) => {
            const extra = P.extractNotificationsFromData(bgData, seenVideoIds);
            const afterBg = P.extractNextContinuation(bgData);
            if (extra.length > 0 || afterBg) {
              pushNotificationsToIsolated(extra, afterBg?.token || null);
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

    return fetchNotificationsFirstPage();
  }

  window.fetch = function (...args) {
    const promise = nativeFetch(...args);
    try {
      const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
      if (reqUrl.includes('/youtubei/v1/notification/get_notification_menu')) {
        promise
          .then((res) => {
            if (!res || !res.ok) return;
            res
              .clone()
              .json()
              .then((json) => {
                const items = P.extractNotificationsFromData(json, new Set());
                if (items.length > 0) {
                  lastCapturedNotifData = json;
                  const next = P.extractNextContinuation(json);
                  pushNotificationsToIsolated(items, next?.token || null);
                }
              })
              .catch(() => {});
          })
          .catch(() => {});
      }
    } catch (_) {}
    return promise;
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

  // Eagerly kick off home data requests as soon as ytcfg becomes ready
  if (window.location.pathname === '/' || window.location.pathname === '') {
    waitForYtcfg(8000).then((cfg) => {
      if (!cfg || cfg.get('LOGGED_IN') === false) return;
      prefetchState.ts = Date.now();
      prefetchState.notifications = fetchNotificationsFirstPage().then((res) => {
        if (!res || !Array.isArray(res.notifications) || res.notifications.length === 0) {
          prefetchState.notifications = null;
        }
        return res;
      });
      prefetchState.notifications.catch(() => {
        prefetchState.notifications = null;
      });
      prefetchState.playlists = fetchPlaylistsFresh().then((res) => {
        if (!res || !Array.isArray(res.playlists) || res.playlists.length === 0) {
          prefetchState.playlists = null;
        }
        return res;
      });
      prefetchState.playlists.catch(() => {
        prefetchState.playlists = null;
      });
    });
  }
})();