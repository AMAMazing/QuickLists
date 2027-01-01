(() => {
  if (window.__QUICKLISTS_BELL__) return;
  const P = window.__QUICKLISTS_PARSERS__;
  if (!P) return;

  const SILENT_CLASS = 'ql-silent-notif-sync';
  let activeSyncPromise = null;
  let activeWaiter = null;
  let cleanupTimer = null;
  let cleanupObserver = null;
  let cleanupPointerHandler = null;
  let lastAttemptAt = 0;
  let lastBellClickAt = 0;

  function getBellRenderer() {
    return document.querySelector('ytd-notification-topbar-button-renderer');
  }

  function getBellButton() {
    const bell = getBellRenderer();
    if (!bell) return null;
    return (
      bell.querySelector('button#button') ||
      bell.querySelector('button.yt-spec-button-shape-next') ||
      bell.querySelector('button') ||
      bell.querySelector('#icon') ||
      null
    );
  }

  function getHydratedBellButton() {
    const bell = getBellRenderer();
    if (!bell) return null;
    const btn = getBellButton();
    if (!btn) return null;
    const hasData = Boolean(bell.data || bell.__data?.data || window.ytInitialData);
    const rect = btn.getBoundingClientRect();
    return hasData && rect.width > 0 && rect.height > 0 ? btn : null;
  }

  function isDropdownOpen(dd) {
    if (!dd) return false;
    if (dd.opened === true) return true;
    if (dd.getAttribute('aria-hidden') === 'true') return false;
    try {
      return window.getComputedStyle(dd).display !== 'none';
    } catch (_) {
      return dd.style.display !== 'none';
    }
  }

  function getOpenDropdowns() {
    const open = [];
    for (const dd of document.querySelectorAll('ytd-popup-container tp-yt-iron-dropdown')) {
      if (isDropdownOpen(dd)) open.push(dd);
    }
    return open;
  }

  function closeOpenDropdowns() {
    const open = getOpenDropdowns();
    for (const dd of open) {
      try {
        if (typeof dd.close === 'function') dd.close();
        else dd.opened = false;
      } catch (_) {}
      try {
        if (isDropdownOpen(dd)) {
          dd.opened = false;
          dd.setAttribute('aria-hidden', 'true');
          dd.style.display = 'none';
        }
      } catch (_) {}
    }
    return open.length > 0;
  }

  function clearCleanupGuards() {
    if (cleanupTimer) {
      clearTimeout(cleanupTimer);
      cleanupTimer = null;
    }
    if (cleanupObserver) {
      cleanupObserver.disconnect();
      cleanupObserver = null;
    }
    if (cleanupPointerHandler) {
      window.removeEventListener('pointerdown', cleanupPointerHandler, true);
      cleanupPointerHandler = null;
    }
  }

  function finishSilentUi({ closeNow = true, bellBtn = null, prevActive = null } = {}) {
    clearCleanupGuards();
    if (!closeNow) {
      document.documentElement?.classList.remove(SILENT_CLASS);
      return;
    }

    const restoreFocus = () => {
      try {
        if (bellBtn && document.activeElement === bellBtn) bellBtn.blur();
        if (
          prevActive &&
          prevActive !== bellBtn &&
          prevActive !== document.body &&
          typeof prevActive.focus === 'function' &&
          document.contains(prevActive)
        ) {
          prevActive.focus({ preventScroll: true });
        }
      } catch (_) {}
    };

    cleanupPointerHandler = (e) => {
      if (!e.isTrusted) return;
      const bell = getBellRenderer();
      if (bell && e.target instanceof Node && bell.contains(e.target)) {
        clearCleanupGuards();
        document.documentElement?.classList.remove(SILENT_CLASS);
      }
    };
    window.addEventListener('pointerdown', cleanupPointerHandler, true);

    closeOpenDropdowns();
    restoreFocus();

    const popupContainer = document.querySelector('ytd-popup-container');
    if (popupContainer) {
      cleanupObserver = new MutationObserver(() => {
        if (getOpenDropdowns().length > 0) {
          closeOpenDropdowns();
          restoreFocus();
        }
      });
      cleanupObserver.observe(popupContainer, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'aria-hidden', 'opened']
      });
    }

    let ticks = 0;
    const settle = () => {
      ticks++;
      closeOpenDropdowns();
      restoreFocus();
      if (ticks < 4) {
        cleanupTimer = setTimeout(settle, 45);
      } else {
        clearCleanupGuards();
        closeOpenDropdowns();
        document.documentElement?.classList.remove(SILENT_CLASS);
        restoreFocus();
      }
    };
    cleanupTimer = setTimeout(settle, 45);
  }

  function waitForBellButton(timeoutMs = 3500) {
    const existing = getHydratedBellButton();
    if (existing) return Promise.resolve(existing);

    return new Promise((resolve) => {
      let done = false;
      const finish = (btn) => {
        if (done) return;
        done = true;
        obs.disconnect();
        clearInterval(poller);
        clearTimeout(timer);
        resolve(btn);
      };
      const check = () => {
        const btn = getHydratedBellButton();
        if (btn) finish(btn);
      };
      const obs = new MutationObserver(check);
      try {
        obs.observe(document.documentElement || document, { childList: true, subtree: true });
      } catch (_) {}
      const poller = setInterval(check, 35);
      const timer = setTimeout(() => finish(getBellButton()), timeoutMs);
    });
  }

  function notifyNetworkRequestStarted() {
    if (activeWaiter) activeWaiter.requestStarted = true;
  }

  function notifyNetworkNotifications(notifications, nextCtoken) {
    if (activeWaiter && Array.isArray(notifications) && notifications.length > 0) {
      activeWaiter.resolve({ notifications, nextCtoken: nextCtoken || null });
    }
  }

  function isExpectingFreshBellResponse() {
    return Boolean(activeWaiter) || Date.now() - lastBellClickAt < 3000;
  }

  async function triggerSilentBellSync({ force = false, waitMs = 3000 } = {}) {
    if (activeSyncPromise) return activeSyncPromise;
    if (!force && Date.now() - lastAttemptAt < 4000) return null;

    activeSyncPromise = (async () => {
      const btn = await waitForBellButton(waitMs);
      if (!btn || getOpenDropdowns().length > 0) return null;

      lastAttemptAt = Date.now();
      clearCleanupGuards();

      const prevActive = document.activeElement;
      let userAborted = false;
      let settled = false;
      let domPoller = null;
      let hardTimer = null;

      const onTrustedPointerDown = (e) => {
        if (!e.isTrusted) return;
        const bell = getBellRenderer();
        if (bell && e.target instanceof Node && bell.contains(e.target)) {
          userAborted = true;
          if (activeWaiter) activeWaiter.resolve(null);
          finishSilentUi({ closeNow: false });
        }
      };

      const result = await new Promise((resolve) => {
        const done = (val) => {
          if (settled) return;
          settled = true;
          activeWaiter = null;
          if (domPoller) clearInterval(domPoller);
          if (hardTimer) clearTimeout(hardTimer);
          window.removeEventListener('pointerdown', onTrustedPointerDown, true);
          resolve(val);
        };

        activeWaiter = { requestStarted: false, resolve: done };
        window.addEventListener('pointerdown', onTrustedPointerDown, true);
        document.documentElement?.classList.add(SILENT_CLASS);

        lastBellClickAt = Date.now();
        try {
          btn.click();
        } catch (_) {
          done(null);
          return;
        }

        const clickAt = Date.now();
        domPoller = setInterval(() => {
          if (!activeWaiter?.requestStarted && Date.now() - clickAt >= 180) {
            const domItems = P.extractNotificationsFromDom(new Set());
            if (domItems.length > 0) {
              done({ notifications: domItems, nextCtoken: null });
            }
          }
        }, 45);

        hardTimer = setTimeout(() => {
          const domItems = P.extractNotificationsFromDom(new Set());
          done(domItems.length > 0 ? { notifications: domItems, nextCtoken: null } : null);
        }, 2500);
      });

      if (!userAborted) {
        finishSilentUi({ closeNow: true, bellBtn: btn, prevActive });
      }
      return result;
    })().finally(() => {
      activeSyncPromise = null;
    });

    return activeSyncPromise;
  }

  window.__QUICKLISTS_BELL__ = {
    getBellRenderer,
    getBellButton,
    getHydratedBellButton,
    waitForBellButton,
    notifyNetworkRequestStarted,
    notifyNetworkNotifications,
    isExpectingFreshBellResponse,
    triggerSilentBellSync
  };
})();