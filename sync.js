/*!
 * TypingMind Drive Sync
 * v1.6.1
 *
 * A focused Google Drive sync for TypingMind. Designed to run safely alongside
 * TypingMind's own Cloud Sync and alongside other extensions.
 *
 * Design notes
 * ------------
 * 1. Content-addressed storage. Every item is stored in Drive as `blob_<hash>`
 *    where <hash> is a SHA-256 of the item's plaintext. Unchanged items are
 *    never re-uploaded, identical items across keys are stored once, and a
 *    snapshot is just a copy of the manifest (instant, no data duplication).
 *
 * 2. Flat folder + one index. Listing the sync folder gives a name -> fileId
 *    map, which is kept and reused. Every read/write after that is a single
 *    API call. No per-file path resolution.
 *
 * 3. Verified native chat deletions use a fast path after checking the saved
 *    version and final absence. Otherwise, an item must be absent from the local
 *    database across two separate scans, at least 90s apart, on a scan that
 *    passed a consistency check, before a tombstone is created. A ratio guard
 *    aborts the whole thing if a large share of items vanish at once. This is
 *    what makes it safe to leave TypingMind's native sync switched on.
 *
 * 4. Real key derivation. PBKDF2-SHA256 (310k iterations) over a random salt,
 *    AES-256-GCM payloads, deflate-raw compression. A verifier blob detects a
 *    wrong passphrase before anything is written.
 *
 * 5. Plays nice with other extensions. Injects no global styles, uses its own
 *    element id (workspace-tab-drivesync), and never rewrites another
 *    extension's DOM.
 *
 * What changed in 1.2.0 (the half-written-reply bug)
 * --------------------------------------------------
 * a. Change detection now measures the item's real content. The old quick
 *    check looked at updatedAt, the message count and the last message's id.
 *    None of those move while a reply is streaming in, so a chat captured
 *    half-written stayed "unchanged" forever and the finished answer never
 *    reached the other devices.
 *
 * b. Items still being written are held back. Anything whose content moves
 *    during a short settle window is skipped and retried a few seconds later,
 *    so a half-finished reply is never published in the first place.
 *
 * c. Pull and push are decided by one function, so an item can never be pulled
 *    and pushed in the same cycle. When both sides carry the same timestamp,
 *    the larger payload wins, which is always the complete version rather than
 *    the truncated one.
 *
 * d. The manifest is rebuilt from what this device actually holds after the
 *    pulls, not from the pre-pull scan. The old code republished its own stale
 *    copy of anything it had just pulled, which is what dragged the truncated
 *    version back onto the device that had the good one.
 *
 * f. Long-lived Google access. Google's browser token flow only ever grants
 *    an hour at a time and its own docs say a new token "must be obtained by
 *    calling requestAccessToken() from a user-driven event", which is why it
 *    kept asking you to sign in. Add your OAuth client secret and the
 *    extension switches to the authorization-code flow, keeps a refresh token
 *    on the device, and renews its own access silently and indefinitely. Leave
 *    the secret empty and nothing changes.
 *
 * What changed in 1.4.0
 * ---------------------
 * - Update compatible TypingMind chat views and settings after committed pulls.
 * - Hold incoming changes to a chat while it is generating or being edited.
 * - Keep a manual refresh fallback for unsupported app versions/records.
 * - Overlap remote reads with scans and reuse verified download fingerprints.
 * - Show Google account storage usage without requesting additional permission.
 *
 * What changed in 1.4.1
 * ---------------------
 * - Allow automatic checks every 10 seconds and show the saved interval.
 * - Keep the existing 90-second deletion safety window and sync protections.
 *
 * What changed in 1.5.0
 * ---------------------
 * - Sync after native chat saves; probe Drive metadata every 2s on active pages.
 * - Display downloaded changes before waiting for uploads or housekeeping.
 * - Propagate verified native deletions quickly; retain quorum for missing data.
 * - Prefer a visible tab and queue saves that arrive during an existing sync.
 *
 * What changed in 1.5.1
 * ---------------------
 * - Reuse verified encryption setup only while Drive confirms its version.
 * - Preserve local edits made during downloads and retry failed publication.
 * - Release database connections for app upgrades and reject incomplete reads.
 * - Recheck native save hooks and avoid redundant settings-triggered sync work.
 *
 * What changed in 1.5.2
 * ---------------------
 * - Keep a finished answer when another device writes an older copy of the
 *   sync list over it at the same moment (a lost update). The device that
 *   published it now recognises the stale copy and publishes its version again
 *   instead of reverting its own chat.
 * - Time out network requests that never finish, so a phone that woke up or
 *   switched networks recovers by itself instead of stopping until a reload.
 *   Short connection drops are retried in about a second for safe requests.
 * - Publish a chat as soon as its own view reports it has finished, instead of
 *   waiting the extra 1.2s settle pause meant for replies still streaming.
 * - Check Drive for changes every second on the active page, check the folder
 *   and list it at the same time, and skip re-downloading the sync list when
 *   Drive confirms it has not changed.
 *
 * What changed in 1.5.3
 * ---------------------
 * - Memory fix. Every sync reads the whole chat library, and 1.5.0 started a
 *   sync after every chat save, window focus and held-back reply, as often as
 *   every 2 seconds. On a big library that kept the active tab re-reading
 *   everything almost nonstop, a likely driver of 2-3 GB TypingMind tabs
 *   (Chrome shows "Out of Memory" when two such tabs share one process).
 * - Automatic syncs now rest between runs: at least 15 seconds, or 3x as long
 *   as the last sync took, whichever is longer. Bursts of saves still coalesce
 *   into one sync. Manual "Sync now", "Recheck" and the first sync after load
 *   are not delayed.
 * - The library is read 25 records at a time instead of 100, which cuts the
 *   memory peak of each read.
 * - Nothing about what gets synced, conflict handling or deletion safety
 *   changed. The only cost: a change usually takes about 15 seconds longer to
 *   reach your other devices (up to 2 minutes right after a very slow sync).
 *
 * What changed in 1.6.0
 * ---------------------
 * Phone panel
 * - The panel stays between the status bar and the navigation buttons, also
 *   with Chrome drawing behind them, and its text is larger.
 *
 * Speed and memory
 * - A sync now reads only the chats that were saved since the last one. Every
 *   write to TypingMind's database is noted (see "Change notes"), so there is
 *   no need to re-read the whole library to find out what changed. A full read
 *   still runs in the background every 15 minutes as a safety net, and skips
 *   large attachments nothing has touched.
 * - With that cost gone, the 15-second rest between syncs is down to about two
 *   seconds, so finished replies reach other devices much sooner.
 * - The Drive folder is no longer listed on every sync. One small request asks
 *   whether the sync list moved.
 * - The device that uploads a reply notes where the file is, so the others go
 *   straight to it. Google's own list can run a few seconds behind.
 * - This device's own upload no longer triggers a second sync, and the stamp
 *   TypingMind's cloud sync puts on a chat no longer uploads it twice.
 * - A setting that keeps changing (message draft, scroll position) goes up once
 *   a minute at most. What is still waiting goes up when you leave the app.
 *
 * Fixes
 * - The never-sync list is built in, and "Pull cloud over local" and snapshot
 *   restores respect it. They used to overwrite those settings.
 * - A new or reset device takes your folders, plugins and other settings from
 *   Drive. It used to replace them everywhere with TypingMind's defaults.
 * - Restoring a snapshot sticks. Another device could delete the restored
 *   chats again.
 * - A chat both devices already had is now tracked, so deleting it works. It
 *   used to come back.
 * - A setting that was removed and later set again syncs again.
 * - Two open tabs share one set of notes, so the older tab can't undo a change.
 * - TypingMind's new cloud-sync bookkeeping (SYNC_BASE_...) stays local.
 * - One missing file can't keep every device syncing forever, and a device that
 *   still has the content puts the file back.
 * - Two devices changing the same chat at the same moment: the newest change
 *   wins. It used to depend on which device uploaded last.
 * - An incomplete answer from Google can't start a second sync list next to the
 *   real one, and an app that was frozen in the background can't write its old
 *   list over a newer one.
 * - All devices share one daily snapshot, so the last 7 cover a whole week.
 *
 * What changed in 1.6.1
 * ---------------------
 * - The text of the phone panel is one step smaller. Nothing else changed.
 *
 * Setup: paste this URL into TypingMind > Settings > Extensions, then open the
 * "Sync" tab in the sidebar and fill in a Google Client ID and a passphrase.
 */

(function () {
  "use strict";

  if (window.__tmDriveSync) {
    console.warn("[TMDS] Already loaded; ignoring duplicate injection.");
    return;
  }
  window.__tmDriveSync = true;

  /**
   * This same page is used as the OAuth redirect target, so a copy of the app
   * loads inside the sign-in popup for a moment. When that happens, hand the
   * authorization code back to the window that opened us and close, before
   * anything else in this file runs.
   */
  try {
    const q = new URLSearchParams(window.location.search);
    const st = q.get("state") || "";
    if (window.opener && st.indexOf("tmds-oauth-") === 0) {
      window.opener.postMessage(
        {
          __tmdsOauth: true,
          state: st,
          code: q.get("code") || "",
          error: q.get("error") || "",
        },
        window.location.origin
      );
      window.close();
      return;
    }
  } catch {
    /* not a popup, or no access to the opener: carry on as normal */
  }

  /* ===================================================================== */
  /* Constants                                                              */
  /* ===================================================================== */

  const VERSION = "1.6.1";
  const TAG = "[TMDS]";

  const DB_NAME = "keyval-store";
  const DB_STORE = "keyval";

  const FOLDER_NAME = "TypingMind Drive Sync";
  const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
  const GIS_SRC = "https://accounts.google.com/gsi/client";

  const API = "https://www.googleapis.com/drive/v3";
  const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
  const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
  const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
  const OAUTH_STATE_PREFIX = "tmds-oauth-";

  const MANIFEST = "manifest.json";
  const KEYINFO = "keyinfo.json";
  const BLOB_PREFIX = "blob_";
  const SNAP_PREFIX = "snap_";

  const PBKDF2_ITERATIONS = 310000;
  const VERIFIER_TEXT = "tmds-verifier-v1";

  // Bumped whenever the change-detection fingerprint format changes. A mismatch
  // forces one full re-check so stale hashes recorded by an older build cannot
  // survive the upgrade.
  const SIGNATURE_SCHEME = 2;

  // Local storage keys. All of these are excluded from sync.
  const K = {
    clientId: "tmds_client_id",
    clientSecret: "tmds_client_secret",
    refresh: "tmds_refresh",
    redirectUri: "tmds_redirect_uri",
    passphrase: "tmds_passphrase",
    interval: "tmds_interval",
    enabled: "tmds_enabled",
    exclusions: "tmds_exclusions",
    token: "tmds_token",
    state: "tmds_state",
    folderId: "tmds_folder_id",
    debug: "tmds_debug",
    autoSnapshot: "tmds_auto_snapshot",
    refreshNotice: "tmds_refresh_notice",
    stateRev: "tmds_state_rev",
    lastRun: "tmds_last_run",
    core: "tmds_core_files",
  };

  // Deletion safety.
  const DELETE_MIN_AGE_MS = 90 * 1000; // must be missing this long
  const DELETE_MIN_SIGHTINGS = 2; // across at least this many scans
  const DELETE_RATIO_LIMIT = 0.5; // more than half missing at once is suspect
  const DELETE_ABSOLUTE_FLOOR = 5; // ...once at least this many are missing
  const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

  const GC_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
  const GC_GRACE_MS = 24 * 60 * 60 * 1000; // don't reap very new blobs
  const AUTO_SNAPSHOT_INTERVAL_MS = 24 * 60 * 60 * 1000;
  const AUTO_SNAPSHOT_KEEP = 7;
  const MIN_SYNC_INTERVAL_SECONDS = 10;

  // Access-token upkeep. Renewing well before expiry means a sync never has to
  // stop and ask for anything.
  const TOKEN_EARLY_RENEW_MS = 5 * 60 * 1000;
  const TOKEN_WATCH_MS = 60 * 1000;
  const AUTH_RETRY_MS = 5 * 60 * 1000;
  const SIGNIN_TIMEOUT_MS = 3 * 60 * 1000;

  // Reading the library (1.6.0). A quick sync reads only what the change notes
  // point at. The safety net behind them is a full read of every normal-sized
  // record, plus now and then a complete one that includes the big attachments.
  const FULL_SCAN_INTERVAL_MS = 15 * 60 * 1000;
  const COMPLETE_SCAN_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
  const FULL_SCAN_AFTER_LOAD_MS = 45 * 1000; // let the page settle in first
  // The first sync waits for TypingMind to be up, so incoming chats can be
  // shown without a refresh. Usually about two seconds, never longer than six.
  const FIRST_SYNC_MIN_WAIT_MS = 1500;
  const FIRST_SYNC_MAX_WAIT_MS = 6000;
  const BIG_ITEM_BYTES = 3 * 1024 * 1024;
  // Records held in memory at once, and how long a read may hog the page.
  const BATCH_MAX_ITEMS = 25;
  const BATCH_MAX_BYTES = 4 * 1024 * 1024;
  const BATCH_GUESS_BYTES = 200 * 1024; // for records not measured yet
  const YIELD_AFTER_MS = 12;
  const UPLOAD_CONCURRENCY = 4;
  const DOWNLOAD_CONCURRENCY = 6;

  // Publishing safety. Nothing that is still being written gets uploaded.
  const SETTLE_DELAY_MS = 1200; // pause before re-reading a changed item
  const SETTLE_MAX_SKIPS = 8; // never stall an item forever
  const FOLLOWUP_BASE_MS = 2000; // re-check soon after something was held back...
  const FOLLOWUP_MAX_MS = 60000; // ...then less and less often while it stays stuck
  const REPLY_HOLD_MAX_MS = 3 * 60 * 1000; // a reply this long goes up before it ends
  const SETTING_REPEAT_MS = 60 * 1000; // a setting that keeps changing: once a minute

  // Rest between automatic syncs. Quick syncs are cheap, so they only pause
  // briefly. Syncs that read the whole library keep the longer rest from
  // 1.5.3, because back-to-back full reads keep huge chats flowing through
  // memory nonstop.
  const QUICK_SYNC_GAP_MS = 1500;
  const QUICK_SYNC_MAX_GAP_MS = 10000;
  const AUTO_SYNC_MIN_GAP_MS = 15000;
  const AUTO_SYNC_COST_FACTOR = 3;
  const AUTO_SYNC_MAX_GAP_MS = 120000; // a slow network run never pauses sync longer

  // Network deadlines. A request that never answers (common right after a
  // phone wakes up or switches networks) would otherwise hold the sync lock
  // forever. Large transfers get extra time on top, at a very slow 25 KB/s.
  const REQUEST_TIMEOUT_MS = 20000;
  const PROBE_TIMEOUT_MS = 5000;
  const CHECK_TIMEOUT_MS = 8000; // small metadata requests at the start of a sync
  const TRANSFER_FLOOR_BYTES_PER_MS = 25;
  const PROBE_EVERY_MS = 1000;
  // Nobody touched the page for a while: ask Drive less often, save battery.
  const PROBE_IDLE_AFTER_MS = 3 * 60 * 1000;
  const PROBE_IDLE_EVERY_MS = 5000;
  // How long the list of files in the Drive folder may be reused.
  const LIST_MAX_AGE_MS = 15 * 60 * 1000;
  // Google's list can run a little behind: a file uploaded seconds ago may not
  // be in it yet. For this long, files count as "too new to be sure".
  const RECENT_FILE_MS = 10 * 60 * 1000;
  const RECENT_FILE_MAX = 60;
  const MISSING_RETRY_MS = 3000; // first new look for a missing file, then ever later
  const SECOND_LOOK_MS = 2000; // pause before believing that something isn't there
  // A finished chat skips the settle pause only if this page saved it lately.
  const SETTLED_SAVE_WINDOW_MS = 30000;

  // Lost-update protection. Each manifest entry records the first characters
  // of the hash it replaced ("p"). "*" marks a deliberate reset (push local
  // over cloud, snapshot restore) that other devices must accept as-is.
  const PARENT_LEN = 12;
  const RESET_PARENT = "*";
  const MANIFEST_PARENTS = 1; // manifest.pv: written by a build that keeps "p"

  /* ===================================================================== */
  /* Small utilities                                                        */
  /* ===================================================================== */

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  const nowMs = () => Date.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const log = {
    _on: localStorage.getItem(K.debug) === "true",
    set enabled(v) {
      this._on = !!v;
      localStorage.setItem(K.debug, v ? "true" : "false");
    },
    get enabled() {
      return this._on;
    },
    info(...a) {
      if (this._on) console.log(TAG, ...a);
    },
    warn(...a) {
      console.warn(TAG, ...a);
    },
    error(...a) {
      console.error(TAG, ...a);
    },
  };

  function readCfg(key, fallback) {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v;
  }

  function writeCfg(key, value) {
    if (value === null || value === undefined || value === "") {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, String(value));
    }
  }

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      log.error("Could not save local state:", e.message);
      return false;
    }
  }

  function bytesToB64(bytes) {
    let s = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(s);
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function toHex(buf) {
    const b = new Uint8Array(buf);
    let s = "";
    for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
    return s;
  }

  /** SHA-256, truncated to 128 bits. Plenty for content addressing. */
  async function hashBytes(bytes) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return toHex(digest).slice(0, 32);
  }

  function formatBytes(n) {
    if (!n) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
    const size = n / Math.pow(1024, i);
    return `${i === 4 ? Number(size.toFixed(2)) : size.toFixed(i ? 1 : 0)} ${units[i]}`;
  }

  function formatWhen(ts) {
    if (!ts) return "never";
    const d = new Date(ts);
    const diff = nowMs() - ts;
    if (diff < 60000) return "just now";
    if (diff < 3600000) return `${Math.floor(diff / 60000)} min ago`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)} h ago`;
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short" }) +
      " " + d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }

  /** Let the page breathe. Unlike a timer this is not slowed down in the background. */
  const nextTask = () =>
    new Promise((resolve) => {
      const c = new MessageChannel();
      c.port1.onmessage = () => {
        c.port1.close();
        resolve();
      };
      c.port2.postMessage(0);
    });

  /** Bounded-concurrency map. Never rejects; returns settled results. */
  async function pool(items, limit, fn) {
    const results = new Array(items.length);
    let cursor = 0;
    const width = Math.max(1, Math.min(limit, items.length));
    await Promise.all(
      Array.from({ length: width }, async () => {
        while (cursor < items.length) {
          const i = cursor++;
          try {
            results[i] = { ok: true, value: await fn(items[i], i) };
          } catch (e) {
            results[i] = { ok: false, error: e };
          }
        }
      })
    );
    return results;
  }

  async function retry(fn, { attempts = 4, base = 800, retryable = () => true } = {}) {
    let last;
    for (let i = 0; i < attempts; i++) {
      try {
        return await fn();
      } catch (e) {
        last = e;
        if (i === attempts - 1 || !retryable(e)) throw e;
        const wait = Math.min(base * Math.pow(2, i) + Math.random() * 400, 20000);
        log.info(`Retry ${i + 1}/${attempts - 1} in ${Math.round(wait)}ms:`, e.message);
        await sleep(wait);
      }
    }
    throw last;
  }

  /* ===================================================================== */
  /* Fast content fingerprint                                               */
  /* ===================================================================== */

  /**
   * Two-lane FNV-1a. Not cryptographic and never stored in Drive: its only job
   * is to answer "did this item's content change since the last scan?" without
   * paying for JSON.stringify plus SHA-256 on every item, every cycle. Two
   * independent lanes make an accidental collision (which would mean a missed
   * edit) about as likely as a hardware fault.
   */
  function fnvNew() {
    return { a: 0x811c9dc5, b: 0x9e3779b1 };
  }

  function fnvStr(st, s) {
    let a = st.a;
    let b = st.b;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619) >>> 0;
      b = Math.imul(b ^ c, 2246822519) >>> 0;
    }
    st.a = a;
    st.b = b;
  }

  function fnvOut(st) {
    return st.a.toString(36) + "." + st.b.toString(36);
  }

  /**
   * Walks a JSON-ish value into a fingerprint, touching every character of
   * every string. That is the whole point: a reply that grew by one character
   * changes the fingerprint, which is exactly the case the previous quick
   * check was blind to.
   *
   * Returns null for anything it cannot fully account for (binary values,
   * cycles, absurd nesting). null means "no shortcut available", so the caller
   * hashes the item properly. Correctness beats speed here.
   *
   * `skip` leaves one property name out, at any depth (see bareSignature).
   */
  function fingerprint(value, skip = null) {
    const st = fnvNew();
    const seen = new Set();
    let ok = true;

    const walk = (v, depth) => {
      if (!ok) return;
      if (depth > 14) {
        ok = false;
        return;
      }
      if (v === null) {
        fnvStr(st, "\u0000n");
        return;
      }
      const t = typeof v;
      if (t === "string") {
        fnvStr(st, "s");
        fnvStr(st, v);
        fnvStr(st, "\u0000");
        return;
      }
      if (t === "number" || t === "boolean" || t === "bigint") {
        fnvStr(st, "p" + v + "\u0000");
        return;
      }
      if (t === "undefined") {
        fnvStr(st, "\u0000u");
        return;
      }
      if (t === "function" || t === "symbol") {
        ok = false;
        return;
      }
      if (v instanceof Date) {
        fnvStr(st, "d" + v.getTime());
        return;
      }
      if (v instanceof Blob || v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
        ok = false;
        return;
      }
      if (seen.has(v)) {
        ok = false; // a cycle: let the real hash deal with it
        return;
      }
      seen.add(v);
      if (Array.isArray(v)) {
        fnvStr(st, "[" + v.length + "\u0000");
        for (let i = 0; i < v.length; i++) walk(v[i], depth + 1);
        fnvStr(st, "]");
      } else {
        let keys = Object.keys(v);
        if (skip !== null) keys = keys.filter((k) => k !== skip);
        keys.sort();
        fnvStr(st, "{" + keys.length + "\u0000");
        for (let i = 0; i < keys.length; i++) {
          fnvStr(st, keys[i]);
          fnvStr(st, ":");
          walk(v[keys[i]], depth + 1);
        }
        fnvStr(st, "}");
      }
      seen.delete(v);
    };

    walk(value, 0);
    return ok ? fnvOut(st) : null;
  }

  /* ===================================================================== */
  /* Exclusions                                                             */
  /* ===================================================================== */

  /**
   * The owner's never-sync list. Built in since 1.6.0, so it holds on every
   * device from the first sync, with nothing to type in. To let one of these
   * sync again, delete its line here (and the tweak_ rule below for UI Tweaks).
   */
  const NEVER_SYNC = new Set([
    "TM_useThemeMode",
    "TM_useExtensionURLs",
    // UI Tweaks
    "tweak_hideTeams",
    "tweak_hideLogo",
    "tweak_hidePinnedChars",
    "tweak_workspaceIconColor",
    "tweak_customPageTitle",
    "tweak_customFaviconData",
    "tweak_customFontUrl",
    "tweak_customFontFamily",
    "tweak_localFontFamily",
    "tweak_customFontSize",
    "tweak_globalUiFont",
    "tweak_globalFontFileData",
    "tweak_chatFontFileData",
    "tweak_sidebarFontSize",
    "tweak_userBubbleBgColor",
    "tweak_userBubbleTextColor",
    // Page Outline. The first name is the button on the page; the other two are
    // what the extension saves for it: where it sits, and whether it is shown.
    "tm-page-outline-toggle",
    "tm-page-outline-button-position",
    "tm-page-outline-pinned",
  ]);

  /**
   * Keys that must never leave this device. The TM_* / INSTANCE_* / SYNC_BASE_
   * patterns are TypingMind's native cloud-sync bookkeeping and per-device
   * identity. Copying those between devices corrupts native sync state, so
   * they stay local whether native sync is on or off.
   */
  const HARD_EXCLUDE = [
    /^tmds_/,
    /^tcs_/, // the other cloud-sync extension, if also installed
    /^gsi_/,
    /eruda/i,
    /^INSTANCE_/i,
    /^SYNC_BASE_/, // what native sync last agreed on, one record per chat
    /^TM_useLastVerifiedToken$/,
    /^TM_useStateUpdateHistory$/,
    /^TM_useDeleted(Chat|Folder|Prompt|Character|Plugin|Memory)IDs$/, // native sync's outbox
    /^TM_.*sync/i,
    /^referrer$/,
    /^__tmds/,
    /^tweak_/, // UI Tweaks, including settings it adds later
  ];

  const Exclusions = {
    _user: [],
    _known: new Map(), // key -> built in?
    reload() {
      const raw = readCfg(K.exclusions, "");
      this._user = raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    },
    /** Excluded on every device, whatever the settings say. */
    builtIn(key) {
      if (typeof key !== "string" || !key) return true;
      let hit = this._known.get(key);
      if (hit === undefined) {
        hit = NEVER_SYNC.has(key) || HARD_EXCLUDE.some((re) => re.test(key));
        this._known.set(key, hit);
      }
      return hit;
    },
    test(key) {
      return this.builtIn(key) || this._user.includes(key);
    },
  };
  Exclusions.reload();

  /* ===================================================================== */
  /* Local database access (IndexedDB + localStorage)                       */
  /* ===================================================================== */

  const Local = {
    _db: null,
    _opening: null,
    writing: false, // true while this extension itself writes (see Changes.watch)

    async db() {
      if (this._db) return this._db;
      if (this._opening) return this._opening;
      this._opening = new Promise((resolve, reject) => {
        let finished = false;
        const req = indexedDB.open(DB_NAME);
        const fail = (message) => {
          finished = true;
          reject(new Error(message));
        };
        req.onsuccess = () => {
          const db = req.result;
          if (finished) { db.close(); return; }
          finished = true;
          this._db = db;
          const release = () => { if (this._db === db) this._db = null; };
          db.onversionchange = () => { release(); db.close(); };
          db.onclose = release;
          resolve(db);
        };
        req.onerror = () => fail("Could not open TypingMind's database.");
        req.onblocked = () => fail("Database open blocked by another tab.");
      }).finally(() => { this._opening = null; });
      return this._opening;
    },

    async hasStore() {
      const db = await this.db();
      return db.objectStoreNames.contains(DB_STORE);
    },

    /** Every text key in the chat database. Throws rather than return part of them. */
    async idbKeys() {
      if (!(await this.hasStore())) throw new Error("TypingMind's database isn't ready; sync paused to protect local data.");
      const db = await this.db();
      return new Promise((resolve, reject) => {
        const tx = db.transaction([DB_STORE], "readonly");
        let keys = [];
        tx.oncomplete = () => resolve(keys);
        // A silent partial read here would look exactly like a mass deletion.
        tx.onabort = tx.onerror = () => reject(new Error("Incomplete database read; refusing deletion decisions."));
        const req = tx.objectStore(DB_STORE).getAllKeys();
        req.onsuccess = () => { keys = req.result.filter((k) => typeof k === "string"); };
      });
    },

    /**
     * Read these records in one short transaction. The caller picks the batch,
     * so memory stays bounded and no transaction stays open while TypingMind
     * is writing. Records that are gone by now are left out.
     */
    async readMany(keys) {
      const db = await this.db();
      return new Promise((resolve, reject) => {
        const tx = db.transaction([DB_STORE], "readonly");
        const store = tx.objectStore(DB_STORE);
        const out = [];
        tx.oncomplete = () => resolve(out);
        tx.onabort = tx.onerror = () => reject(new Error("Failed reading the local database."));
        for (const key of keys) {
          const req = store.get(key);
          req.onsuccess = () => {
            const value = req.result;
            if (value !== undefined) out.push({ key, value });
          };
        }
      });
    },

    /** Syncable localStorage keys. */
    lsKeys() {
      const out = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && !Exclusions.test(key)) out.push(key);
      }
      return out;
    },

    /** Full set of syncable keys across both stores. Throws on partial reads. */
    async keys() {
      const set = new Set();
      for (const key of await this.idbKeys()) if (!Exclusions.test(key)) set.add(key);
      for (const key of this.lsKeys()) set.add(key);
      return set;
    },

    async getIdb(key) {
      if (!(await this.hasStore())) return undefined;
      const db = await this.db();
      return new Promise((resolve, reject) => {
        const tx = db.transaction([DB_STORE], "readonly");
        let value;
        tx.oncomplete = () => resolve(value);
        tx.onabort = tx.onerror = () => reject(new Error(`Failed reading "${key}".`));
        const req = tx.objectStore(DB_STORE).get(key);
        req.onsuccess = () => { value = req.result; };
        req.onerror = () => reject(new Error(`Failed reading "${key}".`));
      });
    },

    async putIdb(key, value, expected = undefined) {
      if (!(await this.hasStore())) {
        // Happens on a fresh profile where TypingMind hasn't set up its
        // database yet. Creating the store ourselves risks clashing with
        // TypingMind's own schema, so ask for a reload instead.
        throw new Error(
          "TypingMind's database isn't ready yet. Open a chat or reload the page, then sync again."
        );
      }
      return this.mutateIdb(key, value, expected, false);
    },

    async delIdb(key, expected = undefined) {
      if (!(await this.hasStore())) throw new Error("TypingMind's database isn't ready for deletion.");
      return this.mutateIdb(key, undefined, expected, true);
    },

    // Check and write in ONE transaction. A chat saved after the scan must
    // survive a slow download, even if it is no longer actively generating.
    async mutateIdb(key, value, expected, remove) {
      const db = await this.db();
      return new Promise((resolve, reject) => {
        const tx = db.transaction([DB_STORE], "readwrite");
        const store = tx.objectStore(DB_STORE);
        let applied = false;
        tx.oncomplete = () => resolve(applied);
        tx.onabort = tx.onerror = () => reject(new Error(`Failed ${remove ? "deleting" : "writing"} "${key}".`));
        const apply = () => {
          this.writing = true; // our own write is not a change to sync
          try {
            if (remove) store.delete(key);
            else store.put(value, key);
          } finally {
            this.writing = false;
          }
          applied = true;
        };
        if (expected === undefined) { apply(); return; }
        const req = store.get(key);
        req.onsuccess = () => {
          try {
            if (matchesScannedValue(key, req.result, expected, "idb")) apply();
          } catch { tx.abort(); }
        };
        req.onerror = () => reject(new Error(`Failed checking "${key}" before writing.`));
      });
    },
  };

  /* ===================================================================== */
  /* Change notes                                                           */
  /* ===================================================================== */

  /**
   * Which records were written since they last matched Drive.
   *
   * Everything on this page that saves a chat, an agent or a prompt ends in
   * the same few IndexedDB calls, so listening there catches TypingMind, its
   * cloud sync and other extensions alike. Each write leaves a note; a quick
   * sync reads the noted records and trusts its own notes for the rest.
   *
   * Notes live in localStorage, one per record: they survive a closed app and
   * are shared by all open tabs. The value changes with every write, so a note
   * is only cleared if nothing was written since the sync read it.
   *
   * A missed note can delay a change, never lose or overwrite one: the regular
   * full read finds it, and every write into the database re-checks the actual
   * record first (see matchesScannedValue).
   */
  const Changes = {
    PREFIX: "tmds_dirty:",
    watching: false,
    mem: new Map(), // key -> token, for when localStorage is full
    tried: new Map(), // key -> token that a sync already worked on
    seq: 0,
    missed: 0, // changes a full read found that left no note

    note(key) {
      const token = `${Scheduler.tabId}.${(++this.seq).toString(36)}`;
      try {
        localStorage.setItem(this.PREFIX + key, token);
        this.mem.delete(key);
      } catch {
        this.mem.set(key, token);
      }
      return token;
    },

    /** Map of key -> token for everything still waiting. */
    list() {
      const out = new Map(this.mem);
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(this.PREFIX)) out.set(k.slice(this.PREFIX.length), localStorage.getItem(k));
      }
      return out;
    },

    /** Done with this record, unless it was written again in the meantime. */
    settle(key, token) {
      if (localStorage.getItem(this.PREFIX + key) === token) localStorage.removeItem(this.PREFIX + key);
      if (this.mem.get(key) === token) this.mem.delete(key);
      this.tried.delete(key);
    },

    /** Is there a note no sync has looked at yet, on a chat that isn't mid-reply? */
    ready() {
      for (const [key, token] of this.list()) {
        if (this.tried.get(key) === token) continue; // the follow-up timer has it
        if (Exclusions.test(key)) { this.settle(key, token); continue; }
        if (!LiveSync.isGenerating(key) || Engine.heldTooLong(key)) return true;
      }
      return false;
    },

    watch() {
      const proto = window.IDBObjectStore?.prototype;
      if (!proto || this.watching) return;
      const seen = (store, key) => {
        if (Local.writing || store.name !== DB_STORE || store.transaction?.db?.name !== DB_NAME) return;
        if (typeof key !== "string" || Exclusions.test(key) || !Engine.configured()) return;
        this.note(key);
        Scheduler.localWrite(key);
      };
      const listen = (name, keyAt) => {
        const descriptor = Object.getOwnPropertyDescriptor(proto, name);
        const original = descriptor.value;
        Object.defineProperty(proto, name, {
          ...descriptor,
          value: function (...args) {
            const result = Reflect.apply(original, this, args);
            try { seen(this, args[keyAt]); } catch { /* Never let a note get in the way of a save. */ }
            return result;
          },
        });
      };
      try {
        listen("put", 1);
        listen("add", 1);
        listen("delete", 0);
        this.watching = true;
      } catch (e) {
        log.warn("Cannot watch for saved chats; every sync will read the whole library:", e.message);
      }
    },
  };

  /* ===================================================================== */
  /* Crypto                                                                 */
  /* ===================================================================== */

  const Crypto = {
    _key: null,
    _keyFor: null, // `${passphrase}|${salt}` the cached key belongs to

    async derive(passphrase, saltB64, iterations) {
      const fingerprintKey = `${passphrase}|${saltB64}|${iterations}`;
      if (this._key && this._keyFor === fingerprintKey) return this._key;
      const base = await crypto.subtle.importKey(
        "raw",
        enc.encode(passphrase),
        "PBKDF2",
        false,
        ["deriveKey"]
      );
      const key = await crypto.subtle.deriveKey(
        { name: "PBKDF2", salt: b64ToBytes(saltB64), iterations, hash: "SHA-256" },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
      );
      this._key = key;
      this._keyFor = fingerprintKey;
      return key;
    },

    forget() {
      this._key = null;
      this._keyFor = null;
    },

    async _deflate(bytes) {
      if (typeof CompressionStream === "undefined") return null;
      try {
        const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
        return new Uint8Array(await new Response(stream).arrayBuffer());
      } catch {
        return null;
      }
    },

    async _inflate(bytes) {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    },

    /** Layout: [0]=format version, [1]=flags, [2..13]=IV, [14..]=ciphertext */
    async seal(key, plainBytes) {
      let payload = plainBytes;
      let flags = 0;
      const squeezed = await this._deflate(plainBytes);
      if (squeezed && squeezed.length < plainBytes.length) {
        payload = squeezed;
        flags |= 1;
      }
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(
        await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, payload)
      );
      const out = new Uint8Array(14 + ct.length);
      out[0] = 1;
      out[1] = flags;
      out.set(iv, 2);
      out.set(ct, 14);
      return out;
    },

    async open(key, sealed) {
      if (!sealed || sealed.length < 15 || sealed[0] !== 1) {
        throw new Error("Unrecognised file format in Drive.");
      }
      const flags = sealed[1];
      const iv = sealed.subarray(2, 14);
      const ct = sealed.subarray(14);
      let plain;
      try {
        plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct));
      } catch {
        throw new Error("Decryption failed. The passphrase does not match this folder.");
      }
      return flags & 1 ? this._inflate(plain) : plain;
    },
  };

  /* ===================================================================== */
  /* Google Drive client                                                    */
  /* ===================================================================== */

  const Drive = {
    tokenClient: null,
    token: null, // { access_token, expires_at }
    folderId: null,
    // name -> { id, size, createdTime, version, sha, made: when this device
    //           uploaded it or was told about it }
    index: new Map(),
    indexFolder: "", // the folder that list belongs to
    newFolder: "", // a folder made just now, so empty for sure
    listedAt: 0, // when the whole folder was last listed
    inflight: new Map(), // name -> upload in progress
    noChecksum: false, // Google turned the checksum field down
    authNeeded: false,

    /* --- script + token client ------------------------------------------ */

    async loadGis() {
      if (window.google?.accounts?.oauth2) return;
      if (!document.getElementById("tmds-gis")) {
        await new Promise((resolve, reject) => {
          const s = document.createElement("script");
          s.id = "tmds-gis";
          s.src = GIS_SRC;
          s.async = true;
          s.defer = true;
          s.onload = resolve;
          s.onerror = () => reject(new Error("Could not load Google sign-in."));
          document.head.appendChild(s);
        });
      }
      for (let i = 0; i < 100 && !window.google?.accounts?.oauth2; i++) await sleep(50);
      if (!window.google?.accounts?.oauth2) throw new Error("Google sign-in did not initialise.");
    },

    async initClient() {
      const clientId = readCfg(K.clientId, "").trim();
      if (!clientId) throw new Error("Add a Google Client ID first.");
      await this.loadGis();
      if (this.tokenClient && this.tokenClient.__clientId === clientId) return;
      this.tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: DRIVE_SCOPE,
        callback: () => {},
      });
      this.tokenClient.__clientId = clientId;
    },

    loadStoredToken() {
      const t = readJson(K.token, null);
      if (t && t.access_token && t.expires_at > nowMs() + 120000) {
        this.token = t;
        return true;
      }
      return false;
    },

    storeToken(resp) {
      const lifetime = (Number(resp.expires_in) || 3600) * 1000;
      this.token = { access_token: resp.access_token, expires_at: nowMs() + lifetime };
      writeJson(K.token, this.token);
      // Google only returns a refresh token on the consent that created it.
      // Never overwrite a good one with nothing.
      if (resp.refresh_token) writeCfg(K.refresh, resp.refresh_token);
      this.authNeeded = false;
    },

    signedIn() {
      return !!(this.token && this.token.expires_at > nowMs() + 60000);
    },

    /* --- which of the two flows are we on? ------------------------------- */

    /**
     * Google's browser token flow hands out one hour at a time and, in their
     * own words, a replacement "must be obtained by calling
     * requestAccessToken() from a user-driven event". There is no silent
     * renewal and no refresh token, which is why it kept asking you to sign in
     * whenever the tab had been idle or closed for a while.
     *
     * With a client secret filled in we use the authorization-code flow
     * instead: one consent, one refresh token kept on this device, and access
     * renewed quietly forever after. Without one, everything behaves exactly
     * as it did before.
     */
    offlineMode() {
      return !!readCfg(K.clientSecret, "").trim();
    },

    refreshToken() {
      return readCfg(K.refresh, "").trim();
    },

    /**
     * The address Google sends the browser back to. It has to match a line in
     * Authorised redirect URIs character for character, which is stricter than
     * it looks: version 1.3.0 built this as origin + pathname, producing
     * "https://host/" with a trailing slash, while the Cloud Console stores
     * "https://host" exactly as typed. That one character is a
     * redirect_uri_mismatch. Drop a lone trailing slash so the default matches
     * what the console shows for a bare domain, and let it be overridden for
     * anything unusual.
     */
    defaultRedirectUri() {
      const path = window.location.pathname || "/";
      return window.location.origin + (path === "/" ? "" : path);
    },

    redirectUri() {
      return readCfg(K.redirectUri, "").trim() || this.defaultRedirectUri();
    },

    /* --- token endpoint --------------------------------------------------- */

    async exchange(fields) {
      // A renewal that never answers would leave every later request waiting
      // on it, so it gets the same deadline as any other request.
      const ctrl = typeof AbortController === "function" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS) : null;
      const late = () => new Error("Google did not answer in time. Sync will try again shortly.");
      let res;
      try {
        res = await fetch(TOKEN_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(fields).toString(),
          ...(ctrl ? { signal: ctrl.signal } : {}),
        });
      } catch (e) {
        if (timer) clearTimeout(timer);
        if (ctrl?.signal.aborted) throw late();
        const err = new Error(
          "The browser blocked the call to Google's token service. Clear the client secret to go back to sign-in popups."
        );
        err.__blocked = true;
        throw err;
      }
      let text;
      try {
        text = await res.text();
      } catch (e) {
        if (ctrl?.signal.aborted) throw late();
        throw e;
      } finally {
        if (timer) clearTimeout(timer);
      }
      let data = {};
      try {
        data = JSON.parse(text);
      } catch {
        /* fall through to the error below */
      }
      if (!res.ok) {
        const why = data.error_description || data.error || text.slice(0, 160);
        const err = new Error(`Google refused the request: ${why}`);
        err.__oauth = data.error || "";
        throw err;
      }
      return data;
    },

    /**
     * Swap the saved refresh token for a fresh access token. No popup, no user
     * gesture, no dependence on a live Google session in the browser, so it
     * works after the tab has been closed for days.
     */
    async renewFromRefresh() {
      if (this._renewing) return this._renewing;
      const token = this.refreshToken();
      if (!token) throw new Error("No saved Google permission yet.");
      const clientId = readCfg(K.clientId, "").trim();
      const secret = readCfg(K.clientSecret, "").trim();

      this._renewing = (async () => {
        try {
          const data = await this.exchange({
            client_id: clientId,
            client_secret: secret,
            refresh_token: token,
            grant_type: "refresh_token",
          });
          this.storeToken(data);
          log.info("Renewed Google access without a prompt.");
        } catch (e) {
          // invalid_grant means the permission itself is gone: revoked by hand,
          // password changed, or the consent screen is still in Testing mode
          // (those refresh tokens expire after seven days). Nothing but a new
          // sign-in fixes that, so stop trying with a token that can't work.
          if (e.__oauth === "invalid_grant") {
            writeCfg(K.refresh, "");
            this.authNeeded = true;
            throw new Error(
              "Google revoked the saved permission. Open Sync and press Sign in to Google once. " +
                "If this keeps happening, publish your OAuth consent screen: while it is in Testing, Google expires the permission every 7 days."
            );
          }
          throw e;
        } finally {
          this._renewing = null;
        }
      })();
      return this._renewing;
    },

    /**
     * The one interactive step, and it only ever happens once per device.
     * Builds the consent URL by hand because access_type=offline and
     * prompt=consent are what guarantee a refresh token comes back, and the
     * Google library does not expose either.
     */
    async connectOffline() {
      const clientId = readCfg(K.clientId, "").trim();
      const secret = readCfg(K.clientSecret, "").trim();
      if (!clientId) throw new Error("Add a Google Client ID first.");
      if (!secret) throw new Error("Add a client secret first.");

      const redirect = this.redirectUri();
      const state = OAUTH_STATE_PREFIX + Math.random().toString(36).slice(2, 12);
      const url =
        `${AUTH_ENDPOINT}?client_id=${encodeURIComponent(clientId)}` +
        `&redirect_uri=${encodeURIComponent(redirect)}` +
        `&response_type=code` +
        `&scope=${encodeURIComponent(DRIVE_SCOPE)}` +
        `&access_type=offline&prompt=consent&include_granted_scopes=true` +
        `&state=${encodeURIComponent(state)}`;

      const popup = window.open(url, "tmds-google-signin", "width=520,height=640");
      if (!popup) {
        throw new Error("Your browser blocked the sign-in window. Allow pop-ups for this site and try again.");
      }

      const code = await new Promise((resolve, reject) => {
        let done = false;
        const finish = (fn, arg) => {
          if (done) return;
          done = true;
          clearInterval(poll);
          clearTimeout(bail);
          window.removeEventListener("message", onMessage);
          try {
            popup.close();
          } catch {
            /* already gone */
          }
          fn(arg);
        };

        // The popup posts the code to us as soon as this same script boots
        // inside it. Fast path.
        const onMessage = (ev) => {
          if (ev.origin !== window.location.origin) return;
          const d = ev.data;
          if (!d || !d.__tmdsOauth || d.state !== state) return;
          if (d.error) return finish(reject, new Error(`Google returned: ${d.error}`));
          finish(resolve, d.code);
        };
        window.addEventListener("message", onMessage);

        // Fallback: read it straight off the popup's address bar once Google
        // has sent it back to our own origin.
        const poll = setInterval(() => {
          if (popup.closed) {
            return finish(
              reject,
              new Error(
                "The sign-in window closed before Google sent anything back. If it showed " +
                  `"Error 400: redirect_uri_mismatch", add this exact line to Authorised ` +
                  `redirect URIs on the OAuth client you are using: ${redirect}`
              )
            );
          }
          let href = "";
          try {
            href = popup.location.href || "";
          } catch {
            return; // still on accounts.google.com, which we cannot read
          }
          if (href.indexOf(redirect) !== 0) return;
          const q = new URLSearchParams(popup.location.search);
          if (q.get("state") !== state) return;
          if (q.get("error")) return finish(reject, new Error(`Google returned: ${q.get("error")}`));
          if (q.get("code")) finish(resolve, q.get("code"));
        }, 250);

        const bail = setTimeout(
          () =>
            finish(
              reject,
              new Error(
                "Sign-in timed out. If Google showed an error instead of a consent screen, the " +
                  `most likely cause is that this exact line is missing from Authorised redirect ` +
                  `URIs: ${redirect}`
              )
            ),
          SIGNIN_TIMEOUT_MS
        );
      });

      const data = await this.exchange({
        client_id: clientId,
        client_secret: secret,
        code,
        redirect_uri: redirect,
        grant_type: "authorization_code",
      });

      if (!data.refresh_token && !this.refreshToken()) {
        throw new Error(
          "Google did not return a long-lived permission. Remove this app at myaccount.google.com/permissions, then sign in again."
        );
      }
      this.storeToken(data);
      log.info("Connected with a long-lived permission.");
    },

    /* --- the old popup token flow, unchanged ----------------------------- */

    async authViaPopup(interactive) {
      await this.initClient();
      const resp = await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, arg) => {
          if (settled) return;
          settled = true;
          fn(arg);
        };
        this.tokenClient.callback = (r) => {
          if (r.error) return finish(reject, new Error(r.error_description || r.error));
          finish(resolve, r);
        };
        this.tokenClient.error_callback = (e) =>
          finish(reject, new Error(e?.message || "Sign-in was cancelled."));
        if (!interactive) {
          setTimeout(() => finish(reject, new Error("Silent sign-in timed out.")), 20000);
        }
        try {
          this.tokenClient.requestAccessToken({ prompt: interactive ? "consent" : "" });
        } catch (e) {
          finish(reject, e);
        }
      }).catch((e) => {
        if (!interactive) this.authNeeded = true;
        throw e;
      });
      this.storeToken(resp);
    },

    async auth({ interactive = false } = {}) {
      if (this.signedIn()) return;
      if (!this.token && this.loadStoredToken()) return;

      if (this.offlineMode()) {
        if (this.refreshToken()) {
          await this.renewFromRefresh();
          return;
        }
        if (!interactive) {
          this.authNeeded = true;
          throw new Error("Google Drive is not connected yet. Open Sync and press Sign in to Google.");
        }
        await this.connectOffline();
        return;
      }

      await this.authViaPopup(interactive);
    },

    /** Called on a timer so a sync never has to stop and wait for a token. */
    async keepFresh() {
      if (!this.offlineMode() || !this.refreshToken()) return;
      if (!this.token) this.loadStoredToken();
      if (this.token && this.token.expires_at - nowMs() > TOKEN_EARLY_RENEW_MS) return;
      try {
        await this.renewFromRefresh();
      } catch (e) {
        log.warn("Background token renewal failed:", e.message);
      }
    },

    invalidateToken() {
      this.token = null;
      localStorage.removeItem(K.token);
      // With a refresh token on hand this recovers by itself, so don't park
      // the whole extension waiting for a click.
      if (!(this.offlineMode() && this.refreshToken())) this.authNeeded = true;
    },

    /* --- request plumbing ----------------------------------------------- */

    async request(url, init = {}, {
      raw = false,
      retryAuth = true,
      allowAuth = true,
      attempts = 4,
      timeoutMs = 0,
      expectBytes = 0,
    } = {}) {
      // Only reads and deletes are retried after a dropped connection. A POST
      // could create a duplicate file, and repeating a manifest write whose
      // first attempt already landed could overwrite another device's newer
      // write in between; those keep failing the cycle exactly as before.
      const method = String(init.method || "GET").toUpperCase();
      const idempotent = method === "GET" || method === "DELETE";
      const body = init.body;
      const sent = body ? Number(body.byteLength ?? body.size ?? body.length) || 0 : 0;
      const limit = timeoutMs ||
        REQUEST_TIMEOUT_MS + Math.round((sent + (Number(expectBytes) || 0)) / TRANSFER_FLOOR_BYTES_PER_MS);
      let timeouts = 0;
      return retry(
        async () => {
          if (!this.signedIn()) {
            if (!allowAuth) throw new Error("Sign in to Google to check storage.");
            await this.auth({ interactive: false });
          } else if (
            allowAuth &&
            this.offlineMode() &&
            this.refreshToken() &&
            this.token.expires_at - nowMs() < TOKEN_EARLY_RENEW_MS
          ) {
            // Renew before it lapses rather than after a 401, so a long sync
            // can't die halfway through.
            await this.renewFromRefresh().catch((e) => log.warn("Early renewal failed:", e.message));
          }
          const headers = Object.assign({}, init.headers, {
            Authorization: `Bearer ${this.token.access_token}`,
          });
          // The deadline covers the body too: a stalled download is just as
          // stuck as a request that never gets an answer.
          const ctrl = typeof AbortController === "function" ? new AbortController() : null;
          const timer = ctrl ? setTimeout(() => ctrl.abort(), limit) : null;
          let res;
          let payload;
          try {
            res = await fetch(url, Object.assign({}, init, { headers }, ctrl ? { signal: ctrl.signal } : {}));
            payload = raw && res.ok ? new Uint8Array(await res.arrayBuffer()) : await res.text();
          } catch (e) {
            const err = ctrl?.signal.aborted
              ? new Error(`Google Drive did not answer within ${Math.round(limit / 1000)}s.`)
              : new Error(e?.message || "Network request failed.");
            err.__network = true;
            if (ctrl?.signal.aborted) err.__timeout = true;
            throw err;
          } finally {
            if (timer) clearTimeout(timer);
          }

          if (res.status === 401) {
            if (!allowAuth) throw new Error("Storage check needs a current Google sign-in.");
            this.invalidateToken();
            if (retryAuth) {
              await this.auth({ interactive: false });
              const err = new Error("Access token expired.");
              err.__retry = true;
              throw err;
            }
            throw new Error("Google sign-in expired. Open Sync and sign in again.");
          }
          if (res.status === 403 || res.status === 429) {
            const text = String(payload);
            const err = new Error(`Google rate limit: ${text.slice(0, 160)}`);
            err.__retry = /rate|quota|userRateLimitExceeded/i.test(text) || res.status === 429;
            if (!err.__retry) err.message = `Drive refused the request: ${text.slice(0, 200)}`;
            throw err;
          }
          if (res.status >= 500) {
            const err = new Error(`Drive is unavailable (${res.status}).`);
            err.__retry = true;
            throw err;
          }
          if (res.status === 404) {
            const err = new Error("Not found in Drive.");
            err.__notFound = true;
            throw err;
          }
          if (!res.ok) {
            throw new Error(`Drive error ${res.status}: ${String(payload).slice(0, 200)}`);
          }
          if (raw) return payload;
          if (res.status === 204) return null;
          return payload ? JSON.parse(payload) : null;
        },
        {
          attempts,
          // A dropped connection is retried with the usual short backoff; a
          // request that timed out gets one more try, not three.
          retryable: (e) => !!e.__retry || (!!e.__network && idempotent && (!e.__timeout || ++timeouts <= 1)),
        }
      );
    },

    /* --- folder + index -------------------------------------------------- */

    async ensureFolder() {
      const stored = readCfg(K.folderId, "");
      if (stored) {
        try {
          const meta = await this.request(
            `${API}/files/${stored}?fields=id,trashed`,
            {},
            { retryAuth: false }
          );
          if (meta && !meta.trashed) {
            this.folderId = meta.id;
            return this.folderId;
          }
        } catch (e) {
          if (!e.__notFound) throw e;
        }
      }

      const q = encodeURIComponent(
        `mimeType='application/vnd.google-apps.folder' and name='${FOLDER_NAME}' and trashed=false`
      );
      const find = () => this.request(`${API}/files?q=${q}&fields=files(id)&spaces=drive`);
      let found = await find();
      if (!found?.files?.length) {
        // A second folder would split the devices in two groups. Look twice.
        await sleep(SECOND_LOOK_MS);
        found = await find();
      }
      if (found?.files?.length) {
        this.folderId = found.files[0].id;
      } else {
        const created = await this.request(`${API}/files?fields=id`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: FOLDER_NAME,
            mimeType: "application/vnd.google-apps.folder",
          }),
        });
        this.folderId = this.newFolder = created.id;
        log.info("Created Drive folder", this.folderId);
      }
      writeCfg(K.folderId, this.folderId);
      return this.folderId;
    },

    /** One paginated list call gives us every filename -> id in the folder. */
    async buildIndex() {
      let map = null;
      const stored = readCfg(K.folderId, "");
      if (stored) {
        // Confirm the saved folder and list it at the same time rather than
        // one after the other. The listing is used only once the check
        // passes; otherwise the original lookup below runs exactly as before.
        const [check, listing] = await Promise.allSettled([
          this.request(`${API}/files/${stored}?fields=id,trashed`, {}, { retryAuth: false }),
          this.listFolder(stored),
        ]);
        if (check.status === "rejected" && !check.reason?.__notFound) throw check.reason;
        const meta = check.status === "fulfilled" ? check.value : null;
        if (meta && !meta.trashed && meta.id === stored) {
          if (listing.status === "rejected") throw listing.reason;
          this.folderId = meta.id;
          map = listing.value;
        }
      }
      if (!map) {
        await this.ensureFolder();
        map = await this.listFolder(this.folderId);
      }
      // Too new to be in Google's list? Without this it would be uploaded twice.
      if (this.indexFolder === this.folderId) {
        for (const [name, entry] of this.index) {
          if (!map.has(name) && entry.made && nowMs() - entry.made < RECENT_FILE_MS) map.set(name, entry);
        }
      }
      await this.findCore(map);
      this.index = map;
      this.indexFolder = this.folderId;
      this.listedAt = nowMs();
      this.rememberCore();
      log.info(`Indexed ${map.size} files in Drive.`);
      return map;
    },

    /**
     * Two files must never be missed: the sync list and the key file. Without
     * them the folder looks brand new, and this device would start a second
     * set next to the real one. Google's list is incomplete now and then, so
     * remember where these two are and ask for them directly. A device that
     * doesn't know yet searches for them by name, twice.
     */
    async findCore(map) {
      const missing = () => [MANIFEST, KEYINFO].filter((name) => !map.has(name));
      const known = readJson(K.core, null);
      for (const name of missing()) {
        if (known?.folder !== this.folderId || typeof known[name] !== "string") continue;
        try {
          const meta = await this.fileMeta(known[name]);
          if (!meta || meta.trashed) continue;
          map.set(name, { id: meta.id, size: Number(meta.size) || 0, version: meta.version });
          log.info(`"${name}" was missing from Google's list; found it directly.`);
        } catch (e) {
          if (!e.__notFound) throw e;
        }
      }
      for (let i = 0; i < 2 && missing().length && this.newFolder !== this.folderId; i++) {
        if (i) await sleep(SECOND_LOOK_MS);
        const any = missing().map((name) => `name='${name}'`).join(" or ");
        for (const [name, entry] of await this.listFolder(this.folderId, any)) map.set(name, entry);
      }
    },

    rememberCore() {
      const core = { folder: this.folderId };
      for (const name of [MANIFEST, KEYINFO]) if (this.index.has(name)) core[name] = this.index.get(name).id;
      if (JSON.stringify(core) !== localStorage.getItem(K.core)) writeJson(K.core, core);
    },

    /**
     * Bring the file list up to date for one sync. Listing thousands of files
     * takes several slow requests, and between two quick syncs the only thing
     * that matters is whether the sync list itself moved. So ask only that,
     * and keep the rest of the list. New files are looked up by name when they
     * are needed (see locate).
     */
    async refreshIndex(relist = true) {
      const entry = this.index.get(MANIFEST);
      const age = nowMs() - this.listedAt;
      if (!relist && entry && this.folderId && this.folderId === readCfg(K.folderId, "") &&
          this.listedAt && age >= 0 && age < LIST_MAX_AGE_MS) {
        try {
          const meta = await this.fileMeta(entry.id, { timeoutMs: CHECK_TIMEOUT_MS });
          if (meta && !meta.trashed && meta.id === entry.id && meta.version !== undefined) {
            this.noteMeta(MANIFEST, meta);
            return;
          }
        } catch (e) {
          if (!e.__notFound) throw e;
        }
        this.index.delete(MANIFEST);
      }
      await this.buildIndex();
    },

    /** Start over with a fresh list, for example after switching accounts. */
    forgetIndex() {
      this.index = new Map();
      this.indexFolder = "";
      this.listedAt = 0;
    },

    /**
     * Files another device uploaded a moment ago (see recentFiles). The list
     * may be days old when it is read; from then on Google's own list is right.
     */
    learn(files) {
      for (const [h, f] of Object.entries(files || {})) {
        const name = BLOB_PREFIX + h;
        if (this.index.has(name) || !Array.isArray(f) || typeof f[0] !== "string" || !(f[1] > 0 && f[1] < 8e15)) continue;
        if (nowMs() - f[1] > RECENT_FILE_MS) continue;
        this.index.set(name, { id: f[0], size: 0, createdTime: new Date(f[1]).toISOString(), made: f[1] });
      }
    },

    metaFields() {
      return `id,version,size,trashed${this.noChecksum ? "" : ",sha256Checksum"}`;
    },

    /** Small status request for one file. */
    async fileMeta(id, options = {}) {
      try {
        return await this.request(`${API}/files/${encodeURIComponent(id)}?fields=${this.metaFields()}`, {}, options);
      } catch (e) {
        if (this.noChecksum || !/invalid field/i.test(e.message)) throw e;
        this.noChecksum = true;
        return this.fileMeta(id, options);
      }
    },

    noteMeta(name, meta) {
      const entry = this.index.get(name);
      if (!entry || !meta || entry.id !== meta.id) return;
      if (meta.version !== undefined) entry.version = meta.version;
      if (Number(meta.size)) entry.size = Number(meta.size);
      entry.sha = meta.sha256Checksum || "";
    },

    /** Make sure these files are in the list: a short name search, or a full listing for many. */
    async locate(names) {
      const missing = [...new Set(names)].filter((n) => !this.index.has(n));
      if (missing.length > 40) {
        if (nowMs() - this.listedAt >= 5000) await this.buildIndex();
        return;
      }
      for (let i = 0; i < missing.length; i += 20) {
        const any = missing.slice(i, i + 20).map((n) => `name='${n}'`).join(" or ");
        for (const [name, entry] of await this.listFolder(this.folderId, any)) this.index.set(name, entry);
      }
    },

    /**
     * Is a file from the list really still there? Another device's cleanup may
     * have removed an old, unused one since. Files younger than the cleanup's
     * grace period can't have been.
     */
    async confirm(name) {
      const entry = this.index.get(name);
      if (!entry) return false;
      if (nowMs() - this.listedAt < 60000) return true;
      const created = entry.createdTime ? new Date(entry.createdTime).getTime() : 0;
      if (created && nowMs() - created < GC_GRACE_MS / 2) return true;
      try {
        const meta = await this.fileMeta(entry.id);
        if (meta && !meta.trashed) return true;
      } catch (e) {
        if (!e.__notFound) throw e;
      }
      this.index.delete(name);
      return false;
    },

    async listFolder(folderId, filter = "") {
      const map = new Map();
      let pageToken = null;
      do {
        const q = encodeURIComponent(`'${folderId}' in parents and trashed=false${filter ? ` and (${filter})` : ""}`);
        const url =
          `${API}/files?q=${q}&pageSize=1000&spaces=drive` +
          `&fields=nextPageToken,files(id,name,size,createdTime,version)` +
          (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");
        const page = await this.request(url);
        for (const f of page.files || []) {
          map.set(f.name, { id: f.id, size: Number(f.size) || 0, createdTime: f.createdTime, version: f.version });
        }
        pageToken = page.nextPageToken || null;
      } while (pageToken);
      return map;
    },

    has(name) {
      return this.index.has(name);
    },

    /* --- file operations -------------------------------------------------- */

    /** Upload content that may be shared: two items with the same bytes need one file. */
    putOnce(name, make) {
      const busy = this.inflight.get(name);
      if (busy) return busy;
      const work = (async () => { await this.put(name, await make()); })()
        .finally(() => { this.inflight.delete(name); });
      this.inflight.set(name, work);
      return work;
    },

    /** Create or replace a file. Returns what Google reports about the result. */
    async put(name, bytes, mime = "application/octet-stream") {
      try {
        return await this.send(name, bytes, mime);
      } catch (e) {
        // Google checks the requested fields before it stores anything.
        if (this.noChecksum || !/invalid field/i.test(e.message)) throw e;
        this.noChecksum = true;
        return this.send(name, bytes, mime);
      }
    },

    async send(name, bytes, mime) {
      const existing = this.index.get(name);
      if (existing) {
        const meta = await this.request(`${UPLOAD}/files/${existing.id}?uploadType=media&fields=${this.metaFields()}`, {
          method: "PATCH",
          headers: { "Content-Type": mime },
          body: bytes,
        }).catch((e) => this.gone(name, existing, e));
        this.index.set(name, { ...existing, size: bytes.length });
        this.noteMeta(name, meta);
        return meta;
      }

      // multipart/related, hand-assembled: one round trip for create + content.
      const boundary = `tmds${Math.random().toString(36).slice(2)}${nowMs().toString(36)}`;
      const meta = { name, parents: [this.folderId] };
      const head = enc.encode(
        `--${boundary}\r\n` +
          `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
          `${JSON.stringify(meta)}\r\n` +
          `--${boundary}\r\n` +
          `Content-Type: ${mime}\r\n\r\n`
      );
      const tail = enc.encode(`\r\n--${boundary}--\r\n`);
      const body = new Blob([head, bytes, tail]);

      const created = await this.request(
        `${UPLOAD}/files?uploadType=multipart&fields=createdTime,${this.metaFields()}`,
        {
          method: "POST",
          headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
          body,
        }
      );
      this.index.set(name, {
        id: created.id,
        size: Number(created.size) || bytes.length,
        createdTime: created.createdTime,
        made: nowMs(),
      });
      this.noteMeta(name, created);
      if (name === MANIFEST || name === KEYINFO) this.rememberCore();
      return created;
    },

    async get(name) {
      const entry = this.index.get(name);
      if (!entry) {
        const err = new Error(`"${name}" is missing from Drive.`);
        err.__notFound = true;
        throw err;
      }
      return this.request(`${API}/files/${entry.id}?alt=media`, {}, { raw: true, expectBytes: entry.size })
        .catch((e) => this.gone(name, entry, e));
    },

    /** A request for a listed file failed. If the file isn't there, take it off the list. */
    gone(name, entry, e) {
      if (e.__notFound && this.index.get(name) === entry) this.index.delete(name);
      throw e;
    },

    async remove(name) {
      const entry = this.index.get(name);
      if (!entry) return;
      try {
        await this.request(`${API}/files/${entry.id}`, { method: "DELETE" });
      } catch (e) {
        if (!e.__notFound) throw e;
      }
      this.index.delete(name);
    },
  };

  /* ===================================================================== */
  /* Local state                                                            */
  /* ===================================================================== */

  /**
   * items:      key -> { h, k, m, s, sig }   hash / kind / modified / size / fingerprint
   *             c: fingerprint without the cloud-sync stamp (see bareSignature)
   *             x: checked, but too unusual to fingerprint
   *             kept: only on this device; Drive says it was deleted long ago
   * deleted:    key -> { t }                 tombstone timestamp
   * pendingDel: key -> { first, seen }       deletion quorum tracking
   */
  function freshState() {
    return {
      v: 1,
      sigScheme: SIGNATURE_SCHEME,
      device: `d${Math.random().toString(36).slice(2, 10)}`,
      items: {},
      deleted: {},
      pendingDel: {},
      lastFull: 0, // last read of every normal-sized record
      lastDeepScan: 0, // last read of everything, big attachments included
      lastGc: 0,
      lastSnapshot: 0,
      remoteUpdated: 0,
    };
  }

  // 1.3.2 briefly forced the refresh reminder off and left a marker behind.
  // Undo that once so the setting goes back to being yours to choose.
  if (readCfg("tmds_notice_default", "") === "off") {
    localStorage.removeItem("tmds_refresh_notice");
    localStorage.removeItem("tmds_notice_default");
  }

  function readState() {
    const s = readJson(K.state, null);
    if (!s || !s.items) return null;
    if (!s.pendingDel) s.pendingDel = {};
    if (!s.deleted) s.deleted = {};
    // Notes from before a key was put on the built-in never-sync list.
    for (const map of [s.items, s.deleted, s.pendingDel]) {
      for (const key of Object.keys(map)) if (Exclusions.builtIn(key)) delete map[key];
    }
    return s;
  }

  let state = readState() || freshState();
  let savedState = ""; // what this tab last read or wrote

  // Hashes recorded by an older build were produced by a change check that
  // could miss a growing reply, so they cannot be trusted. One forced full
  // re-check on first run repairs anything that was left half-written.
  let forceDeepOnce = state.sigScheme !== SIGNATURE_SCHEME;

  /** Save the notes, unless nothing changed. Each save gets a new stamp. */
  function saveState() {
    if (savedState && JSON.stringify(state) === savedState && localStorage.getItem(K.stateRev) === state.rev) return true;
    state.rev = `${Scheduler.tabId}.${nowMs().toString(36)}.${Math.random().toString(36).slice(2, 6)}`;
    if (!writeJson(K.state, state)) return false;
    writeCfg(K.stateRev, state.rev);
    savedState = JSON.stringify(state);
    return true;
  }

  /**
   * All tabs share one database, so they must share one set of notes too. A
   * tab that kept its own older copy would mistake changes another tab already
   * pulled for new local edits, and push them over newer ones.
   */
  function adoptSavedState() {
    const rev = localStorage.getItem(K.stateRev);
    if (!rev || rev === state.rev) return;
    const saved = readState();
    if (!saved || saved.rev !== rev) return;
    state = saved;
    savedState = JSON.stringify(state);
  }

  /** Time and counts of the last sync, for the panel. Kept apart so a quiet sync saves almost nothing. */
  const LastRun = {
    read() {
      return readJson(K.lastRun, null) || { at: state.lastSync || 0, local: 0, remote: 0 };
    },
    write(local, remote) {
      writeJson(K.lastRun, { at: nowMs(), local, remote });
    },
  };

  // Consecutive cycles an item was held back for still being written.
  const deferCounts = new Map();

  /* ===================================================================== */
  /* Item serialisation                                                     */
  /* ===================================================================== */

  /**
   * The change signal for an item.
   *
   * Version 1 of this extension compared updatedAt, the message count and the
   * last message's id. None of those move while a reply streams in, so a chat
   * captured half-written looked "unchanged" from then on and the finished
   * answer was never uploaded. This version fingerprints the actual content,
   * so one extra character is enough to trigger a re-hash.
   *
   * Blobs keep the size/type shortcut: TypingMind writes uploaded files once
   * and never edits them in place, and re-reading every attachment each cycle
   * would be pointlessly expensive.
   */
  function contentSignature(key, value, kind) {
    if (kind === "blob") return `b|${value.size}|${value.type}`;
    if (kind === "ls") {
      const st = fnvNew();
      fnvStr(st, value);
      return `l|${value.length}|${fnvOut(st)}`;
    }
    const fp = fingerprint(value);
    return fp === null ? null : `o|${fp}`;
  }

  /**
   * A few seconds after a chat is saved, TypingMind's cloud sync stamps it
   * ("syncedAt"). Nothing else changes, but it used to count as an edit, so
   * every reply was uploaded twice and the two devices then traded stamps.
   * This second fingerprint leaves the stamp out: same content, no upload.
   */
  function bareSignature(value, kind) {
    let v = value;
    if (kind === "blob") return null;
    if (kind === "ls") {
      if (!value.includes('"syncedAt"')) return null;
      try { v = JSON.parse(value); } catch { return null; }
    }
    if (!v || typeof v !== "object") return null;
    return fingerprint(v, "syncedAt");
  }

  /** The fingerprints to remember for a value, ready to merge into a note. */
  function signaturesOf(key, value, kind, sig = contentSignature(key, value, kind)) {
    const out = { sig };
    if (sig === null) out.x = 1;
    const c = bareSignature(value, kind);
    if (c !== null) out.c = c;
    return out;
  }

  function classify(key, value) {
    if (value instanceof Blob) return "blob";
    return "idb";
  }

  /** Item -> raw plaintext bytes, ready to hash and seal. */
  async function serialise(kind, value) {
    if (kind === "ls") return enc.encode(value);
    if (kind === "blob") return new Uint8Array(await value.arrayBuffer());
    return enc.encode(JSON.stringify(value));
  }

  function matchesScannedValue(key, value, expected, storage = "idb") {
    if (expected === null) return storage === "ls" ? value === null : value === undefined;
    if (value === undefined || !expected || (expected.k === "ls" && value === null)) return false;
    const kind = expected.k === "ls" ? "ls" : classify(key, value);
    if (kind !== expected.k) return false;
    // Deep JSON values cannot use the bounded fingerprint. Compare the exact
    // scan serialization synchronously so the IndexedDB transaction stays open.
    if (expected.sig == null) {
      return kind === "idb" && typeof expected.raw === "string" && JSON.stringify(value) === expected.raw;
    }
    return contentSignature(key, value, kind) === expected.sig;
  }

  /**
   * Raw plaintext bytes -> value written back into the local database.
   * Returns the fingerprints of what was written, or false if the record is no
   * longer what the scan saw and was left alone.
   */
  async function materialise(key, kind, bytes, meta, expected = undefined) {
    if (kind === "ls") {
      const oldValue = localStorage.getItem(key);
      if (expected !== undefined && !matchesScannedValue(key, oldValue, expected, "ls")) return false;
      const text = dec.decode(bytes);
      localStorage.setItem(key, text);
      LiveSync.note(key, kind, false, oldValue);
      return signaturesOf(key, text, kind);
    }
    const value = kind === "blob"
      ? new Blob([bytes], { type: meta?.mime || "application/octet-stream" })
      : JSON.parse(dec.decode(bytes));
    if (await Local.putIdb(key, value, expected) === false) return false;
    LiveSync.note(key, kind);
    return signaturesOf(key, value, kind);
  }

  async function removeLocal(key, kind, expected = undefined) {
    const oldValue = kind === "ls" ? localStorage.getItem(key) : null;
    if (kind === "ls") {
      if (expected !== undefined && !matchesScannedValue(key, oldValue, expected, "ls")) return false;
      localStorage.removeItem(key);
    } else if (await Local.delIdb(key, expected) === false) return false;
    LiveSync.note(key, kind, true, oldValue);
    return true;
  }

  function modifiedTime(key, value, kind) {
    if (kind === "idb" && value && typeof value === "object") {
      const raw = value.updatedAt ?? value.updated_at ?? value.lastUpdated ?? value.modifiedAt;
      if (typeof raw === "number") return raw;
      if (raw) {
        const t = new Date(raw).getTime();
        if (!Number.isNaN(t)) return t;
      }
    }
    return null;
  }

  /**
   * The single conflict rule, used by both the pull loop and the push loop so
   * they are exact complements. An item can never be pulled and pushed in the
   * same cycle, and every device reaches the same verdict.
   *
   * `base` is what this device recorded the last time it agreed with Drive
   * about this item: the common ancestor of the two copies. It settles almost
   * everything on its own. If Drive still holds exactly the copy we last saw,
   * then whatever is different here happened afterwards and is the newer edit,
   * even when it is smaller.
   *
   * That last part matters. Deleting two answers out of a four-model response
   * makes the chat smaller without necessarily moving its updatedAt, so the
   * timestamp check below tied and the size check handed the win to the bigger
   * stale copy in Drive. The deleted answers came straight back on the next
   * sync. The ancestor check stops that: only this device moved, so this
   * device wins.
   *
   * Only when both sides moved since that common ancestor is it a genuine
   * conflict. Then newest wins; on an exact timestamp tie the larger payload
   * wins, because a chat captured while a reply was still arriving is always
   * smaller than the finished one; and a size tie falls back to the hash so
   * both devices land on the same answer instead of trading pushes forever.
   *
   * One more case has no ancestor and no date: a setting this device never
   * synced before. On a new or reset device that is TypingMind's own default,
   * written a moment ago, so "newest wins" replaced everyone's folders and
   * plugins with the factory ones. The copy in Drive is the real one.
   */
  function preferRemote(mine, r, base, guard = false) {
    if (mine.first) return true;
    if (base && base.h) {
      const localMoved = (mine.h || "") !== base.h;
      const remoteMoved = (r.h || "") !== base.h;
      if (localMoved && !remoteMoved) return false; // only this device edited it
      // Only the other one did, unless the "edit" is a stale copy of the very
      // entry this device replaced when it published (see staleCopy), or was
      // made without having seen this device's version (see siblingCopy).
      if (remoteMoved && !localMoved) {
        if (guard && staleCopy(r, base)) return false;
        if (!(guard && siblingCopy(r, base))) return true;
      }
    }
    const lm = mine.m || 0;
    const rm = r.m || 0;
    if (rm > lm) return true;
    if (lm > rm) return false;
    const ls = mine.s || 0;
    const rs = r.s || 0;
    if (rs !== ls) return rs > ls;
    return (r.h || "") > (mine.h || ""); // last resort, but deterministic
  }

  /**
   * Lost-update check. Drive has no conditional writes, so a device that read
   * the manifest just before this one published can write its older copy back
   * over it a moment later. Without this, the next sync here saw "only the
   * remote changed" and pulled the old version, so a finished answer vanished
   * from every device.
   *
   * `base.was` is recorded only by this device's own publications: the exact
   * manifest entries they replaced (hash prefix, parent pointer, time), the
   * last few. A remote entry identical to one in all three is that same old
   * entry put back, not a new edit: anything written deliberately by
   * another device carries its own parent pointer or time. Resets ("*")
   * always win, and pulled entries never carry `was`.
   */
  function staleCopy(r, base) {
    if (!Array.isArray(base.was) || typeof r.h !== "string") return false;
    if (r.p === RESET_PARENT) return false;
    const h = r.h.slice(0, PARENT_LEN);
    const stale = base.was.some((w) => w && w.h === h &&
      (r.p || "") === (w.p || "") &&
      (r.m || 0) === (w.m || 0));
    if (stale) log.info("Drive holds an older copy written over this device's version; keeping this device's version.");
    return stale;
  }

  /**
   * Two devices edited the same item at the same moment, and the second write
   * landed on top of the first. From here that looks like "only the remote
   * moved", so the overwritten edit was dropped even when it was the newer
   * one. The parent pointer gives it away: the remote version was made from
   * the same one as ours, or from one ours already replaced. That is a real
   * conflict, so the dates decide.
   */
  function siblingCopy(r, base) {
    if (r.p === RESET_PARENT) return false;
    if ((r.p || "") === (base.p || "")) return true; // also when both were made from nothing
    return !!r.p && Array.isArray(base.was) && base.was.some((w) => w && w.h === r.p);
  }

  /* ===================================================================== */
  /* Scanning                                                               */
  /* ===================================================================== */

  // What was read but isn't published yet. The next quick sync doesn't have to
  // read those records again. key -> { token, entry }
  const lastRead = new Map();
  let fullReadThisSession = false;

  /**
   * Produce the current local picture: every key, with its hash.
   *
   * quick     Reads only records with a change note, or without a trusted hash.
   * full      Reads everything except big records nothing has written to.
   * complete  Reads everything.
   * deep      Reads everything and hashes it again from scratch.
   *
   * localStorage is small, so it is always read in full.
   *
   * The consistency check compares the key set before and after the walk. If
   * something else (TypingMind's own sync, another tab) changed the database
   * mid-scan, we still sync content but refuse to reason about deletions.
   */
  async function scanLocal({ mode = "full" } = {}) {
    const deep = mode === "deep";
    const marks = Changes.list(); // before reading: a later write leaves a newer note
    const idbKeys = (await Local.idbKeys()).filter((key) => !Exclusions.test(key));
    const before = new Set([...idbKeys, ...Local.lsKeys()]);
    const items = new Map(); // key -> { h, k, m, s, sig, mime }
    const changed = []; // keys whose bytes we had to read

    let sliceStart = performance.now();
    const breathe = async () => {
      if (performance.now() - sliceStart < YIELD_AFTER_MS) return;
      await nextTask();
      sliceStart = performance.now();
    };

    const reuse = (key, known, sig = known.sig) => {
      const entry = { h: known.h, k: known.k, m: known.m, s: known.s, sig, mime: known.mime };
      if (known.kept) entry.kept = 1;
      items.set(key, entry);
    };

    const record = async (key, value, kind) => {
      const sig = contentSignature(key, value, kind);
      const known = state.items[key];

      // A file's fingerprint is only its size and type. If something wrote to
      // it, look at the content.
      const vague = kind === "blob" && marks.has(key);
      if (!deep && !vague && sig !== null && known && known.h && known.k === kind) {
        if (known.sig === sig) {
          reuse(key, known);
          return;
        }
        if (known.sig && known.c && known.c === bareSignature(value, kind)) {
          known.sig = sig; // only the cloud-sync stamp moved
          reuse(key, known);
          return;
        }
      }

      const bytes = await serialise(kind, value);
      const h = await hashBytes(bytes);
      const same = !!known && known.h === h;
      const sigs = signaturesOf(key, value, kind, sig);
      // Cache the verified fingerprint without changing the common ancestor
      // used for conflict resolution.
      if (same) {
        delete known.x;
        delete known.c;
        Object.assign(known, sigs);
      }
      // No date of its own? Then it counts from when it was first seen, not
      // from every later look while it waits its turn.
      const dated = modifiedTime(key, value, kind);
      const earlier = lastRead.get(key)?.entry;
      const seenAt = same ? known.m : earlier?.h === h ? earlier.m : nowMs();
      const entry = { h, k: kind, m: dated ?? seenAt, s: bytes.length, ...sigs };
      if (same && known.kept) entry.kept = 1;
      // Undated and never synced here: we can't tell how old it is. After a
      // deletion this device knows about, its presence means it was set again.
      if (!known && dated === null && !state.deleted[key]) entry.first = true;
      if (kind === "blob") entry.mime = value.type || "application/octet-stream";
      // Only this scan retains the fallback; it never enters saved sync state.
      if (kind === "idb" && sig === null) entry.raw = dec.decode(bytes);
      items.set(key, entry);
      if (!same) {
        changed.push(key);
        if (known && kind !== "ls" && !marks.has(key)) {
          // A full read found a change that left no note.
          if (fullReadThisSession) Changes.missed++;
          marks.set(key, Changes.note(key));
        }
      }
    };

    const skip = (key) => {
      if (deep || mode === "complete" || marks.has(key)) return false;
      const known = state.items[key];
      if (!known || !known.h || known.k === "ls" || (!known.sig && !known.x)) return false;
      return mode === "quick" || (known.s || 0) > BIG_ITEM_BYTES;
    };

    const todo = [];
    for (const key of idbKeys) {
      const prev = mode === "quick" ? lastRead.get(key) : undefined;
      if (skip(key)) reuse(key, state.items[key]);
      else if (prev && prev.token === (marks.get(key) || "")) items.set(key, { ...prev.entry });
      else todo.push(key);
    }
    for (let i = 0; i < todo.length;) {
      const batch = [];
      let bytes = 0;
      while (i < todo.length && batch.length < BATCH_MAX_ITEMS) {
        const size = state.items[todo[i]]?.s ?? BATCH_GUESS_BYTES;
        if (batch.length && bytes + size > BATCH_MAX_BYTES) break;
        batch.push(todo[i++]);
        bytes += size;
      }
      const rows = await Local.readMany(batch);
      while (rows.length) {
        const { key, value } = rows.shift(); // let go of each record once it is done
        await record(key, value, classify(key, value));
        await breathe();
      }
    }

    const lsKeys = Local.lsKeys();
    for (const key of lsKeys) {
      const value = localStorage.getItem(key);
      if (value === null) continue;
      await record(key, value, "ls");
      await breathe();
    }

    // Remember what is still waiting to be published, and forget the rest.
    for (const key of [...lastRead.keys()]) if (!items.has(key)) lastRead.delete(key);
    for (const key of [...todo, ...lsKeys]) {
      const entry = items.get(key);
      if (!entry || entry.raw !== undefined || state.items[key]?.h === entry.h) lastRead.delete(key);
      else lastRead.set(key, { token: marks.get(key) || "", entry: { ...entry } });
    }

    const after = await Local.keys();
    let consistent = before.size === after.size;
    if (consistent) {
      for (const k of before) {
        if (!after.has(k)) {
          consistent = false;
          break;
        }
      }
    }
    if (!consistent) {
      log.warn("Database changed during the scan; deletions will be re-checked next cycle.");
    }
    if (mode !== "quick") fullReadThisSession = true;

    return { items, changed, consistent, marks, read: todo.length, completedAt: nowMs() };
  }

  /* ===================================================================== */
  /* Manifest                                                              */
  /* ===================================================================== */

  function manifestFromMap(itemsMap, deleted, parent) {
    const items = {};
    for (const [key, v] of itemsMap) {
      items[key] = { h: v.h, k: v.k, m: v.m, s: v.s };
      if (v.mime) items[key].mime = v.mime;
      if (parent) items[key].p = parent;
    }
    return {
      v: 1,
      pv: MANIFEST_PARENTS,
      updated: nowMs(),
      device: state.device,
      items,
      deleted: deleted || {},
      files: recentFiles({}, itemsMap),
    };
  }

  /**
   * hash -> [file id, upload time] for what was uploaded in the last minutes.
   * The other devices look for a finished reply within a second or two, often
   * before Google's own list shows the file. With the id they can go straight
   * to it, which also saves them a search.
   */
  function recentFiles(known, uploads) {
    const cutoff = nowMs() - RECENT_FILE_MS;
    const files = new Map(Object.entries(known || {}).filter(([, f]) => Array.isArray(f) && f[1] > cutoff));
    for (const { h } of uploads.values()) {
      const file = Drive.index.get(BLOB_PREFIX + h);
      const t = file?.createdTime ? Date.parse(file.createdTime) : 0;
      if (t > cutoff) files.set(h, [file.id, t]);
    }
    return Object.fromEntries([...files].sort((a, b) => b[1][1] - a[1][1]).slice(0, RECENT_FILE_MAX));
  }

  /** All deletions either side knows about, each with its latest time. */
  function mergeTombstones(...maps) {
    const out = {};
    for (const map of maps) {
      for (const [key, d] of Object.entries(map || {})) {
        if (!out[key] || (d?.t || 0) > (out[key].t || 0)) out[key] = { t: d?.t || 0 };
      }
    }
    return out;
  }

  /**
   * An item and a deletion of the same key can't both stand: the later one
   * does. Deletions used to win regardless, so something set again after it
   * was removed could never be published.
   */
  function settleTombstones(manifest) {
    for (const key of Object.keys(manifest.deleted)) {
      const item = manifest.items[key];
      if (!item) continue;
      if ((item.m || 0) > (manifest.deleted[key].t || 0)) delete manifest.deleted[key];
      else delete manifest.items[key];
    }
  }

  function pruneTombstones(deleted) {
    const cutoff = nowMs() - TOMBSTONE_TTL_MS;
    let removed = 0;
    for (const key of Object.keys(deleted)) {
      if ((deleted[key]?.t || 0) < cutoff) {
        delete deleted[key];
        removed++;
      }
    }
    return removed;
  }

  /** Cheap comparison so an unchanged manifest is never rewritten. */
  function manifestDiffers(a, b) {
    const ak = Object.keys(a.items);
    const bk = Object.keys(b.items || {});
    if (ak.length !== bk.length) return true;
    for (const k of ak) {
      const x = a.items[k];
      const y = b.items[k];
      if (!y || y.h !== x.h || (y.m || 0) !== (x.m || 0)) return true;
    }
    const ad = Object.keys(a.deleted);
    const bd = Object.keys(b.deleted || {});
    if (ad.length !== bd.length) return true;
    for (const k of ad) if (!b.deleted || !b.deleted[k]) return true;
    return false;
  }

  /* ===================================================================== */
  /* The sync engine                                                        */
  /* ===================================================================== */

  const Engine = {
    running: false,
    status: "idle", // idle | syncing | ok | warn | error | auth
    message: "",
    listeners: new Set(),
    lastError: "",
    followUp: false, // something was held back; check again soon
    blocked: new Set(), // incoming chats waiting for a reply or an edit to end
    heldSince: new Map(), // outgoing chats waiting for their reply to end
    overdue: new Set(), // ...that waited long enough
    settingSent: new Map(), // localStorage key -> when it last went up
    settingHeld: false, // a setting is waiting for its next turn
    broken: new Map(), // content Drive doesn't have -> { n, until }
    stats: { local: 0, remote: 0, pulled: 0, pushed: 0, removed: 0 },

    on(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    },

    emit(status, message) {
      if (status) this.status = status;
      this.message = message ?? this.message;
      for (const fn of this.listeners) {
        try {
          fn(this.status, this.message);
        } catch {
          /* a broken listener must not break sync */
        }
      }
    },

    configured() {
      return !!(readCfg(K.clientId, "").trim() && readCfg(K.passphrase, "").trim());
    },

    /** Names the missing piece, rather than just saying something is wrong. */
    describeMissing() {
      const id = readCfg(K.clientId, "").trim();
      const pass = readCfg(K.passphrase, "").trim();
      if (!id && !pass) return "Add a Google Client ID and a passphrase, then tap Save settings.";
      if (!id) return "Add a Google Client ID, then tap Save settings.";
      return "Add a passphrase, then tap Save settings.";
    },

    /** Sign in and refresh the folder index. Every public operation needs this. */
    async ready() {
      await Drive.auth({ interactive: false });
      await Drive.buildIndex();
    },

    /* --- key material ---------------------------------------------------- */

    async ensureKey() {
      const pass = readCfg(K.passphrase, "").trim();
      if (!pass) {
        this._verifiedKeyCache = null;
        throw new Error("Set a passphrase before syncing.");
      }

      // Every operation brings the Drive index up to date first. A verified key
      // is reusable only while that index reports the exact same keyinfo
      // file/version, folder, OAuth client and passphrase. Keep this in memory.
      const entry = Drive.index.get(KEYINFO);
      const clientId = readCfg(K.clientId, "").trim();
      const signature = clientId && Drive.folderId && entry?.id &&
        typeof entry.version === "string" && entry.version.length
        ? JSON.stringify([clientId, Drive.folderId, entry.id, entry.version, pass])
        : null;
      const cached = this._verifiedKeyCache;
      if (signature && cached?.signature === signature &&
          cached.key === Crypto._key && cached.keyFor === Crypto._keyFor) {
        return cached.key;
      }
      this._verifiedKeyCache = null;

      try {
        let info = null;
        if (Drive.has(KEYINFO)) {
          const bytes = await Drive.get(KEYINFO);
          info = JSON.parse(dec.decode(bytes));
        }

        if (!info) {
          const salt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
          const key = await Crypto.derive(pass, salt, PBKDF2_ITERATIONS);
          const verifier = bytesToB64(await Crypto.seal(key, enc.encode(VERIFIER_TEXT)));
          info = { v: 1, salt, iterations: PBKDF2_ITERATIONS, verifier };
          await Drive.put(KEYINFO, enc.encode(JSON.stringify(info)), "application/json");
          // The next operation reads it back and verifies it before the
          // version-based shortcut applies.
          log.info("Initialised a new encrypted folder.");
          return key;
        }

        const key = await Crypto.derive(pass, info.salt, info.iterations || PBKDF2_ITERATIONS);
        const opened = await Crypto.open(key, b64ToBytes(info.verifier));
        if (dec.decode(opened) !== VERIFIER_TEXT) {
          throw new Error("The passphrase does not match this Drive folder.");
        }
        if (signature && Crypto._key === key) {
          this._verifiedKeyCache = { signature, key, keyFor: Crypto._keyFor };
        }
        return key;
      } catch (error) {
        this._verifiedKeyCache = null;
        throw error;
      }
    },

    /* --- remote manifest -------------------------------------------------- */

    /**
     * The sync list from Drive. The last copy is kept in memory with its
     * checksum and the version Drive reported just BEFORE the download.
     * Versions only go up, so if Drive still reports that version, or the same
     * checksum, the copy is current and `reuse` can skip the download.
     * Treat the result as read-only.
     */
    async readManifest(key, { reuse = false } = {}) {
      const entry = Drive.index.get(MANIFEST);
      if (!entry) return { v: 1, updated: 0, items: {}, deleted: {} };
      const kept = this._manifest;
      if (reuse && kept && kept.id === entry.id) {
        if (entry.version !== undefined && kept.version === String(entry.version)) return kept.data;
        if (entry.sha && kept.sha === entry.sha) {
          kept.version = String(entry.version); // Google renumbered the same content
          return kept.data;
        }
      }
      this._manifest = null;
      try {
        const sealed = await Drive.get(MANIFEST);
        const plain = await Crypto.open(key, sealed);
        const m = JSON.parse(dec.decode(plain));
        m.items = m.items || {};
        m.deleted = m.deleted || {};
        Drive.learn(m.files);
        this._manifest = {
          id: entry.id,
          version: entry.version === undefined ? "" : String(entry.version),
          sha: toHex(await crypto.subtle.digest("SHA-256", sealed)),
          data: m,
        };
        return m;
      } catch (e) {
        if (e.__notFound) return { v: 1, updated: 0, items: {}, deleted: {} };
        throw e;
      }
    },

    /**
     * Publish the sync list. Returns { id, version, sha } when Google confirms
     * that this version is exactly what we sent, otherwise null.
     */
    async writeManifest(key, manifest, checkedAt = 0) {
      const sealed = await Crypto.seal(key, enc.encode(JSON.stringify(manifest)));
      // Android can freeze an app in the background for hours, also between the
      // last look at Drive and this line. Then look again before writing.
      const entry = Drive.index.get(MANIFEST);
      if (checkedAt && entry && nowMs() - checkedAt > 3000) {
        const now = await Drive.fileMeta(entry.id);
        if (String(now?.version) !== String(entry.version) && !(entry.sha && now?.sha256Checksum === entry.sha)) {
          throw new Error("Another device synced in the meantime. Trying again.");
        }
      }
      this._manifest = null;
      const meta = await Drive.put(MANIFEST, sealed);
      state.remoteUpdated = manifest.updated;
      if (!meta || meta.version === undefined || !meta.sha256Checksum) return null;
      const sha = toHex(await crypto.subtle.digest("SHA-256", sealed));
      if (sha !== meta.sha256Checksum) return null;
      const seen = { id: meta.id, version: String(meta.version), sha };
      this._manifest = { ...seen, data: manifest };
      return seen;
    },

    /**
     * The manifest as it is in Drive right now. `remote` was downloaded after
     * the index recorded version `observed`; Drive versions only ever go up,
     * so if Drive still reports that same version, `remote` is current and a
     * small metadata request replaces a second full download.
     */
    async freshManifest(key, remote, observed) {
      if (observed && remote) {
        try {
          const meta = await Drive.fileMeta(observed.id);
          if (meta && !meta.trashed && meta.id === observed.id && meta.version !== undefined) {
            Drive.noteMeta(MANIFEST, meta);
            if (String(meta.version) === observed.version || (observed.sha && meta.sha256Checksum === observed.sha)) {
              return remote;
            }
          }
        } catch (e) {
          log.info("Manifest version check failed; reading it again:", e.message);
        }
      }
      return this.readManifest(key);
    },

    // Manual repairs share the normal cycle's lock and busy flag. Reserve the
    // flag before requesting a Web Lock so another action in this tab cannot
    // slip into the asynchronous acquisition gap.
    async runExclusiveOperation(operation, args) {
      if (this.running) throw new Error("Sync is already running. Wait for it to finish, then try again.");
      this.running = true;
      try {
        const run = () => {
          adoptSavedState();
          return operation.apply(this, args);
        };
        if (typeof navigator !== "undefined" && navigator.locks?.request) {
          return await navigator.locks.request("tmds-drive-sync", { ifAvailable: true }, async (lock) => {
            if (!lock) throw new Error("Sync is running in another tab. Wait for it to finish, then try again.");
            try { return await run(); }
            finally { await LiveSync.flush(); }
          });
        }
        try { return await run(); }
        finally { await LiveSync.flush(); }
      } finally {
        this.running = false;
      }
    },

    /* --- the cycle -------------------------------------------------------- */

    async sync(options = {}) {
      if (this.running) return false;
      this.lockBusy = false;
      // One automatic/manual cycle at a time across tabs of this site, where
      // Web Locks is available. Other devices still use the original merge.
      const run = async () => {
        const success = await this.runSync(options);
        if (success) Scheduler.planFollowUp();
        return success;
      };
      try {
        if (typeof navigator !== "undefined" && navigator.locks?.request) {
          return await navigator.locks.request("tmds-drive-sync", { ifAvailable: true }, (lock) => {
            if (!lock) { this.lockBusy = true; return false; }
            return run();
          });
        }
        return await run();
      } catch (e) {
        this.lastError = e.message || "Could not start sync.";
        this.emit("error", this.lastError);
        log.warn("Sync could not finish:", e);
        return false;
      }
    },

    /** A reply that has been streaming this long goes up as it is. */
    heldTooLong(key) {
      const since = this.heldSince.get(key);
      return !!since && nowMs() - since > REPLY_HOLD_MAX_MS;
    },

    /**
     * Automatic syncs leave two things for later: a chat whose reply is still
     * coming in, and a setting that went up less than a minute ago. Some
     * settings change constantly (the message draft, the last opened chat,
     * scroll positions) and would otherwise mean an upload every few seconds.
     */
    holdBack(key, l) {
      if (l.k === "ls") {
        const sent = this.settingSent.get(key);
        if (!sent || nowMs() - sent >= SETTING_REPEAT_MS) return false;
        this.settingHeld = true;
        return true;
      }
      if (!LiveSync.isGenerating(key)) {
        this.heldSince.delete(key);
        return false;
      }
      if (this.heldTooLong(key)) {
        this.heldSince.set(key, nowMs());
        this.overdue.add(key);
        return false;
      }
      if (!this.heldSince.has(key)) this.heldSince.set(key, nowMs());
      return true;
    },

    /** Both sides hold the same content: that is now the last agreed copy. */
    agree(key, mine, r) {
      const base = state.items[key];
      if (base && base.h === r.h && !base.kept) return;
      const entry = { h: r.h, k: mine.k, m: r.m, s: mine.s, sig: mine.sig };
      for (const f of ["mime", "c", "x"]) if (mine[f] !== undefined) entry[f] = mine[f];
      if (r.p) entry.p = r.p;
      state.items[key] = entry;
      delete state.deleted[key];
      delete state.pendingDel[key];
    },

    /**
     * @param mode    see scanLocal; empty picks quick when the change notes work
     * @param force   asked for by a person: list the folder again, hold nothing back
     */
    async runSync({ deep = false, mode = "", reason = "auto", force = false } = {}) {
      if (this.running) {
        log.info("Sync already running; skipping.");
        return false;
      }
      if (!this.configured()) {
        this.emit("idle", this.describeMissing());
        return false;
      }
      this.running = true;
      this.lastError = "";
      this.followUp = false;
      this.settingHeld = false;
      this.blocked.clear();
      // A quick check that finds nothing is over in a blink; don't flash for it.
      const announce = setTimeout(() => this.emit("syncing", "Syncing..."), force ? 0 : 600);

      const scanMode = deep || forceDeepOnce ? "deep" : mode || (Changes.watching ? "quick" : "full");
      const quick = scanMode === "quick";
      const startedAt = nowMs();

      try {
        adoptSavedState();
        await Drive.auth({ interactive: false });
        await Drive.refreshIndex(force || !quick);
        const listed = Drive.listedAt >= startedAt; // the file list is complete, not a reused one
        // Acknowledge only the version seen BEFORE this cycle, or the one this
        // cycle wrote itself. A post-sync metadata read could hide a concurrent
        // remote edit we never pulled.
        const manifestBefore = Drive.index.get(MANIFEST);
        const observed = manifestBefore?.version !== undefined
          ? { id: manifestBefore.id, version: String(manifestBefore.version), sha: manifestBefore.sha || "" } : null;
        const key = await this.ensureKey();

        const [manifestRead, scanRead] = await Promise.allSettled([
          this.readManifest(key, { reuse: quick && !force }),
          scanLocal({ mode: scanMode }),
        ]);
        if (manifestRead.status === "rejected") throw manifestRead.reason;
        if (scanRead.status === "rejected") throw scanRead.reason;
        const remote = manifestRead.value;
        const scan = scanRead.value;
        const local = scan.items;
        // Stale-copy detection needs every writer to keep parent pointers.
        // A manifest last written by an older build turns it off (see staleCopy).
        const guardRemote = remote.pv === MANIFEST_PARENTS;

        this.stats.local = local.size;
        this.stats.remote = Object.keys(remote.items).length;

        pruneTombstones(state.deleted);
        const deleted = mergeTombstones(remote.deleted, state.deleted);
        pruneTombstones(deleted);

        /* ---- 0. what disappeared, and can we trust it? ------------------ */

        // Items we know we had, that the local database no longer reports.
        // This is either a real deletion or a damaged/partial read, and the
        // two look identical from here. The share that vanished tells us which
        // is more likely.
        const missing = new Set();
        for (const lkey of Object.keys(state.items)) {
          if (Exclusions.test(lkey)) continue;
          if (local.has(lkey) || deleted[lkey]) continue;
          missing.add(lkey);
        }
        const knownCount = Object.keys(state.items).length;
        // Everything vanishing at once is almost never a real user action:
        // TypingMind always keeps some settings behind, so that alone counts
        // as damage no matter how small the library is. Below that, a majority
        // disappearing is only suspicious once there are a few of them.
        const massDisappearance =
          knownCount > 0 &&
          (missing.size === knownCount ||
            (missing.size >= DELETE_ABSOLUTE_FLOOR &&
              missing.size / knownCount > DELETE_RATIO_LIMIT));

        if (massDisappearance) {
          // Treat the local database as damaged rather than deliberately
          // emptied: restore from the cloud instead of propagating deletions.
          log.warn(
            `${missing.size} of ${knownCount} items are missing locally. ` +
              `Treating this as a damaged local database and restoring from Drive ` +
              `rather than deleting anything. If you really did delete them, ` +
              `use "Push local over cloud".`
          );
        }
        const trustDeletions = scan.consistent && !massDisappearance;

        /* ---- 1. work out what to pull ---------------------------------- */

        const toPull = [];
        const pullSet = new Set();
        for (const [rkey, r] of Object.entries(remote.items)) {
          if (Exclusions.test(rkey)) continue;
          const mine = local.get(rkey);
          const tomb = deleted[rkey];

          // A tombstone newer than the remote copy means it was deleted after
          // that version was written. Don't resurrect it.
          if (tomb && tomb.t >= (r.m || 0)) continue;

          if (!mine) {
            const known = state.items[rkey];
            // We had this exact version and now it's gone. That's a pending
            // deletion, not a missing download: re-fetching it here would
            // resurrect it before the quorum ever got to run. Unless the whole
            // database looks damaged, in which case healing wins.
            if (known && known.h === r.h && !massDisappearance) continue;
            toPull.push([rkey, r]);
            pullSet.add(rkey);
            continue;
          }
          if (mine.h === r.h) {
            this.agree(rkey, mine, r);
            continue;
          }
          if (!preferRemote(mine, r, state.items[rkey], guardRemote)) continue;
          toPull.push([rkey, r]);
          pullSet.add(rkey);
        }

        /* ---- 2. remote deletions we should apply ------------------------ */

        const deleteSet = new Set();
        for (const [dkey, d] of Object.entries(remote.deleted || {})) {
          if (Exclusions.test(dkey)) continue;
          if (pullSet.has(dkey)) continue; // a newer copy exists; don't delete it
          const mine = local.get(dkey);
          if (!mine) continue;
          if (mine.kept) continue;
          if (mine.first) {
            // Deleted elsewhere long before this device ever synced it. Leave
            // the local copy alone, and only share it if it changes here.
            const entry = { h: mine.h, k: mine.k, m: 0, s: mine.s, sig: mine.sig, kept: 1 };
            for (const f of ["c", "x"]) if (mine[f] !== undefined) entry[f] = mine[f];
            state.items[dkey] = entry;
            mine.kept = 1;
            continue;
          }
          if ((mine.m || 0) > (d.t || 0)) continue; // edited after the delete: keep it
          deleteSet.add(dkey);
        }

        /* ---- 3. apply pulls --------------------------------------------- */

        let pulled = 0;
        const pulledKeys = new Set();
        const wantedNow = new Set(toPull.map(([, r]) => r.h));
        for (const h of [...this.broken.keys()]) if (!wantedNow.has(h)) this.broken.delete(h);
        const fetchable = force ? toPull : toPull.filter(([, r]) => !this.isBroken(r.h));
        if (fetchable.length) {
          this.emit("syncing", `Downloading ${fetchable.length} item${fetchable.length > 1 ? "s" : ""}...`);
          await Drive.locate(fetchable.map(([, r]) => BLOB_PREFIX + r.h));
          const results = await pool(fetchable, DOWNLOAD_CONCURRENCY, async ([rkey, r]) => {
            let plain;
            try {
              plain = await this.fetchContent(key, r.h);
              this.broken.delete(r.h);
            } catch (e) {
              if (!e.__network) this.markBroken(r.h); // a dropped connection has its own follow-up
              throw e;
            }
            // Leave a generating/edited chat alone; retry after it settles.
            if (LiveSync.isBusy(rkey)) {
              this.blocked.add(rkey);
              return null;
            }
            const sigs = await materialise(rkey, r.k, plain, r, local.get(rkey) || null);
            if (sigs === false) {
              // It changed after the scan. Read it properly next time.
              if (r.k !== "ls") Changes.note(rkey);
              this.followUp = true;
              return null;
            }
            state.items[rkey] = { h: r.h, k: r.k, m: r.m, s: r.s, mime: r.mime, ...sigs };
            if (r.p) state.items[rkey].p = r.p;
            delete state.deleted[rkey];
            delete state.pendingDel[rkey];
            delete deleted[rkey];
            return rkey;
          });
          for (const [i, res] of results.entries()) {
            if (res.ok && res.value) {
              pulled++;
              pulledKeys.add(res.value);
            } else if (!res.ok) {
              if (!this.isBroken(fetchable[i][1].h)) this.followUp = true;
              log.warn("Download failed:", res.error.message);
            }
          }
        }

        let removedLocally = 0;
        for (const dkey of deleteSet) {
          const kind = local.get(dkey).k;
          try {
            if (LiveSync.isBusy(dkey)) {
              this.blocked.add(dkey);
              continue;
            }
            if (await removeLocal(dkey, kind, local.get(dkey)) === false) {
              if (kind !== "ls") Changes.note(dkey);
              this.followUp = true;
              continue;
            }
            delete state.items[dkey];
            state.deleted[dkey] = { t: remote.deleted[dkey].t };
            removedLocally++;
          } catch (e) {
            this.followUp = true;
            log.warn(`Could not delete "${dkey}":`, e.message);
          }
        }

        // Make committed downloads visible before uploads, snapshots or GC.
        // Flush the whole batch together so downloaded attachments are ready.
        await LiveSync.flush();

        /* ---- 4. work out what to push ----------------------------------- */

        let toPush = [];
        const toHeal = []; // agreed content whose file is missing from Drive
        const heldKeys = new Set();
        for (const [lkey, l] of local) {
          if (deleteSet.has(lkey)) continue;
          if (pullSet.has(lkey)) continue; // remote won; never push over it
          const r = remote.items[lkey];
          const tomb = deleted[lkey];
          if (tomb && (l.kept || (l.m || 0) <= tomb.t)) continue; // it's genuinely deleted
          if (r) {
            if (r.h === l.h) {
              if (listed && !Drive.has(BLOB_PREFIX + r.h) && nowMs() - (r.m || 0) > RECENT_FILE_MS) toHeal.push(lkey);
              continue;
            }
            if (preferRemote(l, r, state.items[lkey], guardRemote)) continue; // exact complement
          }
          if (!force && this.holdBack(lkey, l)) {
            heldKeys.add(lkey);
            continue;
          }
          toPush.push(lkey);
        }

        /* ---- 5. local deletions, behind the quorum ----------------------- */

        const newTombstones = [];
        const fastDeletes = new Map();
        for (const lkey of Object.keys(state.pendingDel)) {
          if (local.has(lkey)) delete state.pendingDel[lkey];
        }

        if (massDisappearance) {
          state.pendingDel = {};
          this.emit("warn", `Restoring ${missing.size} items that vanished locally.`);
        } else if (trustDeletions) {
          // An item has to be gone across two separate scans, at least
          // DELETE_MIN_AGE_MS apart, before we tell other devices about it.
          const t = nowMs();
          for (const ckey of missing) {
            if (pullSet.has(ckey)) continue;
            const intent = ChatChanges.deletion(ckey, remote.items[ckey]);
            if (intent) {
              fastDeletes.set(ckey, intent);
              continue;
            }
            const p = state.pendingDel[ckey] || { first: t, seen: 0 };
            p.seen++;
            state.pendingDel[ckey] = p;
            if (p.seen >= DELETE_MIN_SIGHTINGS && t - p.first >= DELETE_MIN_AGE_MS) {
              // Dated to when it went missing, so an edit made elsewhere after
              // that survives. Always later than the version being deleted,
              // even if clocks disagree.
              const when = Math.max(p.first, (remote.items[ckey]?.m || 0) + 1);
              deleted[ckey] = { t: when };
              state.deleted[ckey] = { t: when };
              delete state.items[ckey];
              delete state.pendingDel[ckey];
              newTombstones.push(ckey);
            }
          }
        }

        /* ---- 6. apply pushes -------------------------------------------- */

        let pushed = 0;
        let deferred = 0;
        const pushedKeys = new Set();
        const stagedUploads = new Map();
        if (toPush.length) {
          this.emit("syncing", `Uploading ${toPush.length} item${toPush.length > 1 ? "s" : ""}...`);

          // A reply that is still streaming changes every few hundred
          // milliseconds. Pause, then read each candidate again: anything that
          // moved in the meantime is still being written, so it is held back
          // and re-checked in a few seconds rather than published half done.
          // Downloads and manifest processing count toward the same settle
          // window; every candidate still waits at least 1200ms after scanning.
          // Two exceptions don't need the pause: settings, which are saved in
          // one go, and a chat whose own view says it has finished (not
          // generating, not being edited). Those go up right away, and any
          // other chat follows in the next sync.
          const calm = toPush.filter((lkey) => !lkey.startsWith("CHAT_") || LiveSync.isSettled(lkey));
          if (calm.length && calm.length < toPush.length && !force) {
            toPush = calm;
            this.followUp = true;
          }
          // A big batch checks many files against the list; make sure it is a new one.
          if (toPush.length > 20 && nowMs() - Drive.listedAt > 60000) await Drive.buildIndex();
          const settleRemaining = SETTLE_DELAY_MS - (nowMs() - scan.completedAt);
          if (calm.length < toPush.length && settleRemaining > 0) await sleep(settleRemaining);

          const results = await pool(toPush, UPLOAD_CONCURRENCY, async (lkey) => {
            const l = local.get(lkey);
            const value = l.k === "ls" ? localStorage.getItem(lkey) : await Local.getIdb(lkey);
            if (value === null || value === undefined) return null;

            const bytes = await serialise(l.k, value);
            const h = await hashBytes(bytes);
            const stable = h === l.h;

            if (!stable) {
              lastRead.delete(lkey);
              const skips = (deferCounts.get(lkey) || 0) + 1;
              // A chat that changed during the pause but has now finished
              // (its final save landed) is published straight away rather
              // than held for another cycle.
              const done = LiveSync.isSettled(lkey) || this.overdue.has(lkey);
              if (skips <= SETTLE_MAX_SKIPS && !done) {
                deferCounts.set(lkey, skips);
                deferred++;
                return null;
              }
              // Something writes to this key constantly. Publish what we have
              // so it can't block the rest of the library forever.
              if (done) log.info(`"${lkey}" finished during the pause; publishing the final version.`);
              else log.info(`"${lkey}" keeps changing; publishing the current version.`);
            }
            deferCounts.delete(lkey);
            this.overdue.delete(lkey);

            const name = BLOB_PREFIX + h;
            // Content addressing: if that exact content is already up there,
            // the upload is a no-op and we only record the mapping. Content
            // the current list doesn't use could have been cleaned up since.
            const there = Drive.has(name) && (remote.items[lkey]?.h === h || await Drive.confirm(name));
            if (!there) await Drive.putOnce(name, () => Crypto.seal(key, bytes));

            const entry = {
              h,
              k: l.k,
              m: stable ? l.m : modifiedTime(lkey, value, l.k) ?? nowMs(),
              s: bytes.length,
              ...signaturesOf(lkey, value, l.k),
            };
            if (l.k === "blob") entry.mime = value.type || "application/octet-stream";
            else if (l.mime) entry.mime = l.mime;
            // Parent pointer: the version this one was edited from. Publishing
            // the same content again (re-claiming it) keeps the old pointer.
            const base = state.items[lkey];
            const parent = base && base.h && !base.kept ? (base.h === h ? base.p : base.h.slice(0, PARENT_LEN)) : "";
            if (parent) entry.p = parent;
            stagedUploads.set(lkey, entry);
            return lkey;
          });

          for (const res of results) {
            if (res.ok && res.value) {
              pushed++;
              pushedKeys.add(res.value);
            } else if (!res.ok) {
              this.followUp = true;
              log.warn("Upload failed:", res.error.message);
            }
          }
        }

        if (deferred) {
          this.followUp = true;
          log.info(`${deferred} item(s) still being written; re-checking shortly.`);
        }

        if (toHeal.length) await this.heal(key, toHeal, local);

        /* ---- 7. write the manifest -------------------------------------- */

        // Leftovers of never-sync keys go out of the list too. Once a day at
        // most: a device still on an older version would put them back, and the
        // two must not argue about it all day.
        const purge = nowMs() - (state.purgedAt || 0) > 24 * 60 * 60 * 1000 &&
          [remote.items, remote.deleted].some((map) => Object.keys(map).some((k) => Exclusions.builtIn(k)));

        const assemble = (fresh) => {
          const guardFresh = fresh.pv === MANIFEST_PARENTS;
          const out = {
            v: 1,
            pv: MANIFEST_PARENTS,
            updated: nowMs(),
            device: state.device,
            items: Object.assign({}, fresh.items),
            deleted: mergeTombstones(fresh.deleted, deleted),
            files: recentFiles(fresh.files, stagedUploads),
          };
          pruneTombstones(out.deleted);

          // Publish from what this device actually holds now, not from the
          // pre-pull scan. Version 1 looped over the scan here, which quietly
          // wrote its own stale copy of every item it had just pulled back over
          // the newer entry, and that is what dragged truncated chats around
          // between devices.
          for (const lkey of new Set([...Object.keys(state.items), ...stagedUploads.keys()])) {
            if (Exclusions.test(lkey)) continue;
            const s = stagedUploads.get(lkey) || state.items[lkey];
            if (!s || !s.h) continue;
            const isNew = !(lkey in out.items);
            // Only claim an item we just uploaded, or one the manifest lost
            // while we still hold it. Everything else keeps the remote entry.
            if (!pushedKeys.has(lkey) && !(isNew && local.has(lkey) && !s.kept)) continue;
            // Apply the same conflict rule to edits that arrived during upload.
            // The old ancestor is still intact because uploads are only staged.
            const latest = fresh.items[lkey];
            if (stagedUploads.has(lkey) && latest && latest.h !== s.h &&
                preferRemote(s, latest, state.items[lkey], guardFresh)) {
              this.followUp = true;
              continue;
            }
            // Never point the manifest at content that isn't actually in Drive.
            if (!Drive.has(BLOB_PREFIX + s.h)) continue;
            const entry = { h: s.h, k: s.k, m: s.m, s: s.s };
            if (s.mime) entry.mime = s.mime;
            if (s.p) entry.p = s.p;
            out.items[lkey] = entry;
          }
          settleTombstones(out);
          if (purge) {
            for (const map of [out.items, out.deleted]) {
              for (const k of Object.keys(map)) if (Exclusions.builtIn(k)) delete map[k];
            }
          }
          return out;
        };

        // Most syncs have nothing to publish, and then there is nothing to
        // re-read either. Otherwise read the list again first: another device
        // may have written while we worked. When Drive still reports the
        // version this cycle started from, the copy read at the start is
        // exactly what is there now.
        let merged = assemble(remote);
        let wrote = false;
        let written = null;
        if (fastDeletes.size || manifestDiffers(merged, remote)) {
          const fresh = await this.freshManifest(key, remote, observed);
          const checkedAt = nowMs();
          // Another device wrote meanwhile: its changes still have to be pulled.
          if (fresh !== remote && manifestDiffers(fresh, remote)) this.followUp = true;
          if (fastDeletes.size) {
            // A native delete is stronger evidence than a missing scan, but a
            // recreated chat or a different remote version must still be kept.
            const presentNow = await Local.keys();
            for (const [ckey, intent] of fastDeletes) {
              if (presentNow.has(ckey) || ChatChanges.deletion(ckey, fresh.items[ckey]) !== intent) {
                this.followUp = true;
                continue;
              }
              const t = Math.max(intent.t, (fresh.items[ckey]?.m || 0) + 1);
              deleted[ckey] = { t };
              state.deleted[ckey] = { t };
              delete state.items[ckey];
              delete state.pendingDel[ckey];
              newTombstones.push(ckey);
            }
          }
          merged = assemble(fresh);
          if (manifestDiffers(merged, fresh)) {
            written = await this.writeManifest(key, merged, checkedAt);
            wrote = true;
            if (purge) state.purgedAt = nowMs();
          }
          // Uploading a blob is not publication. Keep the old common ancestor
          // until the manifest write succeeds so a failed write can be retried.
          for (const [lkey, entry] of stagedUploads) {
            const published = merged.items[lkey];
            if (published && published.h === entry.h && published.k === entry.k) {
              // Remember exactly which entry this write replaced, so a stale
              // copy of it written back by a slower device is recognised. Quick
              // successive edits from here, and republishing the same version,
              // keep the last few replaced entries.
              const prior = fresh.items[lkey];
              if (wrote && prior && prior.h && prior.h !== entry.h) {
                const before = state.items[lkey];
                const ours = before && (before.h === prior.h || before.h === entry.h);
                const chain = ours && Array.isArray(before.was) ? before.was : [];
                entry.was = [{ h: String(prior.h).slice(0, PARENT_LEN), p: prior.p || "", m: prior.m || 0 }, ...chain].slice(0, 5);
              }
              state.items[lkey] = entry;
              delete state.deleted[lkey];
              lastRead.delete(lkey);
              if (entry.k === "ls") this.settingSent.set(lkey, nowMs());
            } else {
              // A newer remote edit/deletion won the final merge. Keep the old
              // ancestor until the next cycle can reconcile that actual version.
              pushedKeys.delete(lkey);
              pushed--;
              this.followUp = true;
            }
          }
        }
        for (const ckey of newTombstones) ChatChanges.clear(ckey);

        // Clear the notes this sync dealt with. A record written again in the
        // meantime carries a newer note, which stays.
        for (const [mkey, token] of scan.marks) {
          const l = local.get(mkey);
          const done = !l || pulledKeys.has(mkey) || pushedKeys.has(mkey) || state.items[mkey]?.h === l.h;
          if (done) Changes.settle(mkey, token);
          else if (!heldKeys.has(mkey)) Changes.tried.set(mkey, token);
        }

        /* ---- 8. housekeeping -------------------------------------------- */

        const finishedAt = nowMs();
        if (!quick) state.lastFull = finishedAt;
        if (scanMode === "complete" || scanMode === "deep") state.lastDeepScan = finishedAt;
        if (scanMode === "deep") {
          state.sigScheme = SIGNATURE_SCHEME;
          forceDeepOnce = false;
        }
        this.stats = {
          local: local.size,
          remote: Object.keys(merged.items).length,
          pulled,
          pushed,
          removed: removedLocally,
        };
        LastRun.write(this.stats.local, this.stats.remote);
        saveState();

        await this.maybeAutoSnapshot(key, merged);
        if (!quick) await this.maybeGc(key);

        const bits = [];
        if (pulled) bits.push(`${pulled} in`);
        if (pushed) bits.push(`${pushed} out`);
        if (removedLocally) bits.push(`${removedLocally} removed`);
        if (newTombstones.length) bits.push(`${newTombstones.length} deleted`);
        if (deferred) bits.push(`${deferred} still being written`);
        clearTimeout(announce);
        this.emit(
          scan.consistent ? "ok" : "warn",
          bits.length ? `Synced: ${bits.join(", ")}.` : "Up to date."
        );
        log.info(`Sync done (${reason}, ${scanMode}, ${scan.read} read):`, this.stats);
        // Anything unfinished has its own follow-up, so this version of the
        // list counts as seen either way.
        Scheduler.acknowledge(written || observed);
        return true;
      } catch (e) {
        this.lastError = e.message;
        clearTimeout(announce);
        if (Drive.authNeeded || /sign-in|token|passphrase/i.test(e.message)) {
          this.emit("auth", e.message);
        } else {
          this.emit("error", e.message);
        }
        log.error("Sync failed:", e);
        return false;
      } finally {
        clearTimeout(announce);
        // Keep the busy flag and Web Lock until successful downloads have
        // reached the view, including after a later network operation fails.
        try { await LiveSync.flush(); }
        finally { this.running = false; }
      }
    },

    /** Download and decrypt one piece of content. */
    async fetchContent(key, h) {
      const name = BLOB_PREFIX + h;
      const listed = Drive.has(name);
      try {
        return await Crypto.open(key, await Drive.get(name));
      } catch (e) {
        if (!e.__notFound || !listed) throw e;
        await Drive.locate([name]); // that file is gone, but there may be a new one
        return Crypto.open(key, await Drive.get(name));
      }
    },

    /**
     * Content that isn't in Drive, or can't be read, is tried again after 3
     * seconds, then ever later. A file that is only slow to show up arrives
     * quickly, and one that is really gone doesn't keep everyone busy.
     */
    isBroken(h) {
      return (this.broken.get(h)?.until || 0) > nowMs();
    },

    markBroken(h) {
      const n = (this.broken.get(h)?.n || 0) + 1;
      this.broken.set(h, { n, until: nowMs() + Math.min(MISSING_RETRY_MS * 2 ** (n - 1), 60 * 60 * 1000) });
    },

    /** How long until such content deserves its own sync, or 0. Later tries ride along with others. */
    nextRetryIn() {
      const waits = [...this.broken.values()].filter(({ n }) => n <= 5).map(({ until }) => until - nowMs());
      return waits.length ? Math.max(500, Math.min(...waits)) : 0;
    },

    /**
     * The list points at files that are no longer in Drive. This device holds
     * exactly that content, so put them back for the devices that don't. Not
     * too many at once, and only after a second look: an incomplete answer
     * from Google must not make a phone upload its whole library again.
     */
    async heal(key, keys, local) {
      const nameOf = (lkey) => BLOB_PREFIX + local.get(lkey).h;
      const some = keys.slice(0, 200);
      for (let i = 0; i < some.length; i += 40) await Drive.locate(some.slice(i, i + 40).map(nameOf));
      keys = some.filter((lkey) => !Drive.has(nameOf(lkey)));
      if (!keys.length) return;
      this.emit("syncing", `Putting ${keys.length} missing file${keys.length > 1 ? "s" : ""} back in Drive...`);
      const results = await pool(keys, UPLOAD_CONCURRENCY, async (lkey) => {
        const l = local.get(lkey);
        const value = l.k === "ls" ? localStorage.getItem(lkey) : await Local.getIdb(lkey);
        if (value === null || value === undefined) return false;
        const bytes = await serialise(l.k, value);
        const h = await hashBytes(bytes);
        if (h !== l.h) {
          // Same chat, different cloud-sync stamp: publish it as a new version.
          if (state.items[lkey]) Object.assign(state.items[lkey], { sig: null, c: undefined });
          if (l.k !== "ls") Changes.note(lkey);
          this.followUp = true;
          return false;
        }
        await Drive.putOnce(BLOB_PREFIX + h, () => Crypto.seal(key, bytes));
        return true;
      });
      const n = results.filter((r) => r.ok && r.value).length;
      if (n) log.info(`Put ${n} missing file(s) back in Drive.`);
    },

    /* --- snapshots -------------------------------------------------------- */

    /** A snapshot is just the manifest. Content addressing makes it free. */
    async createSnapshot(label) {
      await this.ready();
      const key = await this.ensureKey();
      const manifest = await this.readManifest(key);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const safe = (label || "manual").replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 40) || "manual";
      const name = `${SNAP_PREFIX}${stamp}__${safe}.json`;
      const body = {
        v: 1,
        label: safe,
        created: nowMs(),
        itemCount: Object.keys(manifest.items).length,
        manifest,
      };
      await Drive.put(name, await Crypto.seal(key, enc.encode(JSON.stringify(body))));
      state.lastSnapshot = nowMs();
      saveState();
      return name;
    },

    listSnapshots() {
      const out = [];
      for (const [name, meta] of Drive.index) {
        if (!name.startsWith(SNAP_PREFIX)) continue;
        const m = name.slice(SNAP_PREFIX.length).replace(/\.json$/, "").split("__");
        out.push({ name, stamp: m[0] || "", label: m[1] || "snapshot", size: meta.size });
      }
      return out.sort((a, b) => (a.stamp < b.stamp ? 1 : -1));
    },

    async readSnapshot(key, name) {
      const sealed = await Drive.get(name);
      return JSON.parse(dec.decode(await Crypto.open(key, sealed)));
    },

    /** When was this snapshot taken? From the UTC stamp in its name. */
    snapshotTime(snap) {
      const t = Date.parse(`${snap.stamp.slice(0, 10)}T${snap.stamp.slice(11).replace(/-/g, ":")}Z`);
      return Number.isNaN(t) ? 0 : t;
    },

    /**
     * One daily snapshot for all devices together. Each device used to make
     * its own, so with two devices "the last 7" only reached back 3 days.
     */
    async maybeAutoSnapshot(key, manifest) {
      if (readCfg(K.autoSnapshot, "true") !== "true") return;
      if (nowMs() - (state.lastSnapshot || 0) < AUTO_SNAPSHOT_INTERVAL_MS) return;
      const latest = this.listSnapshots().find((s) => s.label === "daily");
      const taken = latest ? this.snapshotTime(latest) : 0;
      if (taken <= nowMs() && nowMs() - taken < AUTO_SNAPSHOT_INTERVAL_MS) {
        state.lastSnapshot = taken;
        saveState();
        return;
      }
      try {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const name = `${SNAP_PREFIX}${stamp}__daily.json`;
        const body = {
          v: 1,
          label: "daily",
          created: nowMs(),
          itemCount: Object.keys(manifest.items).length,
          manifest,
        };
        await Drive.put(name, await Crypto.seal(key, enc.encode(JSON.stringify(body))));
        state.lastSnapshot = nowMs();

        const dailies = this.listSnapshots().filter((s) => s.label === "daily");
        for (const old of dailies.slice(AUTO_SNAPSHOT_KEEP)) await Drive.remove(old.name);
        saveState();
        log.info("Daily snapshot saved.");
      } catch (e) {
        log.warn("Daily snapshot failed:", e.message);
      }
    },

    /**
     * Restore rolls the *cloud* back to a snapshot, then pulls. Local items
     * that the snapshot doesn't know about are removed so both sides match.
     */
    async restoreSnapshot(name) {
      await this.ready();
      const key = await this.ensureKey();
      const snap = await this.readSnapshot(key, name);
      const target = snap.manifest;
      if (!target || !target.items || !Object.keys(target.items).length) {
        throw new Error("That snapshot is empty; nothing to restore.");
      }

      this.emit("syncing", "Restoring...");
      const current = await this.readManifest(key).catch(() => ({ deleted: {} })); // may be what needs repair
      const dead = mergeTombstones(current.deleted, state.deleted);
      const scan = await scanLocal({ mode: "full" });
      const wantedItems = Object.entries(target.items).filter(([tkey]) => !Exclusions.test(tkey));

      // Remove local items the snapshot doesn't contain.
      let removed = 0;
      for (const [lkey, l] of scan.items) {
        if (target.items[lkey]) continue;
        await removeLocal(lkey, l.k);
        delete state.items[lkey];
        removed++;
      }

      // Pull everything the snapshot points at that we don't already have.
      const wanted = wantedItems.filter(([tkey, t]) => {
        const mine = scan.items.get(tkey);
        return !mine || mine.h !== t.h;
      });

      let restored = 0;
      const results = await pool(wanted, DOWNLOAD_CONCURRENCY, async ([tkey, t]) => {
        const plain = await this.fetchContent(key, t.h);
        const sigs = await materialise(tkey, t.k, plain, t);
        state.items[tkey] = { h: t.h, k: t.k, m: t.m, s: t.s, mime: t.mime, ...sigs };
        return tkey;
      });
      for (const r of results) {
        if (r.ok) restored++;
        else log.warn("Restore item failed:", r.error.message);
      }

      state.deleted = {};
      state.pendingDel = {};
      deferCounts.clear();
      lastRead.clear();
      // A restore is a deliberate reset: mark every entry so other devices
      // accept the older versions instead of treating them as stale copies.
      const restoredItems = {};
      for (const [tkey, t] of wantedItems) {
        restoredItems[tkey] = Object.assign({}, t, { p: RESET_PARENT });
        this.revive(tkey, restoredItems[tkey], dead);
      }
      await this.writeManifest(key, {
        v: 1,
        pv: MANIFEST_PARENTS,
        updated: nowMs(),
        device: state.device,
        items: restoredItems,
        deleted: {},
      });
      saveState();
      const failed = results.filter((r) => !r.ok).length;
      this.emit(failed ? "warn" : "ok", failed
        ? "Restored " + restored + " items, removed " + removed + "; " + failed + " failed. Retry the restore to finish."
        : "Restored " + restored + " items, removed " + removed + ".");
      return { restored, removed };
    },

    /* --- forced directions ------------------------------------------------ */

    /**
     * Bringing back something that was deleted counts as a new edit made now.
     * With its old date, every other device that remembers the deletion would
     * delete it all over again.
     */
    revive(key, entry, dead) {
      if (!dead[key] || (entry.m || 0) > dead[key].t) return;
      entry.m = Math.max(nowMs(), dead[key].t + 1);
      if (state.items[key]) state.items[key].m = entry.m;
    },

    async forcePush() {
      await this.ready();
      const key = await this.ensureKey();
      this.emit("syncing", "Pushing everything...");
      const current = await this.readManifest(key).catch(() => ({ deleted: {} })); // may be what needs repair
      const dead = mergeTombstones(current.deleted, state.deleted);
      const scan = await scanLocal({ mode: "deep" });
      const published = new Map();
      const keys = [...scan.items.keys()];
      const results = await pool(keys, UPLOAD_CONCURRENCY, async (lkey) => {
        const l = scan.items.get(lkey);
        // TypingMind can keep writing while a manual push runs. Address the
        // exact bytes we are sending, rather than using an earlier scan hash.
        const value = l.k === "ls" ? localStorage.getItem(lkey) : await Local.getIdb(lkey);
        if (value === undefined || (l.k === "ls" && value === null)) return null;
        const kind = l.k === "ls" ? "ls" : classify(lkey, value);
        const bytes = await serialise(kind, value);
        const h = await hashBytes(bytes);
        const stable = h === l.h && kind === l.k;
        const name = BLOB_PREFIX + h;
        if (!Drive.has(name)) await Drive.putOnce(name, () => Crypto.seal(key, bytes));
        const entry = {
          h,
          k: kind,
          m: stable ? l.m : modifiedTime(lkey, value, kind) ?? nowMs(),
          s: bytes.length,
          ...signaturesOf(lkey, value, kind),
        };
        if (kind === "blob") entry.mime = value.type || "application/octet-stream";
        this.revive(lkey, entry, dead);
        published.set(lkey, entry);
        return lkey;
      });
      let failed = 0;
      for (const r of results) {
        if (!r.ok) {
          failed++;
          log.warn("Force push item failed:", r.error.message);
        }
      }

      // Only publish what actually reached Drive. Advance common ancestors
      // and clear deletion tracking only after publication succeeds. Every
      // entry is marked as a deliberate reset so other devices accept it.
      await this.writeManifest(key, manifestFromMap(published, {}, RESET_PARENT));
      for (const [lkey, entry] of published) state.items[lkey] = entry;
      state.deleted = {};
      state.pendingDel = {};
      deferCounts.clear();
      lastRead.clear();
      state.lastFull = state.lastDeepScan = nowMs();
      state.sigScheme = SIGNATURE_SCHEME;
      forceDeepOnce = false;
      saveState();
      const pushed = published.size;
      LastRun.write(scan.items.size, pushed);
      this.emit(failed ? "warn" : "ok", failed
        ? "Pushed " + pushed + " items; " + failed + " failed. Retry the push to finish."
        : "Pushed " + pushed + " items. Cloud now matches this browser.");
      return pushed;
    },

    async forcePull() {
      await this.ready();
      const key = await this.ensureKey();
      const remote = await this.readManifest(key);
      if (!Object.keys(remote.items).length) {
        throw new Error("The cloud folder is empty; pull cancelled.");
      }
      this.emit("syncing", "Pulling everything...");
      const scan = await scanLocal({ mode: "full" });

      let removed = 0;
      for (const [lkey, l] of scan.items) {
        if (remote.items[lkey]) continue;
        await removeLocal(lkey, l.k);
        delete state.items[lkey];
        removed++;
      }

      const wanted = Object.entries(remote.items).filter(([rkey, r]) => {
        if (Exclusions.test(rkey)) return false;
        const mine = scan.items.get(rkey);
        if (mine && mine.h === r.h) this.agree(rkey, mine, r);
        return !mine || mine.h !== r.h;
      });
      let pulled = 0;
      const results = await pool(wanted, DOWNLOAD_CONCURRENCY, async ([rkey, r]) => {
        const sigs = await materialise(rkey, r.k, await this.fetchContent(key, r.h), r);
        state.items[rkey] = { h: r.h, k: r.k, m: r.m, s: r.s, mime: r.mime, ...sigs };
        return rkey;
      });
      for (const r of results) {
        if (r.ok) pulled++;
        else log.warn("Force pull item failed:", r.error.message);
      }

      state.deleted = {};
      state.pendingDel = {};
      deferCounts.clear();
      lastRead.clear();
      LastRun.write(scan.items.size - removed + results.filter((r) => r.ok).length, Object.keys(remote.items).length);
      saveState();
      const failed = results.filter((r) => !r.ok).length;
      this.emit(failed ? "warn" : "ok", failed
        ? "Pulled " + pulled + " items, removed " + removed + "; " + failed + " failed. Retry the pull to finish."
        : "Pulled " + pulled + " items, removed " + removed + ".");
      return { pulled, removed };
    },

    /* --- garbage collection ------------------------------------------------ */

    /**
     * Delete content blobs that neither the manifest nor any snapshot points
     * at. Only blobs older than the grace window are eligible, so an upload
     * in flight from another device is never reaped.
     */
    async gc() {
      await this.ready();
      const key = await this.ensureKey();
      return this.collectGarbage(key);
    },

    // Automatic cleanup already holds the cycle lock. Keep the body separate
    // so it does not try to acquire that same lock recursively.
    async collectGarbage(key, budgetMs = Infinity) {
      const started = nowMs();
      const referenced = new Set();
      const manifest = await this.readManifest(key);
      for (const v of Object.values(manifest.items)) referenced.add(BLOB_PREFIX + v.h);

      for (const snap of this.listSnapshots()) {
        try {
          const body = await this.readSnapshot(key, snap.name);
          for (const v of Object.values(body.manifest?.items || {})) {
            referenced.add(BLOB_PREFIX + v.h);
          }
        } catch {
          // An unreadable snapshot must not authorise deleting live data.
          log.warn(`Skipping GC: snapshot "${snap.name}" could not be read.`);
          return 0;
        }
      }

      const cutoff = nowMs() - GC_GRACE_MS;
      const orphans = [];
      for (const [name, meta] of Drive.index) {
        if (!name.startsWith(BLOB_PREFIX)) continue;
        if (referenced.has(name)) continue;
        const created = meta.createdTime ? new Date(meta.createdTime).getTime() : 0;
        if (created && created > cutoff) continue;
        orphans.push(name);
      }

      // A week of chatting leaves hundreds of old versions. Automatic cleanup
      // works through them in short turns, and steps aside when a chat waits.
      const enough = () => budgetMs !== Infinity && (nowMs() - started > budgetMs || !!Scheduler.fastReason);
      let left = 0;
      const results = await pool(orphans, UPLOAD_CONCURRENCY, async (name) => {
        if (enough()) { left++; return false; }
        await Drive.remove(name);
        return true;
      });
      const freed = results.filter((r) => r.ok && r.value).length;
      if (!left) state.lastGc = nowMs(); // otherwise the next full check goes on
      saveState();
      if (freed) log.info(`Cleaned up ${freed} unused files.`);
      return freed;
    },

    async maybeGc(key) {
      if (nowMs() - (state.lastGc || 0) < GC_INTERVAL_MS) return;
      try {
        await this.collectGarbage(key, 15000);
      } catch (e) {
        log.warn("Cleanup skipped:", e.message);
      }
    },
  };

  /* ===================================================================== */
  /* Live TypingMind updates                                                */
  /* ===================================================================== */

  // Compatibility bridge verified against TypingMind's public app source.
  // These are internal hooks, so feature-detect them and retain the existing
  // manual refresh notice if an app version cannot handle a changed record.
  // We read React's current tree to find controllers; never mutate React state.
  const LiveSync = {
    pending: new Map(),
    timer: null,
    flushing: false,
    view: null,
    viewAt: 0,
    idbEvents: {
      TM_useUserPrompts: "update-user-prompts",
      TM_useUserCharacters: "update-user-characters",
      TM_useInstalledPlugins: "update-user-installed-plugins",
      TM_useUserMCPConnections: "update-user-mcp-connections",
    },
    minorKeys: /^(tm-scroll-memory|tm-space-saver:chats$|TM_useDraftContent$|TM_useLastOpenedChatID$|CLIENT_CACHE_)/,

    inspect(fresh = false, maxAge = 200) {
      if (!fresh && this.view && nowMs() - this.viewAt < maxAge) return this.view;
      const view = { compatible: false, controllers: new Map(), visible: new Set() };
      ChatChanges.beginDiscovery();
      try {
        let fiber;
        const seeds = [
          document.querySelector('[data-element-id="workspace-tab-settings"]'),
          document.querySelector('[data-element-id="chat-input-textbox"]'),
          document.querySelector("main"),
        ].filter(Boolean);
        const walker = document.createTreeWalker(document.body, 1);
        for (let i = 0; !fiber && i < 2000; i++) {
          const node = seeds.length ? seeds.shift() : walker.nextNode();
          if (!node) break;
          const key = Object.keys(node).find((k) => k.startsWith("__reactFiber$"));
          if (key) fiber = node[key];
        }
        if (!fiber) { ChatChanges.endDiscovery(); return view; }
        for (let i = 0; fiber.return && i < 200; i++) fiber = fiber.return;
        // A DOM node can still point at the previous alternate after a render.
        fiber = fiber.stateNode?.current || fiber;
        const seen = new Set();
        const stack = [fiber];
        const controller = (value, id, visible = false) => {
          if (!value || typeof id !== "string" || value._chatID !== id ||
              typeof value.reloadMessages !== "function" ||
              typeof value.getIsLoading !== "function" ||
              typeof value.getActiveGenerators !== "function") return;
          view.controllers.set(id, value);
          if (visible) view.visible.add(id);
          view.compatible = true;
        };
        const context = (value) => {
          ChatChanges.observe(value?.userDataStoreRef?.current);
          if (value && typeof value.scheduleSync === "function" &&
              typeof value.syncEventRef?.current?.on === "function") view.compatible = true;
        };
        while (stack.length && seen.size < 30000) {
          const node = stack.pop();
          if (!node || seen.has(node)) continue;
          seen.add(node);
          const props = node.memoizedProps;
          if (props) {
            controller(props.chatController, props.chatID, true);
            context(props.value);
            ChatChanges.observe(props.userDataStoreRef?.current);
          }
          let dependency = node.dependencies?.firstContext;
          for (let i = 0; dependency && i < 100; i++, dependency = dependency.next) {
            context(dependency.memoizedValue);
          }
          // The main app keeps background chat controllers in a useRef map.
          let hook = node.memoizedState;
          for (let i = 0; hook && i < 100; i++, hook = hook.next) {
            const current = hook.memoizedState?.current;
            if (current && typeof current === "object" && !Array.isArray(current)) {
              ChatChanges.observe(current);
              for (const id of Object.keys(current).slice(0, 1000)) controller(current[id], id);
            }
          }
          if (node.sibling) stack.push(node.sibling);
          if (node.child) stack.push(node.child);
        }
      } catch (e) {
        log.info("Live update discovery unavailable:", e.message);
      }
      ChatChanges.endDiscovery();
      this.view = view;
      this.viewAt = nowMs();
      return view;
    },

    isBusy(key) {
      if (!key.startsWith("CHAT_")) return false;
      const view = this.inspect();
      const id = key.slice(5);
      const controller = view.controllers.get(id);
      try {
        if (controller && (controller.getIsLoading() || controller.getActiveGenerators().length)) return true;
        return view.visible.has(id) && !!document.querySelector('[data-element-id="cancel-edit-message-button"]');
      } catch {
        return true; // An uncertain controller must not authorize an overwrite.
      }
    },

    /**
     * Is a reply coming in for this chat on this page? The controllers are
     * live objects, so an older look at the page is fine for finding them.
     */
    isGenerating(key) {
      if (typeof key !== "string" || !key.startsWith("CHAT_")) return false;
      const id = key.slice(5);
      let controller = this.inspect(false, 5000).controllers.get(id);
      if (!controller) controller = this.inspect(false, 1000).controllers.get(id);
      try {
        return !!controller && (controller.getIsLoading() || controller.getActiveGenerators().length > 0);
      } catch {
        return false;
      }
    },

    anyGenerating() {
      for (const id of this.inspect(false, 5000).controllers.keys()) if (this.isGenerating("CHAT_" + id)) return true;
      return false;
    },

    /**
     * Positive confirmation that a chat is finished: this page just saved it,
     * can see the chat's own controller, and it is neither generating nor
     * being edited. Anything else (settings, no live controller, an error) is
     * "unknown", which keeps the normal settle pause.
     */
    isSettled(key) {
      if (typeof key !== "string" || !key.startsWith("CHAT_")) return false;
      // Only a chat this page itself just saved through the native store: its
      // controller is then the writer's own. A chat written by another tab or
      // by native cloud sync keeps the normal pause.
      const savedAt = ChatChanges.saved.get(key);
      if (!savedAt || nowMs() - savedAt > SETTLED_SAVE_WINDOW_MS) return false;
      try {
        if (!this.inspect().controllers.has(key.slice(5))) return false;
        return !this.isBusy(key);
      } catch {
        return false;
      }
    },

    note(key, kind, deleted = false, oldValue = null, broadcast = true) {
      this.pending.set(key, { key, kind, deleted, oldValue, broadcast });
    },

    storageEvent(key, oldValue, newValue) {
      window.dispatchEvent(new StorageEvent("storage", {
        key, oldValue, newValue, storageArea: localStorage, url: location.href,
      }));
    },

    retry() {
      if (this.timer || !this.pending.size) return;
      this.timer = setTimeout(() => {
        this.timer = null;
        if (Engine.running) this.retry();
        else void this.flush();
      }, 2000);
    },

    async flush({ broadcast = true } = {}) {
      if (this.flushing || !this.pending.size) return;
      this.flushing = true;
      let fallback = 0;
      let chatListChanged = false;
      const view = this.inspect(true);
      const applied = [];
      try {
        for (const [key, change] of [...this.pending]) {
          let handled = false;
          try {
            if (key.startsWith("CHAT_") && change.kind === "idb") {
              chatListChanged = true;
              const id = key.slice(5);
              const controller = view.controllers.get(id);
              if (controller && this.isBusy(key)) continue;
              if (controller && !change.deleted) {
                await controller.reloadMessages();
                handled = true;
              } else {
                // The native controller cannot clear a deleted open chat.
                handled = view.compatible && !(change.deleted && view.visible.has(id));
              }
            } else if (change.kind === "ls" && !change.deleted) {
              // The app's persisted-state listener parses null as an actual
              // null value, not the default for a removed key. Deletions need
              // the fallback rather than setting an array/object state to null.
              this.storageEvent(key, change.oldValue, localStorage.getItem(key));
              handled = view.compatible && /^TM_use/.test(key);
            } else if (Object.prototype.hasOwnProperty.call(this.idbEvents, key)) {
              window.dispatchEvent(new Event(this.idbEvents[key]));
              handled = view.compatible;
            } else if (change.kind === "blob") {
              // Attachments are read from IndexedDB by the updated messages.
              handled = view.compatible;
            }
          } catch (e) {
            log.warn(`Could not update the open page for "${key}":`, e.message);
          }
          // Scroll positions and the like: nobody needs a refresh for those.
          if (!handled && !this.minorKeys.test(key)) fallback++;
          if (this.pending.get(key) === change) this.pending.delete(key);
          // Keep the origin with the queued record: a busy receiving tab may
          // retry later, but must never send that same update back to its peers.
          if (change.broadcast) applied.push({ key, kind: change.kind, deleted: change.deleted });
        }
        if (chatListChanged) {
          // The same key/event is used by TypingMind for its cross-tab list refresh.
          try {
            const key = "TM_crossTabLastSynced";
            const oldValue = localStorage.getItem(key);
            const value = String(nowMs());
            localStorage.setItem(key, value);
            this.storageEvent(key, oldValue, value);
          } catch (e) {
            fallback++;
            log.warn("Chat list update failed:", e.message);
          }
        }
        if (broadcast && applied.length) {
          try {
            Scheduler.channel?.postMessage({ type: "applied", id: Scheduler.tabId, changes: applied });
          } catch (e) {
            log.info("Other-tab notification unavailable:", e.message);
          }
        }
        if (fallback) RefreshNotice.request(fallback);
      } catch (e) {
        log.warn("Live page update failed:", e.message);
      } finally {
        this.flushing = false;
        this.retry();
      }
    },
  };


  /* ===================================================================== */
  /* Refresh notice                                                         */
  /* ===================================================================== */

  /** Manual fallback for records the current app cannot update in place. */
  const RefreshNotice = {
    pending: 0,

    enabled() {
      return readCfg(K.refreshNotice, "true") === "true";
    },

    request(count) {
      if (!this.enabled()) return;
      this.pending += count;
      this.show();
    },

    /** Only ever reached from the Refresh button in the pill. */
    refreshNow() {
      saveState();
      log.info("Refreshing at your request.");
      location.reload();
    },

    show() {
      if (!this.pending) return;
      let pill = document.getElementById("tmds-pill");
      if (!pill) {
        UI.injectStyles();
        pill = document.createElement("div");
        pill.id = "tmds-pill";
        pill.innerHTML =
          `<span id="tmds-pill-text"></span>` +
          `<button type="button" id="tmds-pill-go">Refresh</button>` +
          `<button type="button" class="tmds-pill-x" id="tmds-pill-x" aria-label="Dismiss">&times;</button>`;
        document.body.appendChild(pill);
        const goBtn = pill.querySelector("#tmds-pill-go");
        const xBtn = pill.querySelector("#tmds-pill-x");
        if (goBtn) goBtn.onclick = () => this.refreshNow();
        if (xBtn) xBtn.onclick = () => this.dismiss();
      }
      const text = pill.querySelector ? pill.querySelector("#tmds-pill-text") : null;
      if (text) {
        text.textContent =
          this.pending === 1
            ? "1 new item synced"
            : `${this.pending} new items synced`;
      }
    },

    dismiss() {
      this.pending = 0;
      document.getElementById("tmds-pill")?.remove();
    },
  };

  /* ===================================================================== */
  /* Scheduler + leader election                                            */
  /* ===================================================================== */

  // Observe only the verified native local chat store. Its delete method is
  // reached by confirmed UI deletion and configured automatic deletion, while
  // native cloud-sync deletions write to IndexedDB directly. Unknown missing
  // records still use the existing deletion quorum.
  // Native local-store observation is optional. Revalidate identities after
  // app updates; unknown implementations retain the periodic sync fallback.
  const ChatChanges = {
    intents: new Map(),
    saved: new Map(), // CHAT_ key -> when this page's native store last saved it
    observed: new WeakMap(),
    connected: false,
    discovering: false,
    discoveryFound: false,
    intentTtlMs: 5 * 60 * 1000,

    beginDiscovery() {
      this.discovering = true;
      this.discoveryFound = false;
    },

    endDiscovery() {
      if (!this.discovering) return;
      this.connected = this.discoveryFound;
      this.discovering = false;
    },

    canObserve(store) {
      try {
        if (!store || typeof store !== "object") return false;
        const methods = [
          "getAllChatIDs", "getChatData", "getAllChats", "getChatsByIDs",
          "addChats", "bulkUpdateChatFields", "deleteChatsByIDs",
        ];
        const known = this.observed.get(store);
        for (const name of methods) {
          // The verified native store uses own function fields. Do not invoke
          // accessors or infer compatibility from an inherited implementation.
          const descriptor = Object.getOwnPropertyDescriptor(store, name);
          if (!descriptor || typeof descriptor.value !== "function") return false;
          if (["getChatData", "addChats", "bulkUpdateChatFields", "deleteChatsByIDs"].includes(name)) {
            const prior = known?.get(name);
            const original = prior?.wrapped === descriptor.value ? prior.original : descriptor.value;
            if (!Function.prototype.toString.call(original).includes("CHAT_")) return false;
          }
        }
        return true;
      } catch {
        return false;
      }
    },

    clear(key) {
      this.intents.delete(key);
    },

    deletion(key, remote) {
      const intent = this.intents.get(key);
      if (!intent) return null;
      const age = nowMs() - intent.t;
      const knownHash = state.items?.[key]?.h;
      if (age < 0 || age >= this.intentTtlMs || !intent.h || knownHash !== intent.h) {
        this.clear(key);
        return null;
      }
      if (!remote || remote.h !== intent.h) return null;
      return intent;
    },

    capture(method, args) {
      let ids = [];
      try {
        const value = args[0];
        if (method === "bulkUpdateChatFields") {
          if (value && typeof value === "object" && !Array.isArray(value)) ids = Object.keys(value);
        } else if (Array.isArray(value)) {
          for (let i = 0; i < value.length; i++) {
            const item = Object.getOwnPropertyDescriptor(value, String(i))?.value;
            ids.push(method === "addChats" && item && typeof item === "object"
              ? Object.getOwnPropertyDescriptor(item, "id")?.value
              : item);
          }
        }
      } catch {
        return [];
      }
      return [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0))];
    },

    completed(method, ids, deletionHashes) {
      if (!ids.length) return;
      if (method === "deleteChatsByIDs") {
        const t = nowMs();
        for (const id of ids) {
          const key = "CHAT_" + id;
          const h = deletionHashes?.get(key);
          if (typeof h === "string" && h && state.items?.[key]?.h === h) this.intents.set(key, { t, h });
        }
        Scheduler.requestFast("local chat deleted");
      } else {
        const t = nowMs();
        if (this.saved.size > 500) {
          for (const [k, at] of this.saved) if (t - at > SETTLED_SAVE_WINDOW_MS) this.saved.delete(k);
        }
        for (const id of ids) {
          this.clear("CHAT_" + id);
          this.saved.set("CHAT_" + id, t);
        }
        Scheduler.requestFast("saved");
      }
    },

    observe(store) {
      const previous = store && typeof store === "object" ? this.observed.get(store) : undefined;
      const unavailable = () => {
        // Unrelated objects in the React tree cannot disconnect a valid store.
        if (previous && !this.discovering) this.connected = false;
        return false;
      };
      if (!this.canObserve(store)) return unavailable();
      const self = this;
      const names = ["addChats", "bulkUpdateChatFields", "deleteChatsByIDs"];
      const descriptors = new Map();
      const next = new Map(previous);
      const changed = [];
      try {
        for (const name of names) {
          const descriptor = Object.getOwnPropertyDescriptor(store, name);
          if (!descriptor || typeof descriptor.value !== "function") return unavailable();
          // An already installed wrapper need not be writable to keep working.
          if (previous?.get(name)?.wrapped !== descriptor.value && !descriptor.writable) return unavailable();
          descriptors.set(name, descriptor);
        }
        for (const name of names) {
          const descriptor = descriptors.get(name);
          if (previous?.get(name)?.wrapped === descriptor.value) continue;
          const original = descriptor.value;
          const wrapped = function (...args) {
            let ids = [];
            let deletionHashes;
            try {
              ids = self.capture(name, args);
              if (name === "deleteChatsByIDs") {
                adoptSavedState(); // another tab may have synced this chat since
                deletionHashes = new Map(ids.map((id) => ["CHAT_" + id, state.items?.["CHAT_" + id]?.h]));
              }
            } catch { /* Observation is optional. */ }
            const result = Reflect.apply(original, this, args);
            try {
              Promise.resolve(result).then(
                () => { try { self.completed(name, ids, deletionHashes); } catch { /* Keep app writes independent. */ } },
                () => { /* A failed operation is not a deletion signal. */ }
              );
            } catch { /* Preserve unusual native thenables too. */ }
            return result;
          };
          Object.defineProperty(store, name, { ...descriptor, value: wrapped });
          changed.push(name);
          next.set(name, { original, wrapped });
        }
        this.observed.set(store, next);
        this.connected = true;
        if (this.discovering) this.discoveryFound = true;
        return true;
      } catch {
        for (const name of changed.reverse()) {
          try { Object.defineProperty(store, name, descriptors.get(name)); } catch { /* Best effort rollback. */ }
        }
        return unavailable();
      }
    },
  };


  const Scheduler = {
    started: false,
    startedAt: 0,
    timer: null,
    soonTimer: null,
    fastTimer: null,
    fastReason: "",
    followUps: 0, // follow-ups in a row that still left something undone
    lastAuthTry: 0,
    lastOfflineTry: 0,
    channel: null,
    tabId: `t${nowMs().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    isLeader: false,
    peers: new Map(),
    probing: false,
    probeReady: false,
    seenManifest: null,
    probeEpoch: 0,
    nextProbeAt: 0,
    probeFailures: 0,
    retryAt: 0,
    lastDiscovery: 0,
    lastProbe: 0,
    lastTouch: 0, // last sign of a person on this page, or of another device
    lastShout: 0,
    lastSyncEnd: 0, // when this tab's last scheduled sync finished
    lastSyncCost: 0, // how long it ran, in ms
    lastFullEnd: 0, // the same, for syncs that read the whole library
    lastFullCost: 0,

    active() {
      return readCfg(K.enabled, "true") === "true" && Engine.configured();
    },

    /** Milliseconds until the next automatic sync may start (<= 0 means now). */
    gapLeft(mode) {
      const t = nowMs();
      if (this.lastSyncEnd > t) this.lastSyncEnd = this.lastFullEnd = 0; // the clock was set back
      const rest = Math.min(QUICK_SYNC_MAX_GAP_MS, Math.max(QUICK_SYNC_GAP_MS, this.lastSyncCost));
      const left = this.lastSyncEnd + rest - t;
      if (mode === "quick") return left;
      const fullRest = Math.min(
        AUTO_SYNC_MAX_GAP_MS,
        Math.max(AUTO_SYNC_MIN_GAP_MS, this.lastFullCost * AUTO_SYNC_COST_FACTOR)
      );
      return Math.max(left, this.lastFullEnd + fullRest - t);
    },

    /** How much of the library the next automatic sync should read. See scanLocal. */
    pickMode(reason) {
      if (!Changes.watching) return "full"; // nothing tells us what changed
      if (reason) return "quick";
      const t = nowMs();
      if (t - this.startedAt < FULL_SCAN_AFTER_LOAD_MS || LiveSync.anyGenerating()) return "quick";
      if (t - (state.lastDeepScan || 0) > COMPLETE_SCAN_INTERVAL_MS) return "complete";
      // Does something write past the change notes? Then check every minute.
      if (t - (state.lastFull || 0) > (Changes.missed ? 60000 : FULL_SCAN_INTERVAL_MS)) return "full";
      return "quick";
    },

    visible() { return document.visibilityState === "visible"; },

    send(message) {
      try { this.channel?.postMessage({ ...message, id: this.tabId }); }
      catch (e) { log.info("Tab notification unavailable:", e.message); }
    },

    elect() {
      const t = nowMs();
      for (const [id, peer] of this.peers) if (t - peer.at > 7000) this.peers.delete(id);
      const candidates = [{ id: this.tabId, visible: this.visible() },
        ...[...this.peers].map(([id, peer]) => ({ id, visible: peer.visible }))];
      candidates.sort((a, b) => Number(b.visible) - Number(a.visible) || a.id.localeCompare(b.id));
      const wasLeader = this.isLeader;
      this.isLeader = candidates[0].id === this.tabId;
      if (!wasLeader && this.isLeader && this.fastReason) this.armFast();
    },

    start() {
      if (this.started) return;
      this.started = true;
      this.startedAt = this.lastTouch = nowMs();
      try {
        this.channel = new BroadcastChannel("tmds-tabs");
        this.channel.onmessage = (ev) => {
          const m = ev.data;
          if (!m || typeof m.id !== "string" || m.id === this.tabId) return;
          if (m.type === "claim") {
            const isNew = !this.peers.has(m.id);
            this.peers.set(m.id, { visible: !!m.visible, at: nowMs() });
            this.elect();
            if (isNew) this.send({ type: "claim", visible: this.visible() });
          }
          if (m.type === "bye") { this.peers.delete(m.id); this.elect(); }
          if (m.type === "changed") {
            // Same-origin tabs share the native database. Carry the narrowly
            // observed delete proof to whichever tab is elected to upload it.
            let deleted = false;
            adoptSavedState();
            for (const [key, intent] of Array.isArray(m.deletions) ? m.deletions : []) {
              if (typeof key === "string" && key.startsWith("CHAT_") &&
                  intent && typeof intent.h === "string" && Number.isFinite(intent.t) &&
                  Math.abs(nowMs() - intent.t) < 300000 && state.items[key]?.h === intent.h) {
                ChatChanges.intents.set(key, { t: intent.t, h: intent.h });
                deleted = true;
              }
            }
            // A tab still running an older version leaves no change notes.
            if (!m.noted) state.lastFull = 0;
            this.requestFast(deleted || !m.noted ? "changed in another tab" : "saved", false);
          }
          if (m.type === "applied" && Array.isArray(m.changes)) {
            for (const change of m.changes) {
              if (typeof change.key === "string" && !Exclusions.test(change.key)) {
                LiveSync.note(change.key, change.kind, !!change.deleted, null, false);
              }
            }
            void LiveSync.flush();
          }
        };
      } catch { this.channel = null; }
      this.claim();
      this.reschedule(true);
      this.retryAt = nowMs() + FIRST_SYNC_MAX_WAIT_MS; // Preserve TypingMind's initial startup grace.
      // One small metadata request per active device every second. A
      // visible tab wins election over a throttled background tab.
      setInterval(() => { void this.pulse(); }, PROBE_EVERY_MS);
      window.addEventListener("beforeunload", () => this.send({ type: "bye" }));
      const onFront = () => {
        this.claim();
        if (!this.visible()) return;
        this.touch();
        LiveSync.inspect(true);
        this.hurry();
        this.requestFast("page active");
      };
      document.addEventListener("visibilitychange", () => {
        if (this.visible()) onFront();
        else this.leaving();
      });
      window.addEventListener("focus", onFront);
      window.addEventListener("online", onFront);
      for (const type of ["pointerdown", "keydown", "wheel"]) {
        window.addEventListener(type, () => this.touch(), { capture: true, passive: true });
      }
      LiveSync.inspect(true);
      void this.firstSync();
    },

    async firstSync() {
      const t = nowMs();
      do {
        await sleep(500);
      } while (nowMs() - t < FIRST_SYNC_MAX_WAIT_MS &&
        (nowMs() - t < FIRST_SYNC_MIN_WAIT_MS || !LiveSync.inspect(true).compatible));
      this.retryAt = 0;
      if (this.active() && !(await this.tick(true, "start"))) {
        this.retryAt = nowMs() + (Engine.lockBusy ? 1000 : 10000);
        this.requestFast("start", false);
      }
    },

    /** Don't sit out the wait after a failed sync; something changed for the better. */
    hurry() {
      if (nowMs() - this.startedAt < FIRST_SYNC_MAX_WAIT_MS) return; // still starting up
      if (this.fastTimer) clearTimeout(this.fastTimer);
      this.fastTimer = null;
      this.retryAt = 0;
    },

    /** Someone is here: look for changes every second again. */
    touch() {
      const t = nowMs();
      if (t - this.lastTouch > PROBE_IDLE_AFTER_MS && !this.probeFailures) this.nextProbeAt = 0;
      this.lastTouch = t;
    },

    claim() {
      this.elect();
      this.send({ type: "claim", visible: this.visible() });
    },

    intervalMs() {
      const secs = Math.max(MIN_SYNC_INTERVAL_SECONDS, parseInt(readCfg(K.interval, "60"), 10) || 60);
      return secs * 1000;
    },

    reschedule(initial = false) {
      if (this.timer) clearInterval(this.timer);
      if (this.fastTimer) clearTimeout(this.fastTimer);
      if (this.soonTimer) clearTimeout(this.soonTimer);
      this.timer = this.fastTimer = this.soonTimer = null;
      this.fastReason = "";
      this.probeEpoch++;
      this.probeReady = false;
      this.seenManifest = null;
      this.nextProbeAt = this.retryAt = 0;
      if (readCfg(K.enabled, "true") !== "true") {
        Engine.emit("idle", "Auto sync is off.");
        return;
      }
      if (!Engine.configured()) return;
      this.timer = setInterval(() => this.tick(), this.intervalMs());
      // Saving settings should not wait for the next interval.
      if (this.started && !initial) this.requestFast("settings saved");
    },

    /**
     * Ask for a sync soon. "saved" means a record was written: that one waits
     * while the only thing written is a reply still coming in. Any other
     * reason always leads to a sync.
     */
    requestFast(reason, broadcast = true) {
      if (!this.active()) return;
      if (!(reason === "saved" && this.fastReason)) this.fastReason = reason;
      if (broadcast) this.send({ type: "changed", noted: Changes.watching, deletions: [...ChatChanges.intents] });
      if (this.isLeader) this.armFast();
    },

    /** Something on this page was just written to TypingMind's database. */
    localWrite(key) {
      if (!this.active() || LiveSync.isGenerating(key)) return; // pulse() sees the reply end
      const t = nowMs();
      const tell = Math.abs(t - this.lastShout) > 300; // other tabs also find the notes by themselves
      if (tell) this.lastShout = t;
      this.requestFast("saved", tell);
    },

    armFast() {
      if (this.fastTimer || !this.fastReason || !this.active() || !this.isLeader) return;
      // Coalesce bursts without repeatedly postponing the same queued save.
      const delay = Math.max(250, this.gapLeft(this.pickMode(this.fastReason)), this.retryAt - nowMs());
      this.fastTimer = setTimeout(() => {
        this.fastTimer = null;
        void this.runFast();
      }, delay);
    },

    async runFast(now = false) {
      if (!this.active() || !this.isLeader || !this.fastReason) return;
      const reason = this.fastReason;
      // A timer sync may have run while this one waited; re-arm, don't stack.
      if (Engine.running || (!now && this.gapLeft(this.pickMode(reason)) > 0)) { this.armFast(); return; }
      this.fastReason = "";
      if (reason === "saved" && Changes.watching && !Changes.ready()) return;
      let success = false;
      try { success = await this.tick(false, reason); }
      catch (e) { log.warn("Automatic sync will retry:", e); }
      if (!success) {
        this.fastReason = this.fastReason && this.fastReason !== "saved" ? this.fastReason : reason;
        this.retryAt = nowMs() + (Drive.authNeeded ? AUTH_RETRY_MS : Engine.lockBusy ? 1000 : 10000);
      }
      if (this.fastReason) this.armFast();
    },

    /**
     * The app is going to the background, on a phone maybe for good. Send
     * what is waiting now, including settings that were due later.
     */
    leaving() {
      this.claim();
      if (!this.active() || !this.isLeader) return;
      Engine.settingSent.clear();
      if (this.fastTimer) clearTimeout(this.fastTimer);
      this.fastTimer = null;
      this.fastReason = "page hidden";
      void this.runFast(true);
    },

    acknowledge(seen) {
      this.probeReady = true;
      this.seenManifest = seen;
      this.probeFailures = 0;
    },

    async pulse() {
      this.claim();
      if (!this.active()) return;
      // Another tab may have enabled automatic sync through shared settings.
      if (!this.timer) this.timer = setInterval(() => this.tick(), this.intervalMs());
      if (this.visible() && nowMs() - this.lastDiscovery > (ChatChanges.connected ? 30000 : 10000)) {
        this.lastDiscovery = nowMs();
        LiveSync.inspect(true);
      }
      if (this.isLeader && !Engine.running && !this.fastReason) {
        if (Engine.blocked.size && ![...Engine.blocked].some((key) => LiveSync.isBusy(key))) {
          Engine.blocked.clear();
          this.requestFast("chat is free again", false);
        } else if (Changes.ready()) {
          this.requestFast("saved", false);
        }
      }
      if (this.fastReason) this.armFast();
      if (!this.isLeader || !this.visible() || Engine.running || this.probing ||
          !this.probeReady || !Drive.signedIn() || nowMs() < this.nextProbeAt) return;
      const entry = Drive.index.get(MANIFEST);
      if (!entry) {
        this.nextProbeAt = nowMs() + 10000;
        this.requestFast("find remote manifest", false);
        return;
      }
      this.probing = true;
      const epoch = this.probeEpoch;
      try {
        // Short deadline and no retries: the next check is only a second away,
        // and a check that never answers must not stop all later checks.
        const meta = await Drive.fileMeta(entry.id,
          { retryAuth: false, allowAuth: false, attempts: 1, timeoutMs: PROBE_TIMEOUT_MS });
        if (epoch !== this.probeEpoch || !this.active()) return;
        this.lastProbe = nowMs();
        this.probeFailures = 0;
        const idle = nowMs() - this.lastTouch > PROBE_IDLE_AFTER_MS;
        this.nextProbeAt = idle ? nowMs() + PROBE_IDLE_EVERY_MS - PROBE_EVERY_MS / 2 : 0;
        UI.refreshPanel();
        const seen = this.seenManifest;
        const same = !!seen && !!meta && !meta.trashed && meta.version !== undefined && seen.id === meta.id &&
          (seen.version === String(meta.version) || (!!seen.sha && seen.sha === meta.sha256Checksum));
        if (same) {
          seen.version = String(meta.version);
        } else if (!Engine.running) {
          this.lastTouch = nowMs(); // another device is busy; keep a close eye on it
          this.requestFast("Drive changed", false);
        }
      } catch (e) {
        if (epoch !== this.probeEpoch) return;
        this.probeFailures++;
        this.nextProbeAt = nowMs() + Math.min(60000, 2000 * 2 ** Math.min(this.probeFailures, 5));
        if (e.__notFound) this.requestFast("rediscover Drive manifest", false);
        log.info("Fast Drive check delayed:", e.message);
      } finally { this.probing = false; }
    },

    scheduleSoon(ms) {
      if (this.soonTimer) clearTimeout(this.soonTimer);
      this.soonTimer = setTimeout(() => {
        this.soonTimer = null;
        this.requestFast("finish deferred changes", false);
      }, ms);
    },

    /** Come back for what the last sync had to leave, less often the longer it takes. */
    planFollowUp() {
      if (Engine.followUp) {
        this.scheduleSoon(Math.min(FOLLOWUP_MAX_MS, FOLLOWUP_BASE_MS * 2 ** Math.min(this.followUps, 6)));
        this.followUps++;
      } else {
        this.followUps = 0;
        const waits = [Engine.nextRetryIn(), Engine.settingHeld ? SETTING_REPEAT_MS : 0].filter(Boolean);
        if (waits.length) this.scheduleSoon(Math.min(...waits));
      }
    },

    async tick(force = false, reason = "") {
      if ((!this.isLeader && !force) || !this.active() || Engine.running) return false;
      if (navigator.onLine === false) {
        // Browsers can be wrong about this, so still try about once a minute.
        if (!this.lastOfflineTry) this.lastOfflineTry = nowMs();
        if (nowMs() - this.lastOfflineTry < 60000) {
          Engine.emit("idle", "Offline. Changes are saved on this device and sync when you are back online.");
          return false;
        }
        this.lastOfflineTry = nowMs();
      } else {
        this.lastOfflineTry = 0;
      }
      adoptSavedState();
      const mode = this.pickMode(reason);
      if (!force && !reason && this.gapLeft(mode) > 0) return false; // wait for the next tick
      if (Drive.authNeeded) {
        if (nowMs() - this.lastAuthTry < AUTH_RETRY_MS) return false;
        this.lastAuthTry = nowMs();
        try { await Drive.auth({ interactive: false }); }
        catch { return false; }
      }
      const started = nowMs();
      try {
        return await Engine.sync({ mode, reason: reason || "timer" });
      } finally {
        this.lastSyncEnd = nowMs();
        this.lastSyncCost = this.lastSyncEnd - started;
        if (mode !== "quick") {
          this.lastFullEnd = this.lastSyncEnd;
          this.lastFullCost = this.lastSyncCost;
        }
      }
    },

    fastStatus() {
      if (!this.active()) return "Fast chat sync starts when automatic sync is enabled and configured.";
      const saves = Changes.watching ? "Saved chats are picked up right away." : "This browser hides saved chats from the extension, so every sync reads the whole library.";
      const checks = this.visible() ? "Checking Drive for changes every second while you use the page." : "Drive checks resume when this page is visible.";
      return `${saves} ${checks}${this.lastProbe ? " Last check: " + formatWhen(this.lastProbe) + "." : ""}`;
    },
  };


  /* ===================================================================== */
  /* UI                                                                     */
  /* ===================================================================== */

  /* ===================================================================== */
  /* Google storage quota (optional, never blocks a sync or opens sign-in)  */
  /* ===================================================================== */

  const StorageMeter = {
    quota: null,
    checkedAt: 0,
    attemptedAt: 0,
    pending: null,
    revision: 0,
    clientId: readCfg(K.clientId, "").trim(),
    awaitingSignIn: false,
    message: "",
    seenSync: 0,

    reset(awaitingSignIn = false) {
      this.revision++;
      this.quota = null;
      this.checkedAt = 0;
      this.attemptedAt = 0;
      this.pending = null;
      this.clientId = readCfg(K.clientId, "").trim();
      this.awaitingSignIn = awaitingSignIn;
      this.message = awaitingSignIn ? "Sign in to Google to check storage for this connection." : "";
      this.paint();
    },

    parseBytes(value) {
      // An omitted field is unknown, not zero. Google's int64 fields are strings.
      if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return null;
      const n = Number(value);
      return Number.isFinite(n) && n >= 0 ? n : null;
    },

    async refresh(force = false) {
      if (this.clientId !== readCfg(K.clientId, "").trim()) this.reset(true);
      if (this.pending) return this.pending;
      if (navigator.onLine === false) {
        this.message = "Offline. Storage will update when you are connected.";
        this.paint();
        return;
      }
      // Even the legacy 'non-interactive' token flow can open a popup. Only
      // use an existing token here; normal sync retains its original auth flow.
      if (this.awaitingSignIn || !Drive.signedIn()) {
        this.message = "Sign in to Google to check storage.";
        this.paint();
        return;
      }
      if (!force && this.attemptedAt && nowMs() - this.attemptedAt < 5 * 60 * 1000) {
        if (this.message === "Offline. Storage will update when you are connected." ||
            this.message === "Sign in to Google to check storage.") this.message = "";
        this.paint();
        return;
      }
      const revision = this.revision;
      this.attemptedAt = nowMs();
      this.message = "";
      this.pending = (async () => {
        try {
          const about = await Drive.request(
            `${API}/about?fields=storageQuota`, {}, { retryAuth: false, allowAuth: false }
          );
          if (revision !== this.revision) return;
          if (!about?.storageQuota) throw new Error("Google did not return storage details.");
          const q = about.storageQuota;
          this.quota = {
            usage: this.parseBytes(q.usage),
            limit: this.parseBytes(q.limit),
            drive: this.parseBytes(q.usageInDrive),
          };
          this.checkedAt = nowMs();
        } catch (e) {
          if (revision !== this.revision) return;
          this.message = "Storage is temporarily unavailable. Sync can continue normally.";
          log.info("Optional storage check:", e.message);
        } finally {
          if (revision === this.revision) {
            this.pending = null;
            this.paint();
          }
        }
      })();
      this.paint();
      return this.pending;
    },

    afterStatus(status) {
      const at = LastRun.read().at;
      if ((status === "ok" || status === "warn") && at !== this.seenSync) {
        this.seenSync = at;
        // Runs in parallel after success, at most once every five minutes.
        void this.refresh();
      }
    },

    paint() {
      const root = UI.overlay;
      if (!root) return;
      const summary = root.querySelector("#tmds-storage-summary");
      const detail = root.querySelector("#tmds-storage-detail");
      const meter = root.querySelector("#tmds-storage-meter");
      const fill = root.querySelector("#tmds-storage-fill");
      const button = root.querySelector("#tmds-storage-refresh");
      if (!summary || !detail || !meter || !fill) return;
      const q = this.quota;
      meter.hidden = true;
      meter.removeAttribute("aria-valuenow");
      meter.removeAttribute("aria-valuetext");
      if (q && q.usage !== null && q.limit !== null) {
        const free = Math.max(0, q.limit - q.usage);
        const percent = q.limit > 0 ? Math.min(100, (q.usage / q.limit) * 100) : (q.usage > 0 ? 100 : 0);
        summary.textContent = `${formatBytes(q.usage)} of ${formatBytes(q.limit)} used · ${formatBytes(free)} free`;
        meter.hidden = false;
        meter.setAttribute("aria-valuenow", percent.toFixed(1));
        meter.setAttribute("aria-valuetext", summary.textContent);
        fill.style.width = percent + "%";
        fill.style.background = percent >= 95 ? "#f2545b" : percent >= 80 ? "#e8b53a" : "#4c8dff";
      } else if (q && q.usage !== null) {
        summary.textContent = `${formatBytes(q.usage)} used · no storage limit reported`;
      } else if (q && q.limit !== null) {
        summary.textContent = `${formatBytes(q.limit)} total · Google did not report usage`;
      } else {
        summary.textContent = this.pending ? "Checking Google storage..." : "Storage usage is not available yet.";
      }
      const notes = [];
      if (q?.drive !== null && q?.drive !== undefined) notes.push(`${formatBytes(q.drive)} in Google Drive`);
      if (this.checkedAt) notes.push(`Checked ${formatWhen(this.checkedAt)}`);
      if (this.message) notes.push(this.message);
      else if (!this.pending && !q) notes.push("Sign in to Google to check storage.");
      detail.textContent = notes.join(" · ");
      if (button) {
        button.disabled = !!this.pending;
        button.textContent = this.pending ? "Checking..." : "Refresh storage";
      }
    },
  };


  const UI = {
    button: null,
    dot: null,
    overlay: null,
    mirrorObserver: null,

    /* --- sidebar button --------------------------------------------------- */

    templateButton() {
      return (
        document.querySelector('button[data-element-id="workspace-tab-settings"]') ||
        document.querySelector('button[data-element-id="workspace-tab-chat"]')
      );
    },

    injectStyles() {
      if (document.getElementById("tmds-styles")) return;
      if (!document.getElementById("tmds-inter-font")) {
        const font = document.createElement("link");
        font.id = "tmds-inter-font";
        font.rel = "stylesheet";
        font.href = "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap";
        document.head.appendChild(font);
      }
      const s = document.createElement("style");
      s.id = "tmds-styles";
      // Everything here is scoped to our own ids/classes. No global selectors,
      // so other extensions' workspace tabs are left completely alone.
      s.textContent = `
#tmds-overlay,#tmds-overlay *,#tmds-pill,#tmds-pill *{
  font-family:"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif!important}

#tmds-dot{position:absolute;top:-2px;right:-4px;width:7px;height:7px;border-radius:50%;
  background:#71717a;z-index:5;box-shadow:0 0 0 2px rgba(0,0,0,.45);pointer-events:none}
#tmds-dot.tmds-spin{animation:tmds-pulse 1.1s ease-in-out infinite}
@keyframes tmds-pulse{0%,100%{opacity:1}50%{opacity:.25}}
@media (prefers-reduced-motion:reduce){#tmds-dot.tmds-spin{animation:none}}

#tmds-overlay{position:fixed;inset:0;background:rgba(0,0,0,.62);backdrop-filter:blur(3px);
  z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:16px;
  box-sizing:border-box;overflow-y:auto;-webkit-overflow-scrolling:touch}
#tmds-panel{width:100%;max-width:520px;max-height:100%;display:flex;flex-direction:column;
  background:#1c1c20;color:#e8e8ea;border:1px solid #38383e;border-radius:14px;
  box-shadow:0 24px 60px rgba(0,0,0,.6);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
  font-size:14px;line-height:1.45}
#tmds-panel *{box-sizing:border-box}
.tmds-head{padding:16px 18px 12px;border-bottom:1px solid #2e2e34;display:flex;
  align-items:center;justify-content:space-between;gap:12px;flex-shrink:0}
.tmds-head h2{margin:0;font-size:16px;font-weight:600;letter-spacing:-.01em}
.tmds-ver{font-size:11px;color:#71717a}
.tmds-body{padding:14px 18px;overflow-y:auto;flex:1;min-height:0}
.tmds-foot{padding:12px 18px 16px;border-top:1px solid #2e2e34;display:flex;gap:8px;
  justify-content:flex-end;flex-shrink:0;flex-wrap:wrap}

.tmds-card{background:#232329;border:1px solid #34343b;border-radius:10px;padding:13px 14px;margin-bottom:12px}
.tmds-card h3{margin:0 0 10px;font-size:12px;font-weight:600;text-transform:uppercase;
  letter-spacing:.07em;color:#9b9ba3}
.tmds-note{margin:0 0 10px;font-size:12px;color:#8f8f98;line-height:1.5}
.tmds-note b{color:#c9c9d0;font-weight:600}
#tmds-storage-meter{height:9px;overflow:hidden;border-radius:999px;background:#3a3a43;margin:10px 0}
#tmds-storage-fill{height:100%;width:0;background:#4c8dff;border-radius:inherit}
#tmds-storage-summary{font-size:13px;font-weight:500}
#tmds-storage-detail{margin:8px 0;color:#b6b6bd}

.tmds-field{margin-bottom:10px}
.tmds-field:last-child{margin-bottom:0}
.tmds-field label{display:block;margin-bottom:5px;font-size:12px;color:#b6b6bd}
.tmds-field input[type=text],.tmds-field input[type=password],.tmds-field input[type=number],
.tmds-field select{width:100%;padding:8px 10px;border-radius:7px;border:1px solid #45454e;
  background:#2b2b32;color:#f0f0f2;font-size:13px;font-family:inherit}
.tmds-field input:focus,.tmds-field select:focus{outline:2px solid #4c8dff;outline-offset:1px;border-color:#4c8dff}
.tmds-field small{display:block;margin-top:5px;font-size:11px;color:#7d7d86;line-height:1.45}
.tmds-row{display:flex;gap:10px;flex-wrap:wrap}
.tmds-row>*{flex:1 1 140px;min-width:0}

.tmds-toggle{display:flex;align-items:center;gap:10px;margin-bottom:10px}
.tmds-toggle:last-child{margin-bottom:0}
.tmds-toggle input{width:16px;height:16px;accent-color:#4c8dff;flex-shrink:0;cursor:pointer;margin:0}
.tmds-toggle label{font-size:13px;color:#d5d5da;cursor:pointer}

.tmds-btn{padding:8px 14px;border-radius:7px;border:1px solid transparent;font-size:13px;
  font-weight:500;cursor:pointer;font-family:inherit;transition:background .15s ease}
.tmds-btn:disabled{opacity:.45;cursor:not-allowed}
.tmds-btn-primary{background:#3b7dea;color:#fff}
.tmds-btn-primary:hover:not(:disabled){background:#2f6ed6}
.tmds-btn-ghost{background:#33333b;color:#e0e0e5}
.tmds-btn-ghost:hover:not(:disabled){background:#3d3d47}
.tmds-btn-danger{background:#33333b;color:#ff8f8f;border-color:#5a3a3a}
.tmds-btn-danger:hover:not(:disabled){background:#4a2f2f}
.tmds-btn-sm{padding:5px 10px;font-size:12px}
.tmds-btnrow{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}

.tmds-status{display:flex;align-items:center;gap:9px;padding:9px 11px;border-radius:8px;
  background:#2b2b32;font-size:12.5px;margin-bottom:10px;line-height:1.4}
.tmds-led{width:9px;height:9px;border-radius:50%;background:#71717a;flex-shrink:0}
.tmds-led[data-s=ok]{background:#3ecf7a}.tmds-led[data-s=syncing]{background:#4c8dff}
.tmds-led[data-s=error]{background:#f2545b}.tmds-led[data-s=warn]{background:#e8b53a}
.tmds-led[data-s=auth]{background:#e8b53a}

.tmds-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:8px}
.tmds-stat{background:#2b2b32;border-radius:7px;padding:8px 10px}
.tmds-stat b{display:block;font-size:16px;font-weight:600;color:#f2f2f4}
.tmds-stat span{font-size:10.5px;color:#83838c;text-transform:uppercase;letter-spacing:.05em}

.tmds-list{max-height:170px;overflow-y:auto;border:1px solid #34343b;border-radius:8px}
.tmds-item{display:flex;align-items:center;gap:10px;padding:8px 10px;border-bottom:1px solid #2c2c33}
.tmds-item:last-child{border-bottom:none}
.tmds-item div{flex:1;min-width:0}
.tmds-item b{display:block;font-size:12.5px;font-weight:500;color:#e4e4e8;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tmds-item span{font-size:11px;color:#7d7d86}
.tmds-empty{padding:14px;text-align:center;font-size:12px;color:#7d7d86}

.tmds-guide{margin-top:8px;padding:11px 12px;background:#17171b;border:1px solid #313138;
  border-radius:8px;font-size:11.5px;color:#a8a8b0;line-height:1.6}
.tmds-guide ol{margin:0;padding-left:18px}
.tmds-guide li{margin-bottom:5px}
.tmds-guide code{background:#2f2f37;border-radius:4px;padding:1px 5px;font-size:11px;
  word-break:break-all;color:#d4d4da}
.tmds-guide a{color:#6fa8ff}
.tmds-link{background:none;border:none;color:#6fa8ff;font-size:11.5px;cursor:pointer;
  padding:0;font-family:inherit;text-decoration:underline}
.tmds-hidden{display:none!important}

#tmds-pill{position:fixed;left:50%;transform:translateX(-50%);
  bottom:calc(92px + env(safe-area-inset-bottom,0px));z-index:2147482000;
  display:flex;align-items:center;gap:9px;padding:8px 10px 8px 14px;border-radius:999px;
  background:#1c1c20;color:#e8e8ea;border:1px solid #3d3d45;
  box-shadow:0 10px 30px rgba(0,0,0,.45);max-width:calc(100vw - 24px);
  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:13px}
#tmds-pill span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tmds-pill button{border:none;border-radius:999px;font-family:inherit;font-size:12.5px;
  padding:5px 12px;cursor:pointer;background:#3b7dea;color:#fff;flex-shrink:0}
#tmds-pill button:hover{background:#2f6ed6}
#tmds-pill button.tmds-pill-x{background:transparent;color:#9b9ba3;padding:4px 6px;
  font-size:16px;line-height:1}
#tmds-pill button.tmds-pill-x:hover{color:#e8e8ea;background:transparent}

/* Phones: a floating card, like UI Tweaks. When Chrome draws behind the system
   bars, the bottom of the page lies under the navigation buttons. So the card
   keeps its distance: the size Chrome reports plus some air, and never less
   than a fixed gap, because in fullscreen Chrome reports nothing while Android
   can still show the buttons on top. */
@media (max-width:480px){
  #tmds-overlay{
    --tmds-gap-top:max(44px,calc(env(safe-area-inset-top,0px) + 16px));
    --tmds-gap-bottom:max(76px,calc(env(safe-area-inset-bottom,0px) + 24px));
    padding:var(--tmds-gap-top) 12px var(--tmds-gap-bottom)}
  /* While typing, the buttons are behind the keyboard (class set by bar-fix.js). */
  html.tm-bars-keyboard #tmds-overlay{--tmds-gap-bottom:12px}

  #tmds-panel{font-size:15px;line-height:1.5}
  .tmds-head{padding:15px 16px 13px}
  .tmds-head h2{font-size:18.5px}
  .tmds-ver{font-size:12px}
  .tmds-body{padding:14px 12px}
  .tmds-foot{padding:12px;gap:10px}
  .tmds-foot .tmds-btn{flex:1 1 auto;min-height:46px;font-size:15px}
  .tmds-card{padding:14px 13px}
  .tmds-card h3{font-size:12.5px}
  .tmds-status{font-size:14px;padding:11px 12px}
  .tmds-note{font-size:13.5px}
  #tmds-storage-summary{font-size:14.5px}
  #tmds-storage-detail{font-size:13.5px}
  .tmds-field{margin-bottom:14px}
  .tmds-field label{font-size:14px}
  .tmds-field input[type=text],.tmds-field input[type=password],.tmds-field input[type=number],
  .tmds-field select{font-size:15px;padding:10px 11px}
  .tmds-field small{font-size:12.5px;line-height:1.5}
  .tmds-toggle{gap:12px;margin-bottom:14px}
  .tmds-toggle input{width:21px;height:21px}
  .tmds-toggle label{font-size:14.5px}
  .tmds-btn{font-size:14px}
  .tmds-btn-sm{font-size:14px;padding:9px 13px}
  .tmds-link{font-size:13.5px;padding:4px 0}
  .tmds-guide{font-size:13px}
  .tmds-guide code{font-size:12px}
  .tmds-stats{grid-template-columns:1fr 1fr 1.25fr;gap:7px}
  .tmds-stat{padding:9px 9px}
  .tmds-stat b{font-size:17px}
  .tmds-stat span{font-size:11px;letter-spacing:.03em}
  .tmds-list{max-height:230px}
  .tmds-item{flex-wrap:wrap}
  .tmds-item div{flex:1 1 100%}
  .tmds-item b{font-size:14px}
  .tmds-item span,.tmds-empty{font-size:12.5px}
  #tmds-pill{bottom:calc(104px + env(safe-area-inset-bottom,0px));font-size:14px}
  #tmds-pill button{font-size:13.5px;padding:7px 14px}
}
/* Tablets and other large touch screens: same clearance. */
@media (pointer:coarse) and (min-width:481px){
  #tmds-overlay{
    padding-top:max(32px,calc(env(safe-area-inset-top,0px) + 16px));
    padding-bottom:max(64px,calc(env(safe-area-inset-bottom,0px) + 24px))}
}
/* A phone on its side has little height to give away. */
@media (pointer:coarse) and (min-width:481px) and (max-height:500px){
  #tmds-overlay{
    padding:12px max(16px,calc(env(safe-area-inset-right,0px) + 8px))
      max(28px,calc(env(safe-area-inset-bottom,0px) + 12px))
      max(16px,calc(env(safe-area-inset-left,0px) + 8px))}
}`;
      document.head.appendChild(s);
    },

    /**
     * Mirrors whichever native tab we can find, so the button lines up on
     * phone and desktop. Deliberately does NOT copy from other extensions'
     * buttons, and never touches them.
     */
    renderButton() {
      const tpl = this.templateButton();
      if (!tpl || !this.button) return;

      if (tpl.classList.length) {
        const cls = Array.from(tpl.classList)
          .filter((c) => c !== "active" && c !== "selected")
          .join(" ");
        // TypingMind marks the active tab with a Tailwind background utility.
        // Strip it so our tab never renders as though it were selected.
        const inactive = cls
          .replace(/(^|\s)bg-white\/20(?=\s|$)/g, " sm:hover:bg-white/20")
          .replace(/(^|\s)text-white(?=\s|$)/g, " text-white/70");
        if (inactive.trim() && this.button.className !== inactive) {
          this.button.className = inactive.trim();
        }
      }

      const refSvg = tpl.querySelector("svg");
      // The label is the span that holds text; skip the one wrapping the icon.
      const refSpan = Array.from(tpl.querySelectorAll("span")).find(
        (s) => !s.querySelector("svg") && s.textContent && s.textContent.trim()
      );
      // Reuse TypingMind's own icon wrapper classes rather than guessing at
      // them, so the icon sits on the same baseline as every other tab.
      const refWrap =
        refSvg && refSvg.parentElement && refSvg.parentElement !== tpl ? refSvg.parentElement : null;
      const wrapClass = (refWrap?.getAttribute("class") || "relative flex flex-shrink-0").replace(/"/g, "");
      const svgClass = (refSvg?.getAttribute("class") || "w-4 h-4 flex-shrink-0").replace(/"/g, "");
      const spanClass = (refSpan?.getAttribute("class") || "").replace(/"/g, "");

      const html =
        `<span class="${wrapClass}" style="position:relative">` +
        `<svg class="${svgClass}" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">` +
        `<g stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">` +
        `<path d="M10 4.5a5.5 5.5 0 0 1 5.24 3.83"/>` +
        `<path d="M10 15.5a5.5 5.5 0 0 1-5.24-3.83"/>` +
        `<polyline points="12.6,4.2 15.5,4.6 15.1,7.5"/>` +
        `<polyline points="7.4,15.8 4.5,15.4 4.9,12.5"/>` +
        `</g></svg>` +
        `<span id="tmds-dot"></span></span>` +
        (refSpan ? `<span class="${spanClass}">Sync</span>` : "");

      if (this.button.__html !== html) {
        this.button.innerHTML = html;
        this.button.__html = html;
        this.dot = this.button.querySelector("#tmds-dot");
        this.paint(Engine.status, Engine.message);
      }

      if (refSpan) this.button.removeAttribute("data-tooltip-content");
      else this.button.setAttribute("data-tooltip-content", "Sync");

      this.applyTweaksCompat();
    },

    /**
     * Retired compatibility shim for the TypingMind Tweaks extension.
     *
     * Older versions of Tweaks hand-assembled their tab and copied the icon
     * wrapper's classes onto the text label, so this pinned a snapshot of the
     * native label's computed styles onto it. That snapshot never recomputed
     * on rotation or a breakpoint change, and its `overflow-wrap:anywhere`
     * removed the Tweaks tab's min-content floor: on a narrow bar it then
     * shrank past every other tab and collided with Settings.
     *
     * Tweaks now clones TypingMind's own tab markup, so the label already
     * carries the correct classes. Nothing to do but clear the stylesheet an
     * earlier version of this script may have left behind.
     */
    applyTweaksCompat() {
      const stale = document.getElementById("tmds-compat");
      if (stale) stale.remove();
    },

    mount() {
      if (document.querySelector('[data-element-id="workspace-tab-drivesync"]')) return true;
      const chat = document.querySelector('button[data-element-id="workspace-tab-chat"]');
      const settings = document.querySelector('button[data-element-id="workspace-tab-settings"]');
      const anchor = settings || chat;
      if (!anchor?.parentNode) return false;

      this.injectStyles();

      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("data-element-id", "workspace-tab-drivesync");
      btn.setAttribute("data-tooltip-id", "global");
      btn.setAttribute("data-tooltip-place", "right");
      btn.setAttribute("aria-label", "Open Drive Sync");
      btn.style.cursor = "pointer";
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.open();
      });
      this.button = btn;
      this.renderButton();

      // Sit just before Settings when we can, so we join the tab group rather
      // than wedging between Chat and whatever another extension added. When
      // the Tweaks tab is already there, anchor off it instead: both scripts
      // converge on the same order whichever one loads first:
      //   ... | Drive Sync | Tweaks | Settings
      const tweaksTab =
        document.getElementById("workspace-tab-uitweaks") ||
        document.getElementById("workspace-tab-tweaks");
      if (tweaksTab && tweaksTab.parentNode) tweaksTab.parentNode.insertBefore(btn, tweaksTab);
      else if (settings) settings.parentNode.insertBefore(btn, settings);
      else anchor.parentNode.insertBefore(btn, anchor.nextSibling);

      this.watchTemplate();
      this.applyTweaksCompat();
      return true;
    },

    watchTemplate() {
      if (this.mirrorObserver) this.mirrorObserver.disconnect();
      const tpl = this.templateButton();
      if (!tpl) return;
      this.mirrorObserver = new MutationObserver(() => this.renderButton());
      this.mirrorObserver.observe(tpl, {
        attributes: true,
        attributeFilter: ["class"],
        childList: true,
        subtree: true,
      });
    },

    paint(status, message) {
      if (!this.dot) this.dot = document.getElementById("tmds-dot");
      if (this.dot) {
        const colors = {
          ok: "#3ecf7a",
          syncing: "#4c8dff",
          error: "#f2545b",
          warn: "#e8b53a",
          auth: "#e8b53a",
          idle: "#71717a",
        };
        this.dot.style.background = colors[status] || "#71717a";
        this.dot.classList.toggle("tmds-spin", status === "syncing");
      }
      if (this.button) {
        this.button.title = message ? `Sync: ${message}` : "Sync";
      }
      this.refreshPanel();
    },

    /* --- modal ------------------------------------------------------------ */

    open() {
      if (document.getElementById("tmds-overlay")) return;
      this.injectStyles();

      const overlay = document.createElement("div");
      overlay.id = "tmds-overlay";
      overlay.innerHTML = this.panelHtml();
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) this.close();
      });
      document.body.appendChild(overlay);
      this.overlay = overlay;
      this.wire(overlay);
      this.paintAuthMode();
      this.refreshPanel();
      void StorageMeter.refresh();

      this._esc = (e) => {
        if (e.key === "Escape") this.close();
      };
      document.addEventListener("keydown", this._esc);
    },

    close() {
      document.removeEventListener("keydown", this._esc || (() => {}));
      this.overlay?.remove();
      this.overlay = null;
    },

    panelHtml() {
      const clientId = readCfg(K.clientId, "");
      const clientSecret = readCfg(K.clientSecret, "");
      const redirect = Drive.redirectUri();
      const pass = readCfg(K.passphrase, "");
      const interval = readCfg(K.interval, "60");
      const exclusions = readCfg(K.exclusions, "");
      const enabled = readCfg(K.enabled, "true") === "true";
      const autoSnap = readCfg(K.autoSnapshot, "true") === "true";
      const refreshNotice = readCfg(K.refreshNotice, "true") === "true";

      return `
<div id="tmds-panel" role="dialog" aria-modal="true" aria-label="Drive Sync">
  <div class="tmds-head">
    <h2>Drive Sync</h2>
    <span class="tmds-ver">v${VERSION}</span>
  </div>
  <div class="tmds-body">

    <div class="tmds-status">
      <span class="tmds-led" id="tmds-led" data-s="idle"></span>
      <span id="tmds-msg">Loading...</span>
    </div>

    <div class="tmds-card">
      <h3>Activity</h3>
      <div class="tmds-stats">
        <div class="tmds-stat"><b id="tmds-n-local">-</b><span>On device</span></div>
        <div class="tmds-stat"><b id="tmds-n-remote">-</b><span>In Drive</span></div>
        <div class="tmds-stat"><b id="tmds-n-last">-</b><span>Last sync</span></div>
      </div>
      <div class="tmds-btnrow">
        <button class="tmds-btn tmds-btn-primary tmds-btn-sm" id="tmds-now">Sync now</button>
        <button class="tmds-btn tmds-btn-ghost tmds-btn-sm" id="tmds-signin">Sign in to Google</button>
        <button class="tmds-btn tmds-btn-ghost tmds-btn-sm" id="tmds-recheck">Recheck everything</button>
      </div>
      <p class="tmds-note" style="margin:10px 0 0">
        <b>Sync now</b> only looks at what changed since last time, so it is fast.
        <b>Recheck everything</b> re-reads every chat and setting on this device and
        compares it with Drive. It is slow, so use it only when something looks wrong,
        on the device that has the chats you trust.
      </p>
    </div>

    <div class="tmds-card">
      <h3>Google storage</h3>
      <div id="tmds-storage-summary" aria-live="polite">Checking Google storage...</div>
      <div id="tmds-storage-meter" role="meter" aria-label="Google storage used" aria-valuemin="0" aria-valuemax="100" hidden>
        <div id="tmds-storage-fill"></div>
      </div>
      <p class="tmds-note" id="tmds-storage-detail"></p>
      <p class="tmds-note">This is the storage shared across your Google services, including Drive, Gmail and Photos. Workspace accounts may show the organization's pooled storage. Google's figures can take time to update.</p>
      <button class="tmds-btn tmds-btn-ghost tmds-btn-sm" id="tmds-storage-refresh">Refresh storage</button>
    </div>

    <div class="tmds-card">
      <h3>Google account</h3>
      <div class="tmds-field">
        <label for="tmds-clientid">Google Client ID</label>
        <input type="text" id="tmds-clientid" value="${escapeAttr(clientId)}"
               placeholder="000000-abc.apps.googleusercontent.com" autocomplete="off" spellcheck="false">
        <button type="button" class="tmds-link" id="tmds-guide-toggle">How do I get one?</button>
      </div>
      <div class="tmds-field">
        <label for="tmds-secret">Client secret (stops the repeated sign-ins)</label>
        <input type="password" id="tmds-secret" value="${escapeAttr(clientSecret)}"
               placeholder="GOCSPX-..." autocomplete="off" spellcheck="false">
        <small id="tmds-authmode"></small>
      </div>
      <div class="tmds-field">
        <label for="tmds-redirect">Redirect URI</label>
        <input type="text" id="tmds-redirect" value="${escapeAttr(redirect)}"
               autocomplete="off" spellcheck="false">
        <small>This exact text has to appear in <strong>Authorised redirect URIs</strong> on the same
        OAuth client, character for character. A single extra slash is enough to get
        "Error 400: redirect_uri_mismatch". Copy it from here into the Cloud Console, or paste
        what the console already has into here. Leave it as it is if you are unsure.</small>
      </div>
      <div class="tmds-guide tmds-hidden" id="tmds-guide">
        <ol>
          <li>Open the <a href="https://console.cloud.google.com/" target="_blank" rel="noopener">Google Cloud Console</a> and create a project.</li>
          <li>Enable the <strong>Google Drive API</strong> for it.</li>
          <li>Under <strong>OAuth consent screen</strong>, pick External, fill in the app name and your email, then <strong>publish the app</strong>. Leaving it in Testing makes Google expire the permission every 7 days.</li>
          <li>Under <strong>Credentials</strong>, create an <strong>OAuth client ID</strong> of type <strong>Web application</strong>.</li>
          <li>Add this exact address to <strong>Authorized JavaScript origins</strong>: <code>${escapeAttr(location.origin)}</code></li>
          <li>Add this exact address to <strong>Authorized redirect URIs</strong>: <code>${escapeAttr(redirect)}</code>. It must match the Redirect URI box above exactly.</li>
          <li>Copy the client ID and the client secret into the boxes above, save, then sign in once.</li>
        </ol>
      </div>
    </div>

    <div class="tmds-card">
      <h3>Encryption</h3>
      <p class="tmds-note">Everything is encrypted in this browser before it reaches Drive. Use the same passphrase on every device. If you lose it, the data cannot be recovered.</p>
      <div class="tmds-field">
        <label for="tmds-pass">Passphrase</label>
        <input type="password" id="tmds-pass" value="${escapeAttr(pass)}" autocomplete="new-password" spellcheck="false">
      </div>
    </div>

    <div class="tmds-card">
      <h3>Behaviour</h3>
      <div class="tmds-toggle">
        <input type="checkbox" id="tmds-enabled" ${enabled ? "checked" : ""}>
        <label for="tmds-enabled">Sync automatically in the background</label>
      </div>
      <div class="tmds-toggle">
        <input type="checkbox" id="tmds-refreshnotice" ${refreshNotice ? "checked" : ""}>
        <label for="tmds-refreshnotice">Show a refresh reminder if a live update is unavailable</label>
      </div>
      <div class="tmds-toggle">
        <input type="checkbox" id="tmds-autosnap" ${autoSnap ? "checked" : ""}>
        <label for="tmds-autosnap">Keep a daily snapshot (7 most recent)</label>
      </div>
      <div class="tmds-toggle">
        <input type="checkbox" id="tmds-debug" ${log.enabled ? "checked" : ""}>
        <label for="tmds-debug">Write detailed logs to the console</label>
      </div>
      <p class="tmds-note" style="margin:10px 0 0">
        Incoming chats update the chat list and open conversation without reloading on
        compatible TypingMind versions. A chat that is generating a reply or being edited waits
        for a later sync. If a setting or app version cannot update live, the optional reminder
        lets you refresh when ready. Deleting the chat currently on screen may also need a refresh.
        This extension never reloads the page automatically.
      </p>
      <div class="tmds-row" style="margin-top:10px">
        <div class="tmds-field">
          <label for="tmds-interval">Backup check (seconds)</label>
          <input type="number" id="tmds-interval" min="${MIN_SYNC_INTERVAL_SECONDS}" step="10" value="${escapeAttr(interval)}">
          <small id="tmds-interval-status"></small>
          <small>Finished replies sync by themselves within seconds. This check is the backup: it
          looks for anything missed, mostly settings, and is light enough to run often. The
          whole library is read again about every 15 minutes. Data that disappears without
          being deleted in TypingMind waits 90 seconds before it is removed anywhere else.</small>
          <small id="tmds-fast-status"></small>
        </div>
      </div>
      <div class="tmds-field">
        <label for="tmds-exclusions">Never sync these keys</label>
        <input type="text" id="tmds-exclusions" value="${escapeAttr(exclusions)}"
               placeholder="comma,separated,keys" autocomplete="off" spellcheck="false">
        <small>Already built in on every device, no need to type them: theme, extension list, all
        UI Tweaks settings, the Outline button (its place and pin) and TypingMind's own sync
        notes. Only add extra keys here.</small>
      </div>
    </div>

    <div class="tmds-card">
      <h3>Snapshots</h3>
      <p class="tmds-note">A snapshot records the state of your library at a moment in time. They cost almost nothing because unchanged data is stored once.</p>
      <div class="tmds-list" id="tmds-snaps"><div class="tmds-empty">Sign in to load snapshots.</div></div>
      <div class="tmds-btnrow">
        <button class="tmds-btn tmds-btn-ghost tmds-btn-sm" id="tmds-snap-new">Take a snapshot</button>
        <button class="tmds-btn tmds-btn-ghost tmds-btn-sm" id="tmds-snap-refresh">Refresh</button>
      </div>
    </div>

    <div class="tmds-card">
      <h3>Repair</h3>
      <p class="tmds-note">Use these when the two sides have drifted apart. Both overwrite one side completely.</p>
      <div class="tmds-btnrow">
        <button class="tmds-btn tmds-btn-danger tmds-btn-sm" id="tmds-push">Push local over cloud</button>
        <button class="tmds-btn tmds-btn-danger tmds-btn-sm" id="tmds-pull">Pull cloud over local</button>
        <button class="tmds-btn tmds-btn-ghost tmds-btn-sm" id="tmds-gc">Free unused space</button>
      </div>
    </div>

  </div>
  <div class="tmds-foot">
    <button class="tmds-btn tmds-btn-ghost" id="tmds-close">Close</button>
    <button class="tmds-btn tmds-btn-primary" id="tmds-save">Save settings</button>
  </div>
</div>`;
    },

    wire(root) {
      const $ = (id) => root.querySelector("#" + id);
      const busy = async (btn, label, fn) => {
        const original = btn.textContent;
        btn.disabled = true;
        btn.textContent = label;
        try {
          await fn();
        } catch (e) {
          Engine.emit("error", e.message);
          alert(e.message);
        } finally {
          btn.disabled = false;
          btn.textContent = original;
        }
      };

      /**
       * Writes whatever is currently in the form. Returns an error string if
       * something is invalid, otherwise null. Every action button commits the
       * form first: on a phone it is far too easy to type a passphrase, tap
       * "Sync now", and be told nothing is configured.
       */
      // Compare effective sync settings, so action buttons that merely save
      // an unchanged form do not enqueue a second automatic sync.
      const syncSettings = () => JSON.stringify([
        readCfg(K.clientId, "").trim(),
        readCfg(K.clientSecret, "").trim(),
        readCfg(K.redirectUri, "").trim() || Drive.defaultRedirectUri(),
        readCfg(K.passphrase, "").trim(),
        Math.max(MIN_SYNC_INTERVAL_SECONDS, parseInt(readCfg(K.interval, "60"), 10) || 60),
        readCfg(K.enabled, "true") === "true",
        readCfg(K.autoSnapshot, "true") === "true",
        [...new Set(readCfg(K.exclusions, "").split(",").map((key) => key.trim()).filter(Boolean))].sort(),
      ]);
      const commit = () => {
        const previousSyncSettings = syncSettings();
        const clientId = $("tmds-clientid").value.trim();
        const clientSecret = $("tmds-secret").value.trim();
        const redirect = $("tmds-redirect").value.trim();
        const pass = $("tmds-pass").value;
        const interval = Math.max(MIN_SYNC_INTERVAL_SECONDS, parseInt($("tmds-interval").value, 10) || 60);

        if (pass && pass.length < 8) return "Use a passphrase of at least 8 characters.";

        const clientChanged = clientId !== readCfg(K.clientId, "").trim();
        const passChanged = pass !== readCfg(K.passphrase, "");
        const secretChanged = clientSecret !== readCfg(K.clientSecret, "");
        writeCfg(K.clientId, clientId);
        if (clientChanged) {
          StorageMeter.reset(true);
          Drive.forgetIndex();
        }
        writeCfg(K.clientSecret, clientSecret);
        // Only store an override when it differs from what we would build anyway.
        writeCfg(K.redirectUri, redirect === Drive.defaultRedirectUri() ? "" : redirect);
        writeCfg(K.passphrase, pass);
        // A different client means the saved permission belongs to someone else.
        if (secretChanged && !clientSecret) writeCfg(K.refresh, "");
        writeCfg(K.interval, interval);
        const exclusions = $("tmds-exclusions").value.trim();
        if (exclusions !== readCfg(K.exclusions, "")) state.lastFull = 0; // a key may be back in
        writeCfg(K.exclusions, exclusions);
        writeCfg(K.enabled, $("tmds-enabled").checked ? "true" : "false");
        writeCfg(K.autoSnapshot, $("tmds-autosnap").checked ? "true" : "false");
        writeCfg(K.refreshNotice, $("tmds-refreshnotice").checked ? "true" : "false");
        if (!$("tmds-refreshnotice").checked) RefreshNotice.dismiss();
        log.enabled = $("tmds-debug").checked;

        $("tmds-interval").value = interval;
        Exclusions.reload();
        if (passChanged) Crypto.forget();
        this.paintAuthMode();
        if (syncSettings() !== previousSyncSettings) Scheduler.reschedule();
        return null;
      };

      /** Commit the form, then run an action, but only if it can succeed. */
      const act = (btn, label, fn, { needsSetup = true } = {}) =>
        busy(btn, label, async () => {
          const problem = commit();
          if (problem) {
            alert(problem);
            return;
          }
          if (needsSetup && !Engine.configured()) {
            const why = Engine.describeMissing();
            Engine.emit("idle", why);
            alert(why);
            return;
          }
          await fn();
        });

      $("tmds-close").onclick = () => this.close();
      $("tmds-guide-toggle").onclick = () => $("tmds-guide").classList.toggle("tmds-hidden");

      $("tmds-save").onclick = (e) => {
        const wasReady = Engine.configured();
        const problem = commit();
        if (problem) {
          alert(problem);
          return;
        }
        e.target.textContent = "Saved";
        setTimeout(() => (e.target.textContent = "Save settings"), 1400);

        if (!Engine.configured()) {
          Engine.emit("idle", Engine.describeMissing());
        } else if (!wasReady) {
          Engine.emit("idle", "Settings saved. Starting the first sync...");
          Engine.sync({ reason: "first-run", mode: "full", force: true });
        } else {
          Engine.emit("idle", "Settings saved.");
        }
      };

      // Signing in only needs a client ID, so it runs before full setup.
      $("tmds-signin").onclick = (e) =>
        act(
          e.target,
          "Opening Google...",
          async () => {
            if (!readCfg(K.clientId, "").trim()) {
              alert("Add a Google Client ID first.");
              return;
            }
            StorageMeter.reset(true);
            Drive.tokenClient = null;
            Drive.forgetIndex(); // could be a different account
            // A fresh consent is the point of pressing this, so in offline
            // mode go straight for a new long-lived permission rather than
            // reusing whatever is already saved.
            if (Drive.offlineMode()) await Drive.connectOffline();
            else await Drive.auth({ interactive: true });
            StorageMeter.reset();
            void StorageMeter.refresh(true);
            this.paintAuthMode();
            const how = Drive.offlineMode()
              ? "Connected. Google access now renews by itself; you should not be asked again."
              : "Signed in to Google. Without a client secret this lasts about an hour.";
            Engine.emit("ok", Engine.configured() ? how : how + " " + Engine.describeMissing());
            await this.loadSnapshots();
          },
          { needsSetup: false }
        );

      $("tmds-storage-refresh").onclick = (e) =>
        act(e.target, "Checking...", () => StorageMeter.refresh(true), { needsSetup: false });

      $("tmds-now").onclick = (e) =>
        act(e.target, "Syncing...", () => Engine.sync({ reason: "manual", force: true }));

      $("tmds-recheck").onclick = (e) =>
        act(e.target, "Rechecking...", () => Engine.sync({ deep: true, reason: "recheck", force: true }));

      $("tmds-snap-refresh").onclick = (e) =>
        act(e.target, "Loading...", async () => {
          await Drive.buildIndex();
          await this.loadSnapshots();
        });

      $("tmds-snap-new").onclick = (e) =>
        act(e.target, "Saving...", async () => {
          const label = prompt("Name this snapshot:", "before-cleanup");
          if (label === null) return;
          await Engine.createSnapshot(label);
          await this.loadSnapshots();
          Engine.emit("ok", "Snapshot saved.");
        });

      $("tmds-push").onclick = (e) =>
        act(e.target, "Pushing...", async () => {
          if (
            !confirm(
              "This replaces everything in Drive with what is in this browser.\n\n" +
                "Changes made on other devices that have not reached this one will be lost.\n\nContinue?"
            )
          )
            return;
          await Engine.forcePush();
        });

      $("tmds-pull").onclick = (e) =>
        act(e.target, "Pulling...", async () => {
          if (
            !confirm(
              "This replaces everything in this browser with what is in Drive.\n\n" +
                "Local changes that have not reached Drive will be lost.\n\nContinue?"
            )
          )
            return;
          await Engine.forcePull();
          // LiveSync updates supported data; its notice covers any fallback.
        });

      $("tmds-gc").onclick = (e) =>
        act(e.target, "Cleaning...", async () => {
          const freed = await Engine.gc();
          Engine.emit("ok", freed ? `Removed ${freed} unused files.` : "Nothing to clean up.");
        });

      if (Drive.signedIn()) this.loadSnapshots();
    },

    /** One line under the secret box telling you which flow is live. */
    paintAuthMode() {
      const el = this.overlay?.querySelector("#tmds-authmode");
      if (!el) return;
      if (!Drive.offlineMode()) {
        el.textContent =
          "Empty: Google grants one hour at a time and has no way to renew quietly, so it will " +
          "ask you to sign in again from time to time. Paste the client secret from the same " +
          "OAuth client to stop that for good.";
      } else if (Drive.refreshToken()) {
        el.textContent =
          "Connected. Access renews by itself in the background, including after the tab has " +
          "been closed for days.";
      } else {
        el.textContent = "Saved. Press Sign in to Google once to grant the long-lived permission.";
      }
    },

    async loadSnapshots() {
      const box = this.overlay?.querySelector("#tmds-snaps");
      if (!box) return;
      const snaps = Engine.listSnapshots();
      if (!snaps.length) {
        box.innerHTML = `<div class="tmds-empty">No snapshots yet.</div>`;
        return;
      }
      box.innerHTML = "";
      for (const s of snaps.slice(0, 20)) {
        const row = document.createElement("div");
        row.className = "tmds-item";
        const taken = Engine.snapshotTime(s); // the name holds UTC; show local time
        const when = taken
          ? new Date(taken).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
          : s.stamp.replace("T", " ");
        row.innerHTML =
          `<div><b>${escapeHtml(s.label)}</b><span>${escapeHtml(when)} &middot; ${formatBytes(s.size)}</span></div>`;

        const restore = document.createElement("button");
        restore.className = "tmds-btn tmds-btn-ghost tmds-btn-sm";
        restore.textContent = "Restore";
        restore.onclick = async () => {
          if (
            !confirm(
              `Restore "${s.label}"?\n\nBoth this browser and Drive will be rolled back to that point.`
            )
          )
            return;
          restore.disabled = true;
          restore.textContent = "Restoring...";
          try {
            await Engine.restoreSnapshot(s.name);
            // LiveSync updates supported data; its notice covers any fallback.
          } catch (err) {
            alert(err.message);
          } finally {
            restore.disabled = false;
            restore.textContent = "Restore";
          }
        };

        const del = document.createElement("button");
        del.className = "tmds-btn tmds-btn-danger tmds-btn-sm";
        del.textContent = "Delete";
        del.onclick = async () => {
          if (!confirm(`Delete the snapshot "${s.label}"?`)) return;
          await Drive.remove(s.name);
          await this.loadSnapshots();
        };

        row.append(restore, del);
        box.appendChild(row);
      }
    },

    refreshPanel() {
      const root = this.overlay;
      if (!root) return;
      const led = root.querySelector("#tmds-led");
      const msg = root.querySelector("#tmds-msg");
      if (led) led.dataset.s = Engine.status;
      if (msg) {
        if (Engine.status === "auth") {
          msg.textContent = `${Engine.message} Tap "Sign in to Google" below.`;
        } else if (!Engine.configured()) {
          msg.textContent = Engine.describeMissing();
        } else {
          msg.textContent = Engine.message || "Ready.";
        }
      }
      const set = (id, v) => {
        const el = root.querySelector("#" + id);
        if (el) el.textContent = v;
      };
      const last = LastRun.read();
      set("tmds-n-local", Engine.stats.local || last.local || "-");
      set("tmds-n-remote", Engine.stats.remote || last.remote || "-");
      set("tmds-n-last", formatWhen(last.at));
      set("tmds-interval-status", readCfg(K.enabled, "true") === "true"
        ? `Saved interval: ${Scheduler.intervalMs() / 1000} seconds.`
        : "Automatic checks are off.");
      set("tmds-fast-status", Scheduler.fastStatus());
      StorageMeter.paint();
    },
  };

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[c]);
  }
  const escapeAttr = escapeHtml;

  /* ===================================================================== */
  /* Boot                                                                   */
  /* ===================================================================== */

  function waitForSidebar() {
    if (UI.mount()) return;
    const obs = new MutationObserver(() => {
      if (UI.mount()) obs.disconnect();
    });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => obs.disconnect(), 30000);
  }

  // Repairs, manual snapshots and manual cleanup share the sync lock. Their
  // existing confirmations and overwrite behavior remain at the call sites.
  for (const name of ["forcePush", "forcePull", "restoreSnapshot", "createSnapshot", "gc"]) {
    const operation = Engine[name];
    Engine[name] = function (...args) {
      return this.runExclusiveOperation(operation, args);
    };
  }

  Engine.on((status, message) => UI.paint(status, message));
  Engine.on((status) => StorageMeter.afterStatus(status));

  async function boot() {
    console.info(`${TAG} TypingMind Drive Sync ${VERSION} loaded.`);
    waitForSidebar();

    Drive.loadStoredToken();
    // Top the access token up quietly, well before it lapses. Only does
    // anything once a long-lived permission has been saved.
    Drive.keepFresh();
    setInterval(() => Drive.keepFresh(), TOKEN_WATCH_MS);
    Changes.watch();
    // Started unconditionally: reschedule() and tick() are no-ops until
    // there's a client ID and passphrase. Returning early here meant that
    // configuring the extension mid-session never started background sync
    // until the page was reloaded.
    Scheduler.start();

    if (!Engine.configured()) {
      Engine.emit("idle", Engine.describeMissing());
      return;
    }

    if (forceDeepOnce) {
      log.info("Upgraded change detection; the first sync rechecks everything once.");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }

  /* Console helpers, handy when diagnosing. */
  window.tmDriveSync = {
    version: VERSION,
    sync: (opts) => Engine.sync(Object.assign({ reason: "console", force: true }, opts)),
    recheckEverything: () => Engine.sync({ deep: true, reason: "console", force: true }),
    deepVerify: () => Engine.sync({ deep: true, reason: "console", force: true }), // old name, kept
    waiting: () => [...Changes.list().keys()], // records with a change note
    state: () => JSON.parse(JSON.stringify(state)),
    stats: () => Engine.stats,
    lastError: () => Engine.lastError,
    status: () => ({ status: Engine.status, message: Engine.message }),
    snapshots: () => Engine.listSnapshots(),
    auth: () => ({
      mode: Drive.offlineMode() ? "refresh token (renews itself)" : "popup (about an hour)",
      connected: !!Drive.refreshToken(),
      expiresIn: Drive.token ? Math.round((Drive.token.expires_at - Date.now()) / 1000) + "s" : "no token",
    }),
    renew: () => Drive.renewFromRefresh(),
    connect: () => Drive.connectOffline(),
    signOut: () => {
      StorageMeter.reset();
      Drive.token = null;
      localStorage.removeItem(K.token);
      return "Access token cleared. It renews on the next sync.";
    },
    forcePush: () => Engine.forcePush(),
    forcePull: () => Engine.forcePull(),
    resetLocalState: () => {
      localStorage.removeItem(K.state);
      state = freshState();
      forceDeepOnce = false;
      deferCounts.clear();
      lastRead.clear();
      saveState();
      return "Local sync index cleared. The next sync rebuilds it from Drive.";
    },
    open: () => UI.open(),
  };
})();
