(() => {
  if (window.QuickListsRender) return;

  const AMP = String.fromCharCode(38);
  const HTML_ESCAPES = {
    '&': AMP + 'amp;',
    '<': AMP + 'lt;',
    '>': AMP + 'gt;',
    '"': AMP + 'quot;',
    "'": AMP + '#39;'
  };

  const ICONS = {
    playlist: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h12M4 12h10M4 18h7"/><path d="M16 14l5 3-5 3v-6z" fill="currentColor" stroke="none"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0 2 5.3"/><path d="M20 4v7h-7"/></svg>',
    arrowRight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M18 15l-6-6-6 6"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
    eyeOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a21.77 21.77 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a21.8 21.8 0 0 1-2.16 3.19"/><path d="M1 1l22 22"/></svg>'
  };

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
  }

  function formatVideoCount(count) {
    if (typeof count !== 'number' || Number.isNaN(count)) return 'Playlist';
    return count === 1 ? '1 video' : `${count.toLocaleString()} videos`;
  }

  function getFavoritePlaylists(state) {
    const byId = new Map(state.playlists.map((p) => [p.id, p]));
    return state.favoriteIds.map((id) => byId.get(id)).filter(Boolean);
  }

  function getVideoMembershipSet(state, videoId) {
    let set = state.membershipByVideo.get(videoId);
    if (!set) {
      set = new Set();
      state.membershipByVideo.set(videoId, set);
    }
    return set;
  }

  function getVideoJustAddedSet(state, videoId) {
    let set = state.justAddedByVideo.get(videoId);
    if (!set) {
      set = new Set();
      state.justAddedByVideo.set(videoId, set);
    }
    return set;
  }

  function renderLauncherSection(state) {
    const favorites = getFavoritePlaylists(state);

    let bodyHtml = '';
    if (!state.playlistsLoaded && favorites.length === 0) {
      bodyHtml = `<div class="ql-launcher-grid">${'<div class="ql-skeleton ql-skeleton-pl"></div>'.repeat(4)}</div>`;
    } else if (favorites.length === 0) {
      bodyHtml = `
        <div class="ql-empty-card">
          <p class="ql-empty-title">Pick your favorite playlists</p>
          <p class="ql-empty-desc">Keep only the playlists you actually curate here—hide music or unused lists so everything stays calm and one click away.</p>
          <button class="ql-btn ql-btn--primary" type="button" data-action="open-favorites">
            ${ICONS.sliders}
            <span>Choose Favorite Playlists</span>
          </button>
        </div>`;
    } else {
      const cards = favorites
        .map((pl) => {
          const thumbHtml = pl.thumbnail
            ? `<img src="${escapeHtml(pl.thumbnail)}" alt="" loading="lazy" />`
            : ICONS.playlist;
          return `
            <a class="ql-playlist-card" href="${escapeHtml(pl.url)}" title="${escapeHtml(pl.title)}">
              <div class="ql-pl-thumb">${thumbHtml}</div>
              <div class="ql-pl-info">
                <div class="ql-pl-name">${escapeHtml(pl.title)}</div>
                <div class="ql-pl-meta">${escapeHtml(formatVideoCount(pl.videoCount))}</div>
              </div>
              <span class="ql-pl-arrow">${ICONS.arrowRight}</span>
            </a>`;
        })
        .join('');
      bodyHtml = `<div class="ql-launcher-grid">${cards}</div>`;
    }

    const isSpinning = state.loading || state.notifRetrying;

    return `
      <section class="ql-section" aria-label="Favorite Playlists">
        <div class="ql-section-head">
          <div class="ql-heading-group">
            <h2 class="ql-title">Favorite Playlists</h2>
            ${favorites.length ? `<span class="ql-count">${favorites.length}</span>` : ''}
          </div>
          <div class="ql-actions">
            <button class="ql-btn" type="button" data-action="open-favorites">
              ${ICONS.sliders}
              <span>${favorites.length ? 'Edit Favorites' : 'Choose Favorites'}</span>
            </button>
            <button
              class="ql-btn ql-btn--icon ${isSpinning ? 'ql-spinning' : ''}"
              type="button"
              data-action="refresh"
              title="Refresh playlists and notifications"
              aria-label="Refresh"
              ${state.loading ? 'disabled' : ''}
            >
              ${ICONS.refresh}
            </button>
          </div>
        </div>
        ${bodyHtml}
      </section>`;
  }

  function renderNotificationsSection(state) {
    const favorites = getFavoritePlaylists(state);
    const favIdSet = new Set(favorites.map((f) => f.id));

    const notDismissed = state.notifications.filter((n) => !state.dismissedIds.has(n.videoId));
    let hiddenShortsCount = 0;
    let hiddenLiveCount = 0;

    const visibleBase = notDismissed.filter((n) => {
      if (state.hideShorts && n.isShort) {
        hiddenShortsCount++;
        return false;
      }
      if (state.hideLivestreams && n.isLive) {
        hiddenLiveCount++;
        return false;
      }
      return true;
    });

    let savedCount = 0;
    for (const n of visibleBase) {
      if (Array.from(getVideoMembershipSet(state, n.videoId)).some((id) => favIdSet.has(id))) {
        savedCount++;
      }
    }
    const unsortedCount = visibleBase.length - savedCount;

    const filtered = visibleBase.filter((n) => {
      if (state.filterMode === 'all') return true;
      const inFav = Array.from(getVideoMembershipSet(state, n.videoId)).some((id) => favIdSet.has(id));
      return state.filterMode === 'saved' ? inFav : !inFav;
    });

    let listHtml = '';
    if ((!state.notificationsLoaded || state.notifRetrying) && state.notifications.length === 0) {
      listHtml = `<div class="ql-video-list">${'<div class="ql-skeleton ql-skeleton-vid"></div>'.repeat(3)}</div>`;
    } else if (state.notifError && notDismissed.length === 0) {
      listHtml = `
        <div class="ql-empty-card">
          <p class="ql-empty-title">Could not load notifications</p>
          <p class="ql-empty-desc">${escapeHtml(state.notifError)}</p>
          <button class="ql-btn ql-btn--primary" type="button" data-action="refresh">Retry</button>
        </div>`;
    } else if (notDismissed.length === 0) {
      listHtml = `
        <div class="ql-empty-card">
          <p class="ql-empty-title">No notification videos found</p>
          <p class="ql-empty-desc">Your recent and past upload notifications appear here ready for one-click sorting.</p>
          <div class="ql-actions" style="justify-content:center;">
            <button class="ql-btn" type="button" data-action="refresh">Refresh Notifications</button>
            ${
              state.dismissedIds.size > 0
                ? `<button class="ql-btn" type="button" data-action="restore-dismissed">Restore ${state.dismissedIds.size} dismissed</button>`
                : ''
            }
          </div>
        </div>`;
    } else if (visibleBase.length === 0) {
      listHtml = `
        <div class="ql-empty-card">
          <p class="ql-empty-title">All loaded notifications are hidden by filters</p>
          <p class="ql-empty-desc">Turn off Hide Shorts or Hide Live above, or load older notifications to see more videos.</p>
        </div>`;
    } else if (filtered.length === 0) {
      listHtml = `
        <div class="ql-empty-card">
          <p class="ql-empty-title">${state.filterMode === 'unsorted' ? 'All caught up' : 'No saved notification videos yet'}</p>
          <p class="ql-empty-desc">${
            state.filterMode === 'unsorted'
              ? 'Every visible video is already in at least one of your favorite playlists.'
              : 'Click any playlist button on a video to save it in one click.'
          }</p>
          <button class="ql-btn" type="button" data-filter="all">Show All (${visibleBase.length})</button>
        </div>`;
    } else {
      const rows = filtered
        .map((n) => {
          const memberSet = getVideoMembershipSet(state, n.videoId);
          const justAddedSet = getVideoJustAddedSet(state, n.videoId);
          const matchedFavCount = favorites.filter((pl) => memberSet.has(pl.id)).length;
          const hasJustAdded = favorites.some((pl) => justAddedSet.has(pl.id));

          let rowClass = 'ql-video-row';
          if (hasJustAdded) rowClass += ' ql-video-row--just-added';
          else if (matchedFavCount > 0) rowClass += ' ql-video-row--saved';

          let statusBadge = '';
          if (hasJustAdded) {
            statusBadge = '<span class="ql-status-badge ql-status-badge--just-added">Just added</span>';
          } else if (matchedFavCount > 0) {
            const label = matchedFavCount === 1 ? 'In playlist' : `In ${matchedFavCount} playlists`;
            statusBadge = `<span class="ql-status-badge ql-status-badge--saved">${label}</span>`;
          }

          const chipsHtml =
            favorites.length === 0
              ? `<button class="ql-chip" type="button" data-action="open-favorites">${ICONS.sliders}<span class="ql-chip-label">Choose favorite playlists to sort</span></button>`
              : favorites
                  .map((pl) => {
                    const key = `${n.videoId}::${pl.id}`;
                    const isBusy = state.busyKeys.has(key);
                    const isJustAdded = justAddedSet.has(pl.id);
                    const isIn = memberSet.has(pl.id);

                    let chipClass = 'ql-chip';
                    if (isJustAdded) chipClass += ' ql-chip--just-added';
                    else if (isIn) chipClass += ' ql-chip--in';
                    if (isBusy) chipClass += ' ql-chip--busy';

                    const icon = isIn || isJustAdded ? ICONS.check : ICONS.plus;
                    const tip = isIn ? `In "${pl.title}" — click to remove` : `Add to "${pl.title}"`;

                    return `
                      <button
                        class="${chipClass}"
                        type="button"
                        data-video-id="${escapeHtml(n.videoId)}"
                        data-playlist-id="${escapeHtml(pl.id)}"
                        title="${escapeHtml(tip)}"
                        ${isBusy ? 'disabled' : ''}
                      >
                        ${icon}
                        <span class="ql-chip-label">${escapeHtml(pl.title)}</span>
                      </button>`;
                  })
                  .join('');

          const metaParts = [];
          if (n.channelAvatar) {
            metaParts.push(`<img class="ql-channel-avatar" src="${escapeHtml(n.channelAvatar)}" alt="" loading="lazy" />`);
          }
          if (n.channelName) metaParts.push(`<span>${escapeHtml(n.channelName)}</span>`);
          if (n.channelName && n.sentTimeText) metaParts.push('<span class="ql-meta-sep">•</span>');
          if (n.sentTimeText) metaParts.push(`<span>${escapeHtml(n.sentTimeText)}</span>`);

          const thumbBadge = n.isLive
            ? '<span class="ql-live-badge">Live</span>'
            : n.isShort
            ? '<span class="ql-short-badge">Short</span>'
            : '';

          return `
            <article class="${rowClass}">
              <a class="ql-video-thumb-wrap" href="${escapeHtml(n.url)}" title="${escapeHtml(n.title)}">
                <img class="ql-video-thumb" src="${escapeHtml(n.videoThumbnail)}" alt="" loading="lazy" />
                ${n.isUnread ? '<span class="ql-unread-dot" title="New notification"></span>' : ''}
                ${thumbBadge}
              </a>
              <div class="ql-video-body">
                <div class="ql-video-top">
                  <a class="ql-video-title" href="${escapeHtml(n.url)}">${escapeHtml(n.title)}</a>
                  <div class="ql-video-top-right">
                    ${statusBadge}
                    <button
                      class="ql-dismiss-btn"
                      type="button"
                      data-dismiss-id="${escapeHtml(n.videoId)}"
                      title="Hide from this list"
                      aria-label="Hide video from list"
                    >
                      ${ICONS.close}
                    </button>
                  </div>
                </div>
                <div class="ql-video-meta">${metaParts.join('')}</div>
                <div class="ql-chip-grid">${chipsHtml}</div>
              </div>
            </article>`;
        })
        .join('');

      listHtml = `<div class="ql-video-list">${rows}</div>`;
    }

    const loadMoreHtml = state.nextCtoken
      ? `
        <div class="ql-load-more-wrap">
          <button class="ql-btn" type="button" data-action="load-more" ${state.loadingMore ? 'disabled' : ''}>
            ${state.loadingMore ? 'Loading more...' : 'Load older notifications'}
          </button>
        </div>`
      : '';

    const shortsLabel = state.hideShorts && hiddenShortsCount > 0 ? `Hide Shorts (${hiddenShortsCount})` : 'Hide Shorts';
    const liveLabel = state.hideLivestreams && hiddenLiveCount > 0 ? `Hide Live (${hiddenLiveCount})` : 'Hide Live';

    return `
      <section class="ql-section" aria-label="Notification Videos">
        <div class="ql-section-head">
          <div class="ql-heading-group">
            <h2 class="ql-title">Notification Inbox</h2>
            ${visibleBase.length ? `<span class="ql-count">${unsortedCount} unsorted</span>` : ''}
          </div>
          <div class="ql-inbox-controls">
            <div class="ql-filters" role="tablist" aria-label="Filter notifications">
              <button class="ql-filter-btn ${state.filterMode === 'all' ? 'ql-filter-btn--active' : ''}" type="button" data-filter="all">All (${visibleBase.length})</button>
              <button class="ql-filter-btn ${state.filterMode === 'unsorted' ? 'ql-filter-btn--active' : ''}" type="button" data-filter="unsorted">Unsorted (${unsortedCount})</button>
              <button class="ql-filter-btn ${state.filterMode === 'saved' ? 'ql-filter-btn--active' : ''}" type="button" data-filter="saved">Saved (${savedCount})</button>
            </div>
            <div class="ql-toggles">
              <button
                class="ql-toggle-pill ${state.hideShorts ? 'ql-toggle-pill--active' : ''}"
                type="button"
                data-toggle="shorts"
                aria-pressed="${state.hideShorts}"
                title="Remember preference to hide YouTube Shorts"
              >
                ${state.hideShorts ? ICONS.eyeOff : ''}
                <span>${shortsLabel}</span>
              </button>
              <button
                class="ql-toggle-pill ${state.hideLivestreams ? 'ql-toggle-pill--active' : ''}"
                type="button"
                data-toggle="livestreams"
                aria-pressed="${state.hideLivestreams}"
                title="Remember preference to hide livestreams"
              >
                ${state.hideLivestreams ? ICONS.eyeOff : ''}
                <span>${liveLabel}</span>
              </button>
            </div>
          </div>
        </div>
        ${listHtml}
        ${loadMoreHtml}
      </section>`;
  }

  function renderApp(appEl, state) {
    if (!appEl) return;

    if (state.error && !state.playlists.length && !state.notifications.length) {
      appEl.innerHTML = `
        <section class="ql-section">
          <div class="ql-empty-card">
            <p class="ql-empty-title">${
              state.error.code === 'NOT_LOGGED_IN'
                ? 'Sign in to YouTube to use QuickLists'
                : 'Could not load YouTube data'
            }</p>
            <p class="ql-empty-desc">${escapeHtml(state.error.message)}</p>
            <button class="ql-btn ql-btn--primary" type="button" data-action="refresh">Try Again</button>
          </div>
        </section>`;
      return;
    }

    appEl.innerHTML = renderLauncherSection(state) + renderNotificationsSection(state);
  }

  function getOrderedModalItems(state) {
    const query = state.modalSearch.trim().toLowerCase();
    const byId = new Map(state.playlists.map((p) => [p.id, p]));
    const draftSet = new Set(state.modalDraftIds);
    const selected = state.modalDraftIds.map((id) => byId.get(id)).filter(Boolean);
    const unselected = state.playlists.filter((p) => !draftSet.has(p.id));
    const combined = [...selected, ...unselected];
    return query ? combined.filter((p) => p.title.toLowerCase().includes(query)) : combined;
  }

  function buildModalListHtml(state) {
    const items = getOrderedModalItems(state);
    const draftSet = new Set(state.modalDraftIds);

    if (items.length === 0) {
      return `<div class="ql-empty-card" style="margin:8px;border:none;background:transparent;">No playlists match "${escapeHtml(state.modalSearch)}".</div>`;
    }

    return items
      .map((pl) => {
        const checked = draftSet.has(pl.id);
        const orderIdx = checked ? state.modalDraftIds.indexOf(pl.id) : -1;
        const canReorder = checked && !state.modalSearch.trim();
        const orderControls = canReorder
          ? `<span class="ql-order-btns">
              <button class="ql-order-btn" type="button" data-order-dir="up" data-playlist-id="${escapeHtml(pl.id)}" title="Move up" ${orderIdx <= 0 ? 'disabled' : ''}>${ICONS.up}</button>
              <button class="ql-order-btn" type="button" data-order-dir="down" data-playlist-id="${escapeHtml(pl.id)}" title="Move down" ${orderIdx >= state.modalDraftIds.length - 1 ? 'disabled' : ''}>${ICONS.down}</button>
            </span>`
          : '';

        return `
          <div class="ql-modal-item ${checked ? 'ql-modal-item--checked' : ''}" data-modal-playlist-id="${escapeHtml(pl.id)}" role="checkbox" aria-checked="${checked}">
            <span class="ql-check">${checked ? ICONS.check : ''}</span>
            <span class="ql-modal-item-name">${escapeHtml(pl.title)}</span>
            ${pl.videoCount !== null ? `<span class="ql-modal-item-meta">${pl.videoCount}</span>` : ''}
            ${orderControls}
          </div>`;
      })
      .join('');
  }

  function renderModal(modalLayerEl, state) {
    if (!modalLayerEl) return;
    if (!state.modalOpen) {
      modalLayerEl.innerHTML = '';
      return;
    }

    modalLayerEl.innerHTML = `
      <div class="ql-modal-backdrop" data-action="backdrop-close">
        <div class="ql-modal" role="dialog" aria-modal="true" aria-label="Choose Favorite Playlists">
          <div class="ql-modal-head">
            <div>
              <h3 class="ql-modal-title">Favorite Playlists</h3>
              <p class="ql-modal-sub">Selected playlists appear at the top and as one-click sort buttons.</p>
            </div>
            <button class="ql-btn ql-btn--icon" type="button" data-action="close-modal" aria-label="Close">
              ${ICONS.close}
            </button>
          </div>
          <div class="ql-modal-search-wrap">
            <input
              class="ql-modal-search"
              type="search"
              placeholder="Filter your playlists..."
              value="${escapeHtml(state.modalSearch)}"
              aria-label="Filter playlists"
            />
          </div>
          <div class="ql-modal-list">${buildModalListHtml(state)}</div>
          <div class="ql-modal-foot">
            <span class="ql-modal-count">${state.modalDraftIds.length} selected</span>
            <div class="ql-actions">
              <button class="ql-btn" type="button" data-action="close-modal">Cancel</button>
              <button class="ql-btn ql-btn--primary" type="button" data-action="save-modal">Save Favorites</button>
            </div>
          </div>
        </div>
      </div>`;

    const searchInput = modalLayerEl.querySelector('.ql-modal-search');
    if (searchInput) searchInput.focus();
  }

  function updateModalListOnly(modalLayerEl, state) {
    if (!modalLayerEl) return;
    const listEl = modalLayerEl.querySelector('.ql-modal-list');
    const countEl = modalLayerEl.querySelector('.ql-modal-count');
    if (listEl) listEl.innerHTML = buildModalListHtml(state);
    if (countEl) countEl.textContent = `${state.modalDraftIds.length} selected`;
  }

  window.QuickListsRender = {
    getFavoritePlaylists,
    getVideoMembershipSet,
    getVideoJustAddedSet,
    renderApp,
    renderModal,
    updateModalListOnly
  };
})();