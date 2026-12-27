# QuickLists for YouTube

A calm, dark-mode Chrome extension (Manifest V3) built for YouTube users who keep their Home feed empty (for example, with the **Unhook** extension's *Hide Home Feed* setting).

## What It Does

1. **Favorite Playlists Launcher (Top of YouTube Home)**
   - Displays only your chosen favorite playlists in a compact grid so they fit cleanly on screen at once.
   - Click any playlist card to open it directly.
   - Click **Edit Favorites** to search, select, and reorder which YouTube playlists appear.

2. **One-Click Notification Video Sorter (Below the Launcher)**
   - Pulls your YouTube notification videos directly onto the Home screen.
   - Shows a compact row of your favorite playlist buttons right inside each video card—click once to add (and click again to remove).
   - Clearly highlights videos that are **already in a playlist** (calm blue badge & checkmark) versus **just added** (emerald badge & animated checkmark).
   - Includes **All / Unsorted / Saved** filters, hover-to-dismiss, and **Load older notifications**.

3. **Home Screen Only & Unhook-Friendly**
   - Mounts cleanly inside YouTube's `ytd-page-manager` with an isolated Shadow DOM so it works seamlessly alongside Unhook's *Hide Home Feed*.
   - Automatically hides itself whenever you watch a video, open a playlist, or visit any other YouTube page.

## Load in Chrome (Developer Mode)

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this `QuickLists` folder.
4. Visit `https://www.youtube.com/` while signed into YouTube and click **Choose Favorite Playlists**.

## Architecture

- `manifest.json` — Manifest V3 configuration using dual-world content scripts (`MAIN` + `ISOLATED`) and `chrome.storage`.
- `src/bridge.js` — Runs in YouTube's `MAIN` world to communicate with YouTube's authenticated InnerTube endpoints using your active browser session (no API keys or OAuth setup required).
- `src/api.js` — Promise-based `postMessage` client and `chrome.storage` settings layer.
- `src/content.js` & `src/styles.css` — Shadow DOM dashboard UI, favorites picker modal, and YouTube SPA route handling.
- `popup.html`, `popup.css`, `popup.js` — Extension toolbar popup to toggle QuickLists on/off, restore dismissed videos, or jump straight to favorites management.