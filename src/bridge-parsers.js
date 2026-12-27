(() => {
  if (window.__QUICKLISTS_PARSERS__) return;

  const LIVE_TEXT_RE = /\b(?:is live|live now|was live|started a live|going live|streamed|streaming live|live stream|livestream|scheduled a live)\b/i;

  function getText(obj) {
    if (!obj) return '';
    if (typeof obj === 'string') return obj;
    if (typeof obj.simpleText === 'string') return obj.simpleText;
    if (typeof obj.content === 'string') return obj.content;
    if (Array.isArray(obj.runs)) {
      return obj.runs.map((r) => (r && typeof r.text === 'string' ? r.text : '')).join('');
    }
    if (obj.accessibility?.accessibilityData?.label) {
      return obj.accessibility.accessibilityData.label;
    }
    return '';
  }

  function getBestThumbnail(obj, preferSmall = false) {
    if (!obj) return '';
    const list = Array.isArray(obj)
      ? obj
      : Array.isArray(obj.thumbnails)
      ? obj.thumbnails
      : Array.isArray(obj.sources)
      ? obj.sources
      : [];
    if (!list.length) return '';

    const sorted = [...list]
      .filter((t) => t && t.url)
      .sort((a, b) => (a.width || 0) - (b.width || 0));
    if (!sorted.length) return '';

    if (preferSmall) {
      const medium = sorted.find((t) => (t.width || 0) >= 64);
      return (medium || sorted[0]).url;
    }
    const ideal = sorted.find((t) => (t.width || 0) >= 240);
    return (ideal || sorted[sorted.length - 1]).url;
  }

  function findAllByKey(root, targetKey, results = []) {
    if (!root || typeof root !== 'object') return results;
    if (Array.isArray(root)) {
      for (let i = 0; i < root.length; i++) {
        findAllByKey(root[i], targetKey, results);
      }
      return results;
    }
    for (const key of Object.keys(root)) {
      const val = root[key];
      if (key === targetKey && val && typeof val === 'object') {
        results.push(val);
      }
      if (val && typeof val === 'object') {
        findAllByKey(val, targetKey, results);
      }
    }
    return results;
  }

  function parseCountNumber(text) {
    if (!text) return null;
    const match = String(text).replace(/,/g, '').match(/\d+/);
    return match ? parseInt(match[0], 10) : null;
  }

  function extractBrowsePlaylistMetadata(browseData) {
    const metaMap = new Map();

    const mergeMeta = (id, patch) => {
      if (!id) return;
      const existing = metaMap.get(id) || { id };
      metaMap.set(id, {
        id,
        title: patch.title || existing.title || '',
        thumbnail: patch.thumbnail || existing.thumbnail || '',
        videoCount: patch.videoCount ?? existing.videoCount ?? null,
        privacy: patch.privacy || existing.privacy || ''
      });
    };

    const legacyRenderers = [
      ...findAllByKey(browseData, 'gridPlaylistRenderer'),
      ...findAllByKey(browseData, 'playlistRenderer'),
      ...findAllByKey(browseData, 'compactPlaylistRenderer')
    ];

    for (const r of legacyRenderers) {
      const id = r.playlistId;
      if (!id) continue;
      const thumb =
        getBestThumbnail(r.thumbnail) ||
        (Array.isArray(r.thumbnails) && r.thumbnails[0] ? getBestThumbnail(r.thumbnails[0]) : '');
      const countText = getText(r.videoCountText) || getText(r.videoCountShortText) || String(r.videoCount || '');
      mergeMeta(id, {
        title: getText(r.title),
        thumbnail: thumb,
        videoCount: parseCountNumber(countText)
      });
    }

    const lockups = findAllByKey(browseData, 'lockupViewModel');
    for (const lv of lockups) {
      const id = lv.contentId;
      if (!id) continue;
      const isPlaylist =
        lv.contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST' ||
        /^(PL|WL|LL|FL)/.test(id);
      if (!isPlaylist) continue;

      const title = getText(lv.metadata?.lockupMetadataViewModel?.title);
      const primaryThumb =
        lv.contentImage?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel?.image ||
        lv.contentImage?.thumbnailViewModel?.image;
      const thumb = getBestThumbnail(primaryThumb);

      const badges = findAllByKey(lv, 'thumbnailBadgeViewModel');
      let count = null;
      for (const b of badges) {
        const parsed = parseCountNumber(b.text);
        if (parsed !== null) {
          count = parsed;
          break;
        }
      }

      mergeMeta(id, { title, thumbnail: thumb, videoCount: count });
    }

    return metaMap;
  }

  function stripNotificationVerb(text) {
    return String(text || '')
      .replace(/^\s*(?:uploaded|is live|live now|was live|started a live stream|premiered|scheduled a premiere|scheduled a live stream|streamed|posted|shared a video|recommended)\s*:\s*/i, '')
      .trim();
  }

  function parseNotificationText(n) {
    const explicitChannel = getText(n.title || n.headerTitle).trim();
    const rawMessage = getText(n.shortMessage || n.message || n.subtitle).trim();

    if (explicitChannel) {
      const cleanedTitle = stripNotificationVerb(rawMessage);
      return {
        channelName: explicitChannel,
        title: cleanedTitle || rawMessage || explicitChannel,
        rawMessage
      };
    }

    const runs = n.shortMessage && Array.isArray(n.shortMessage.runs) ? n.shortMessage.runs : null;
    if (runs && runs.length >= 2) {
      const first = (runs[0].text || '').trim();
      const rest = runs.slice(1).map((r) => r.text || '').join('');
      const cleanedRest = stripNotificationVerb(rest);
      if (first && cleanedRest && cleanedRest !== rest.trim()) {
        if (/^(?:uploaded|is live|premiered|scheduled a premiere|streamed|live now|posted|shared a video)\s*:?$/i.test(first)) {
          return { channelName: '', title: cleanedRest || rest.trim(), rawMessage };
        }
        return { channelName: first, title: cleanedRest, rawMessage };
      }
    }

    const match = rawMessage.match(/^(.+?)\s+(?:uploaded|is live|premiered|scheduled a premiere|streamed|live now|posted|was live|started a live stream)\s*:\s*(.+)$/i);
    if (match) {
      return {
        channelName: match[1].trim(),
        title: match[2].trim(),
        rawMessage
      };
    }

    return {
      channelName: '',
      title: stripNotificationVerb(rawMessage) || rawMessage,
      rawMessage
    };
  }

  function parseVideoIdFromUrl(url) {
    if (!url || typeof url !== 'string') return null;
    const watchMatch = url.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
    if (watchMatch) return { videoId: watchMatch[1], isShort: false, isLive: false };
    const shortsMatch = url.match(/\/shorts\/([a-zA-Z0-9_-]{11})/);
    if (shortsMatch) return { videoId: shortsMatch[1], isShort: true, isLive: false };
    const liveMatch = url.match(/\/live\/([a-zA-Z0-9_-]{11})/);
    if (liveMatch) return { videoId: liveMatch[1], isShort: false, isLive: true };
    const thumbMatch = url.match(/\/vi(?:_webp)?\/([a-zA-Z0-9_-]{11})\//);
    if (thumbMatch) return { videoId: thumbMatch[1], isShort: false, isLive: false };
    return null;
  }

  function extractVideoFromNotification(n) {
    const navRoot = n.navigationEndpoint || n.onTap || n.endpoint || null;
    if (navRoot) {
      const watchEndpoints = findAllByKey(navRoot, 'watchEndpoint');
      for (const we of watchEndpoints) {
        if (we.videoId) return { videoId: we.videoId, isShort: false, isLive: false };
      }
      const reelEndpoints = findAllByKey(navRoot, 'reelWatchEndpoint');
      for (const re of reelEndpoints) {
        if (re.videoId) return { videoId: re.videoId, isShort: true, isLive: false };
      }
      const webMetas = findAllByKey(navRoot, 'webCommandMetadata');
      for (const wm of webMetas) {
        const parsed = parseVideoIdFromUrl(wm.url);
        if (parsed) return parsed;
      }
      const urlEndpoints = findAllByKey(navRoot, 'urlEndpoint');
      for (const ue of urlEndpoints) {
        const parsed = parseVideoIdFromUrl(ue.url);
        if (parsed) return parsed;
      }
    }

    const thumbUrl = getBestThumbnail(n.videoThumbnail || n.thumbnail);
    return parseVideoIdFromUrl(thumbUrl);
  }

  function detectLiveAndShort(n, videoInfo, rawMessage, sentTimeText) {
    const overlays = findAllByKey(n, 'thumbnailOverlayTimeStatusRenderer');
    const icons = findAllByKey(n, 'icon');
    const badges = findAllByKey(n, 'metadataBadgeRenderer');

    const isShort = Boolean(
      videoInfo.isShort ||
      overlays.some((o) => o.style === 'SHORTS') ||
      icons.some((ic) => ic.iconType === 'YOUTUBE_SHORTS_BRAND_16' || ic.iconType === 'SHORTS')
    );

    const isLive = Boolean(
      videoInfo.isLive ||
      LIVE_TEXT_RE.test(rawMessage) ||
      /\b(?:streamed|live)\b/i.test(sentTimeText) ||
      overlays.some((o) => o.style === 'LIVE') ||
      badges.some((b) => /LIVE/i.test(String(b.style || ''))) ||
      icons.some((ic) => ic.iconType === 'LIVE' || ic.iconType === 'SENSORS')
    );

    return { isShort, isLive };
  }

  function normalizeNotificationRenderer(n) {
    const videoInfo = extractVideoFromNotification(n);
    if (!videoInfo || !videoInfo.videoId) return null;

    const { videoId } = videoInfo;
    const parsed = parseNotificationText(n);
    const sentTimeText = getText(n.sentTimeText || n.timestampText);
    const { isShort, isLive } = detectLiveAndShort(n, videoInfo, parsed.rawMessage, sentTimeText);
    const videoThumb =
      getBestThumbnail(n.videoThumbnail) ||
      `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`;

    return {
      notificationId: n.notificationId || videoId,
      videoId,
      title: parsed.title || 'Untitled Video',
      channelName: parsed.channelName || '',
      channelAvatar: getBestThumbnail(n.thumbnail, true),
      videoThumbnail: videoThumb,
      sentTimeText,
      isUnread: n.read === false,
      isShort,
      isLive,
      url: isShort ? `/shorts/${encodeURIComponent(videoId)}` : `/watch?v=${encodeURIComponent(videoId)}`
    };
  }

  function extractNotificationsFromData(data, seenVideoIds = new Set()) {
    const renderers = [
      ...findAllByKey(data, 'notificationRenderer'),
      ...findAllByKey(data, 'notificationViewModel')
    ];

    const items = [];
    for (const n of renderers) {
      const normalized = normalizeNotificationRenderer(n);
      if (!normalized || seenVideoIds.has(normalized.videoId)) continue;
      seenVideoIds.add(normalized.videoId);
      items.push(normalized);
    }
    return items;
  }

  function extractNextContinuation(data) {
    const reloadDatas = findAllByKey(data, 'reloadContinuationData');
    for (const r of reloadDatas) {
      if (r.continuation) return { token: r.continuation, endpoint: 'notification/get_notification_menu' };
    }

    const nextDatas = findAllByKey(data, 'nextContinuationData');
    for (const nd of nextDatas) {
      if (nd.continuation) return { token: nd.continuation, endpoint: 'notification/get_notification_menu' };
    }

    const contItems = findAllByKey(data, 'continuationItemRenderer');
    for (const c of contItems) {
      const ep = c.continuationEndpoint;
      if (!ep) continue;
      if (ep.getNotificationMenuEndpoint?.ctoken) {
        return { token: ep.getNotificationMenuEndpoint.ctoken, endpoint: 'notification/get_notification_menu' };
      }
      const cmdToken = ep.continuationCommand?.token;
      if (cmdToken) {
        const apiUrl = ep.commandMetadata?.webCommandMetadata?.apiUrl || '';
        return {
          token: cmdToken,
          endpoint: apiUrl.includes('/browse') ? 'browse' : 'notification/get_notification_menu'
        };
      }
    }

    return null;
  }

  function extractNotifPayloadFromEndpoint(ep) {
    if (!ep || typeof ep !== 'object') return null;
    const payload = {};
    if (ep.notificationsMenuRequestType) payload.notificationsMenuRequestType = ep.notificationsMenuRequestType;
    if (ep.ctoken) payload.ctoken = ep.ctoken;
    if (ep.params) payload.params = ep.params;
    return Object.keys(payload).length > 0 ? payload : null;
  }

  function extractNotificationsFromDom(seenVideoIds = new Set()) {
    const items = [];
    const nodes = document.querySelectorAll('ytd-notification-renderer');
    for (const el of nodes) {
      const rawData = el.data || el.__data?.data;
      if (rawData) {
        const normalized = normalizeNotificationRenderer(rawData);
        if (normalized && !seenVideoIds.has(normalized.videoId)) {
          seenVideoIds.add(normalized.videoId);
          items.push(normalized);
          continue;
        }
      }

      const link = el.querySelector('a[href]');
      const videoInfo = parseVideoIdFromUrl(link?.getAttribute('href') || '');
      if (!videoInfo || seenVideoIds.has(videoInfo.videoId)) continue;
      seenVideoIds.add(videoInfo.videoId);

      const channelName = (el.querySelector('.title')?.textContent || '').trim();
      const rawMsg = (el.querySelector('.message')?.textContent || '').trim();
      const sentTimeText = (el.querySelector('.metadata')?.textContent || '').trim();
      const avatarImg = el.querySelector('#avatar img');
      const thumbImg = el.querySelector('.thumbnail-container img');
      const unreadEl = el.querySelector('#new');
      const isUnread = Boolean(
        unreadEl &&
        !unreadEl.hasAttribute('hidden') &&
        getComputedStyle(unreadEl).visibility !== 'hidden' &&
        getComputedStyle(unreadEl).display !== 'none'
      );

      items.push({
        notificationId: videoInfo.videoId,
        videoId: videoInfo.videoId,
        title: stripNotificationVerb(rawMsg) || rawMsg || 'Untitled Video',
        channelName,
        channelAvatar: avatarImg?.src || '',
        videoThumbnail: thumbImg?.src || `https://i.ytimg.com/vi/${encodeURIComponent(videoInfo.videoId)}/mqdefault.jpg`,
        sentTimeText,
        isUnread,
        isShort: videoInfo.isShort,
        isLive: Boolean(videoInfo.isLive || LIVE_TEXT_RE.test(rawMsg) || /\b(?:streamed|live)\b/i.test(sentTimeText)),
        url: videoInfo.isShort
          ? `/shorts/${encodeURIComponent(videoInfo.videoId)}`
          : `/watch?v=${encodeURIComponent(videoInfo.videoId)}`
      });
    }
    return items;
  }

  window.__QUICKLISTS_PARSERS__ = {
    LIVE_TEXT_RE,
    getText,
    getBestThumbnail,
    findAllByKey,
    parseCountNumber,
    extractBrowsePlaylistMetadata,
    stripNotificationVerb,
    parseNotificationText,
    parseVideoIdFromUrl,
    extractVideoFromNotification,
    detectLiveAndShort,
    normalizeNotificationRenderer,
    extractNotificationsFromData,
    extractNextContinuation,
    extractNotifPayloadFromEndpoint,
    extractNotificationsFromDom
  };
})();