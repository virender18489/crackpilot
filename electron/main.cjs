const {
  app,
  BrowserWindow,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  session,
  shell,
} = require("electron");
const fs = require("fs");
const path = require("path");

const pkgVersion = (() => {
  try {
    const raw = fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8");
    const parsed = JSON.parse(raw);
    return typeof parsed.version === "string" && parsed.version.trim()
      ? parsed.version.trim()
      : "1.0.12";
  } catch {
    return "1.0.12";
  }
})();
const APP_VERSION = app.getVersion() || pkgVersion;
console.log("CrackPilot build 1.0.12 - STT fix");
const PRODUCTION_OVERLAY_URL = "https://crackpilot.vercel.app/?mode=software";
let mainWindow = null;
let isBehindMode = false;

function logInfo(...args) {
  console.log("[Crackpilot Main]", ...args);
}

function logError(...args) {
  console.error("[Crackpilot Main]", ...args);
}

// Ensure clicking the Desktop icon again brings back the hidden Crackpilot window
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  logInfo("Secondary instance detected — forwarding focus to primary instance.");
  app.quit();
} else {
  app.on("second-instance", () => {
    logInfo("second-instance event received — restoring overlay window.");
    showOverlayWindow();
  });
}

function resolveIconPath() {
  const iconPath = path.join(__dirname, "../public/favicon.ico");
  if (!fs.existsSync(iconPath)) {
    logError("Window icon missing at:", iconPath);
  }
  return iconPath;
}

function enforceStealthWindowFlags(win) {
  if (!win || win.isDestroyed()) return;
  try {
    win.setMenuBarVisibility(false);
    win.setSkipTaskbar(true);
    // Keep overlay visible on top in both normal and Behind (click-through) states
    win.setAlwaysOnTop(true, "screen-saver");
    win.setContentProtection(false);
  } catch (err) {
    logError("Failed to apply stealth window flags:", err);
  }
}

function setBehindMode(enabled) {
  isBehindMode = Boolean(enabled);
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.setAlwaysOnTop(true, "screen-saver");
      if (isBehindMode) {
        mainWindow.setIgnoreMouseEvents(true, { forward: true });
        logInfo("Behind Mode ON (Alt+M): clicks and typing pass through to background window.");
      } else {
        mainWindow.setIgnoreMouseEvents(false);
        mainWindow.show();
        mainWindow.focus();
        logInfo("Behind Mode OFF (Alt+M): Crackpilot window interactive and focused.");
      }
      if (!mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send("behind-mode-changed", isBehindMode);
      }
    } catch (err) {
      logError("setBehindMode failed:", err);
    }
  }
  return isBehindMode;
}

function showOverlayWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  try {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    enforceStealthWindowFlags(mainWindow);
    mainWindow.show();
    mainWindow.focus();
    enforceStealthWindowFlags(mainWindow);
    logInfo("Overlay window shown.");
  } catch (err) {
    logError("showOverlayWindow failed:", err);
  }
}

function hideOverlayWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  try {
    if (!mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send("crackpilot:window-minimized");
    }
    mainWindow.setSkipTaskbar(true);
    mainWindow.hide();
    logInfo("Overlay window hidden (timer paused).");
    return true;
  } catch (err) {
    logError("hideOverlayWindow failed:", err);
    return false;
  }
}

function createWindow() {
  const preloadPath = path.join(__dirname, "preload.cjs");
  if (!fs.existsSync(preloadPath)) {
    logError("CRITICAL: preload script not found at:", preloadPath);
  } else {
    logInfo(`Creating BrowserWindow v${APP_VERSION} with preload:`, preloadPath);
  }

  const win = new BrowserWindow({
    width: 1080,
    height: 780,
    minWidth: 500,
    minHeight: 420,
    title: "Crackpilot",
    icon: resolveIconPath(),
    show: false, // Keep hidden until ready-to-show so Windows 11 never flashes a taskbar icon
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    minimizable: true,
    maximizable: true,
    closable: true,
    hasShadow: false,
    webPreferences: {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  mainWindow = win;
  enforceStealthWindowFlags(win);

  let didShow = false;
  const revealWindow = (sourceLabel) => {
    if (didShow || win.isDestroyed()) return;
    didShow = true;
    enforceStealthWindowFlags(win);
    win.show();
    win.focus();
    enforceStealthWindowFlags(win);
    logInfo(`Window shown via ${sourceLabel} (skipTaskbar=true).`);
  };

  win.once("ready-to-show", () => {
    revealWindow("ready-to-show");
  });

  // Safety guarantee: never stay invisible if transparent DWM delays ready-to-show
  setTimeout(() => {
    revealWindow("startup-timer");
  }, 2000);

  // Windows 11 DWM can re-add a taskbar entry on show/focus/maximize/unmaximize — re-enforce skipTaskbar
  for (const evt of ["show", "focus", "restore", "maximize", "unmaximize"]) {
    win.on(evt, () => {
      if (!win.isDestroyed()) {
        win.setSkipTaskbar(true);
        win.setContentProtection(false);
        // TESTING MODE: Uncomment below when re-enabling stealth protection
        // if (evt === "show" || evt === "restore") {
        //   win.setAlwaysOnTop(true, "screen-saver");
        // }
      }
    });
  }

  // Intercept OS-level minimize (e.g. Win+D) so skipTaskbar:true never leaves a bottom-left stub and timer pauses immediately
  win.on("minimize", (event) => {
    event.preventDefault();
    logInfo("OS minimize intercepted — pausing timer and hiding overlay cleanly.");
    hideOverlayWindow();
  });

  win.on("close", () => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send("crackpilot:window-closing");
    }
  });

  win.webContents.on("preload-error", (_event, preloadFile, error) => {
    logError("CRITICAL preload-error in", preloadFile, error);
  });

  // Always load the live hosted Vercel URL (never stale local file:// dist/index.html)
  // so every Vercel deployment appears immediately inside the desktop app without rebuilding .exe.
  const configuredUrl = (
    process.env.CRACKPILOT_APP_URL || PRODUCTION_OVERLAY_URL
  ).trim();
  const targetUrl = configuredUrl.includes("mode=software")
    ? configuredUrl
    : configuredUrl.includes("?")
      ? `${configuredUrl}&mode=software`
      : `${configuredUrl}?mode=software`;

  let retryCount = 0;
  let mountCheckTimer = null;

  const showOfflineRecovery = (reason) => {
    if (win.isDestroyed()) return;
    const safeReason = String(reason || "Unable to reach live Crackpilot server.")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
    const safeUrl = targetUrl
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
    const recoveryHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Crackpilot Recovery</title></head><body style="margin:0;height:100vh;width:100vw;display:flex;align-items:center;justify-content:center;background:#050709;color:#f1f5f9;font-family:system-ui,-apple-system,sans-serif;"><div style="max-width:420px;width:90%;background:#0d1424;border:1px solid rgba(100,116,139,0.4);border-radius:12px;padding:24px;box-sizing:border-box;"><div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;"><span style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:6px;background:#c6f527;color:#050709;font-weight:800;font-size:13px;">C</span><strong style="font-size:15px;">Crackpilot v${APP_VERSION}</strong></div><p style="margin:0 0 10px;font-size:13px;color:#cbd5e1;">Could not render the live overlay from Vercel.</p><p style="margin:0 0 16px;font-size:11px;font-family:monospace;color:#fda4af;background:rgba(244,63,94,0.12);border:1px solid rgba(244,63,94,0.35);border-radius:8px;padding:8px 10px;word-break:break-word;">${safeReason}</p><button onclick="window.crackpilotDesktop && window.crackpilotDesktop.reloadLiveApp ? window.crackpilotDesktop.reloadLiveApp() : (window.location.href='${safeUrl}')" style="width:100%;padding:10px 14px;border:none;border-radius:8px;background:#c6f527;color:#050709;font-size:13px;font-weight:700;cursor:pointer;">Retry Live Connection</button></div></body></html>`;
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(recoveryHtml)}`);
  };

  const loadLiveVercelUrl = async () => {
    if (win.isDestroyed()) return;
    if (mountCheckTimer) {
      clearTimeout(mountCheckTimer);
      mountCheckTimer = null;
    }
    try {
      await session.defaultSession.clearCache();
      await session.defaultSession.clearStorageData({
        storages: ["cachestorage", "serviceworkers"],
      });
    } catch (cacheErr) {
      logError("clearCache warning:", cacheErr);
    }
    if (win.isDestroyed()) return;
    logInfo("Loading live hosted Vercel overlay:", targetUrl);
    try {
      await win.loadURL(targetUrl, {
        extraHeaders:
          "Pragma: no-cache\r\nCache-Control: no-cache, no-store, must-revalidate\r\n",
      });
    } catch (err) {
      const errMsg = err?.message || String(err);
      logError("loadURL failed:", errMsg);
      if (retryCount < 2 && !win.isDestroyed()) {
        retryCount += 1;
        setTimeout(() => {
          void loadLiveVercelUrl();
        }, 1500);
      } else {
        showOfflineRecovery(errMsg);
      }
    }
  };

  win.webContents.on("console-message", (_event, level, message, line, sourceId) => {
    if (level >= 2) {
      logError(`Renderer console(${level}): ${message} (${sourceId}:${line})`);
    }
  });

  win.webContents.on("did-finish-load", () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    const currentUrl = win.webContents.getURL() || "";
    if (!/^https?:\/\//i.test(currentUrl)) return;

    if (mountCheckTimer) clearTimeout(mountCheckTimer);
    mountCheckTimer = setTimeout(async () => {
      if (win.isDestroyed() || win.webContents.isDestroyed()) return;
      try {
        const status = await win.webContents.executeJavaScript(
          `(() => {
            const root = document.getElementById("root");
            const shell = document.getElementById("cp-boot-shell");
            return {
              mounted: Boolean(window.__CRACKPILOT_MOUNTED__),
              hasRoot: Boolean(root),
              childCount: root ? root.childElementCount : 0,
              onlyBootShell: Boolean(shell && root && root.childElementCount === 1 && root.firstElementChild === shell)
            };
          })()`
        );
        if (status && (status.mounted || (status.childCount > 0 && !status.onlyBootShell))) {
          return;
        }
        logError("Watchdog detected empty/unmounted #root:", status);
        if (retryCount < 2) {
          retryCount += 1;
          void loadLiveVercelUrl();
        } else {
          showOfflineRecovery("App bundle did not mount into #root. Check internet/Vercel deployment.");
        }
      } catch (checkErr) {
        logError("Mount watchdog check failed:", checkErr);
      }
    }, 4000);
  });

  win.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      // Ignore benign aborted navigations (-3)
      if (errorCode === -3) return;
      logError(
        `did-fail-load (${errorCode}): ${errorDescription} | URL: ${validatedURL}`
      );
      if (isMainFrame && !win.isDestroyed()) {
        if (retryCount < 2) {
          retryCount += 1;
          setTimeout(() => {
            void loadLiveVercelUrl();
          }, 1500);
        } else {
          showOfflineRecovery(`${errorDescription} (${errorCode})`);
        }
      }
    }
  );

  win.webContents.on("render-process-gone", (_event, details) => {
    logError("Renderer process gone:", details);
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, navUrl) => {
    if (
      typeof navUrl === "string" &&
      !navUrl.startsWith("data:") &&
      !/^https:\/\/crackpilot\.vercel\.app(\/|$)/i.test(navUrl) &&
      !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(navUrl)
    ) {
      logError("Blocked navigation to untrusted URL:", navUrl);
      event.preventDefault();
    }
  });

  void loadLiveVercelUrl();

  // Enforce fresh authentication gate on every .exe launch (never auto-login from saved storage)
  win.webContents.on("dom-ready", () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents
      .executeJavaScript(
        `try {
          ["crackpilot_token_v1","crackpilot_session_token","crackpilot_auth_token","crackpilot_active_session"].forEach(function(k){
            try { localStorage.removeItem(k); } catch(e) {}
            try { sessionStorage.removeItem(k); } catch(e) {}
          });
        } catch(e) {}`
      )
      .catch(() => {});
  });

  win.on("closed", () => {
    logInfo("Main window closed.");
    mainWindow = null;
  });
}

function registerIpcHandlers() {
  // With skipTaskbar: true + frameless transparent window on Windows 11,
  // hide() cleanly minimizes/hides the window immediately without leaving a taskbar icon.
  ipcMain.handle("crackpilot:minimize", () => {
    logInfo("IPC crackpilot:minimize invoked.");
    const hidden = hideOverlayWindow();
    return { ok: hidden, hidden };
  });

  ipcMain.on("crackpilot:minimize-sync", (event) => {
    logInfo("IPC crackpilot:minimize-sync invoked.");
    const hidden = hideOverlayWindow();
    event.returnValue = hidden;
  });

  ipcMain.handle("crackpilot:hide", () => {
    logInfo("IPC crackpilot:hide invoked.");
    const hidden = hideOverlayWindow();
    return { ok: hidden, hidden };
  });

  ipcMain.handle("crackpilot:close", () => {
    logInfo("IPC crackpilot:close invoked — closing window after session disconnect.");
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }
    return { ok: true };
  });

  ipcMain.handle("crackpilot:show", () => {
    logInfo("IPC crackpilot:show invoked.");
    showOverlayWindow();
    return { ok: true };
  });

  ipcMain.handle("crackpilot:toggle-maximize", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    try {
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
        mainWindow.setSkipTaskbar(true);
        logInfo("IPC crackpilot:toggle-maximize -> unmaximized.");
        return false;
      }
      mainWindow.maximize();
      mainWindow.setSkipTaskbar(true);
      logInfo("IPC crackpilot:toggle-maximize -> maximized.");
      return true;
    } catch (err) {
      logError("toggle-maximize failed:", err);
      return false;
    }
  });

  ipcMain.handle("crackpilot:set-compact", (_ev, compact) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      const [currentWidth] = mainWindow.getSize();
      if (compact) {
        mainWindow.setSize(Math.max(currentWidth, 560), 480, true);
      } else {
        mainWindow.setSize(Math.max(currentWidth, 1080), 780, true);
      }
    } catch (err) {
      logError("set-compact failed:", err);
    }
  });

  ipcMain.handle("crackpilot:set-opacity", (_ev, opacity) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      const clamped = Math.max(0.35, Math.min(1, Number(opacity) || 1));
      mainWindow.setOpacity(clamped);
    } catch (err) {
      logError("set-opacity failed:", err);
    }
  });

  ipcMain.handle("crackpilot:set-always-on-top", (_ev, enabled) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      mainWindow.setAlwaysOnTop(Boolean(enabled), "screen-saver");
    } catch (err) {
      logError("set-always-on-top failed:", err);
    }
  });

  ipcMain.handle("crackpilot:set-behind-mode", (_ev, enabled) => {
    return setBehindMode(Boolean(enabled));
  });

  ipcMain.handle("crackpilot:toggle-behind-mode", () => {
    return setBehindMode(!isBehindMode);
  });

  ipcMain.handle("crackpilot:get-behind-mode", () => {
    return isBehindMode;
  });

  // Smart hover detection on the Behind / Write button:
  // Temporarily allow mouse clicks ONLY while hovering directly over the Behind button so user can click to turn it OFF
  ipcMain.handle("crackpilot:set-behind-hover", (_ev, hovering) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    try {
      if (isBehindMode) {
        if (hovering) {
          mainWindow.setIgnoreMouseEvents(false);
        } else {
          mainWindow.setIgnoreMouseEvents(true, { forward: true });
        }
      } else {
        mainWindow.setIgnoreMouseEvents(false);
      }
      return true;
    } catch (err) {
      logError("set-behind-hover failed:", err);
      return false;
    }
  });

  ipcMain.handle("crackpilot:open-external", (_ev, url) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      return shell.openExternal(url);
    }
    logError("Blocked invalid external URL:", url);
  });

  // Reliable background Screen Capture (Alt+S):
  // Briefly hides overlay via opacity 0 for ~120ms so Notepad / VS Code / Browser behind CrackPilot is captured cleanly.
  ipcMain.handle("capture-screen", async () => {
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    let prevOpacity = 1;
    let hidOverlay = false;

    try {
      if (win) {
        try {
          prevOpacity = typeof win.getOpacity === "function" ? win.getOpacity() : 1;
          win.setOpacity(0);
          hidOverlay = true;
          // Wait ~120ms so OS compositor repaints the background window cleanly
          await new Promise((resolve) => setTimeout(resolve, 120));
        } catch (opErr) {
          logError("capture-screen setOpacity(0) warning:", opErr);
        }
      }

      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1280, height: 720 },
      });

      const primaryScreen =
        sources.find((s) => s.id.startsWith("screen:")) || sources[0];

      if (!primaryScreen || !primaryScreen.thumbnail || primaryScreen.thumbnail.isEmpty()) {
        return {
          ok: false,
          error: "Screen capture returned an empty frame. Check OS screen capture permissions.",
        };
      }

      let jpegBuffer = primaryScreen.thumbnail.toJPEG(75);
      // Guarantee lightweight payload under 250KB for sub-second Vision upload
      if (jpegBuffer.length > 250 * 1024) {
        jpegBuffer = primaryScreen.thumbnail.toJPEG(60);
      }
      if (jpegBuffer.length > 250 * 1024) {
        const resized = primaryScreen.thumbnail.resize({ width: 1024 });
        jpegBuffer = resized.toJPEG(60);
      }

      const base64 = jpegBuffer.toString("base64");
      if (!base64 || base64.length < 64) {
        return {
          ok: false,
          error: "Captured JPEG frame was empty.",
        };
      }

      logInfo(
        `IPC capture-screen succeeded (${Math.round(jpegBuffer.length / 1024)}KB JPEG).`
      );
      return {
        ok: true,
        base64,
        mimeType: "image/jpeg",
        dataUrl: `data:image/jpeg;base64,${base64}`,
        byteLength: jpegBuffer.length,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logError("IPC capture-screen failed:", message);
      return {
        ok: false,
        error: `Screen capture failed: ${message}`,
      };
    } finally {
      if (hidOverlay && win && !win.isDestroyed()) {
        try {
          win.setOpacity(prevOpacity > 0.05 ? prevOpacity : 1);
        } catch (restoreErr) {
          logError("capture-screen restore opacity warning:", restoreErr);
        }
      }
    }
  });

  ipcMain.handle("crackpilot:reload-live", async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    try {
      await session.defaultSession.clearCache().catch(() => {});
      await session.defaultSession
        .clearStorageData({ storages: ["cachestorage", "serviceworkers"] })
        .catch(() => {});
      const configuredUrl = (
        process.env.CRACKPILOT_APP_URL || PRODUCTION_OVERLAY_URL
      ).trim();
      const targetUrl = configuredUrl.includes("mode=software")
        ? configuredUrl
        : configuredUrl.includes("?")
          ? `${configuredUrl}&mode=software`
          : `${configuredUrl}?mode=software`;
      logInfo("IPC crackpilot:reload-live -> reloading fresh Vercel overlay:", targetUrl);
      await mainWindow.loadURL(targetUrl, {
        extraHeaders:
          "pragma: no-cache\nCache-Control: no-cache, no-store, must-revalidate\n",
      });
      return { ok: true };
    } catch (err) {
      logError("reload-live failed, reloading current contents:", err);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.reloadIgnoringCache();
      }
      return { ok: false };
    }
  });
}

app.whenReady().then(async () => {
  logInfo(`Electron app ready (v${APP_VERSION}, platform=${process.platform}).`);
  try {
    await session.defaultSession.clearCache();
    await session.defaultSession.clearStorageData({
      storages: ["cachestorage", "serviceworkers"],
    });
    logInfo("Session cache cleared on launch.");
  } catch (cacheErr) {
    logError("Launch clearCache warning:", cacheErr);
  }

  const allowedPermissions = new Set([
    "media",
    "microphone",
    "camera",
    "display-capture",
    "audioCapture",
    "speaker-selection",
    "mediaKeySystem",
    "clipboard-read",
    "clipboard-sanitized-write",
  ]);

  const isTrustedAppOrigin = (rawUrl) => {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === "file:") return true;
      if (
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
        (parsed.protocol === "http:" || parsed.protocol === "https:")
      ) {
        return true;
      }
      if (parsed.origin === "https://crackpilot.vercel.app") return true;
      const configured = (process.env.CRACKPILOT_APP_URL || "").trim();
      if (configured) {
        try {
          if (parsed.origin === new URL(configured).origin) return true;
        } catch {
          // Ignore invalid env URL
        }
      }
      return false;
    } catch {
      return false;
    }
  };

  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ["https://crackpilot.vercel.app/*", "http://localhost:*/*", "http://127.0.0.1:*/*"] },
    (details, callback) => {
      const headers = {
        ...details.requestHeaders,
        "X-Crackpilot-Version": APP_VERSION,
      };
      callback({ requestHeaders: headers });
    }
  );

  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback) => {
      const originUrl = webContents?.getURL?.() || "";
      const granted = allowedPermissions.has(permission) && isTrustedAppOrigin(originUrl);
      if (granted) {
        logInfo("Auto-approved permission request:", permission);
      } else {
        logError("Blocked untrusted permission request:", permission, originUrl);
      }
      callback(granted);
    }
  );

  if (typeof session.defaultSession.setPermissionCheckHandler === "function") {
    session.defaultSession.setPermissionCheckHandler(
      (_webContents, permission, requestingOrigin) => {
        return allowedPermissions.has(permission) && isTrustedAppOrigin(requestingOrigin || "https://crackpilot.vercel.app");
      }
    );
  }

  if (typeof session.defaultSession.setDisplayMediaRequestHandler === "function") {
    session.defaultSession.setDisplayMediaRequestHandler(
      async (_request, callback) => {
        try {
          const sources = await desktopCapturer.getSources({
            types: ["screen", "window"],
          });
          const primaryScreen =
            sources.find((s) => s.id.startsWith("screen:")) || sources[0];
          if (primaryScreen) {
            logInfo(
              "Auto-granted display media with system audio loopback:",
              primaryScreen.name || primaryScreen.id
            );
            callback({ video: primaryScreen, audio: "loopback" });
            return;
          }
        } catch (err) {
          logError("desktopCapturer.getSources failed:", err);
        }
        callback({});
      },
      { useSystemPicker: false }
    );
  }

  registerIpcHandlers();
  createWindow();

  // Global Alt+M shortcut to toggle Behind (click-through) mode even when focus is on a background app
  const registeredBehind = globalShortcut.register("Alt+M", () => {
    setBehindMode(!isBehindMode);
  });
  if (!registeredBehind) {
    logError("Could not register global shortcut Alt+M (may be in use by another app).");
  } else {
    logInfo("Registered global shortcut Alt+M for Behind (click-through) mode.");
  }

  // Global Alt+A shortcut to immediately flush buffered live transcript ("Answer Now")
  // without waiting for Deepgram UtteranceEnd (does not conflict with Alt+S screen capture).
  const registeredAnswerNow = globalShortcut.register("Alt+A", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("crackpilot:answer-now");
    }
  });
  if (!registeredAnswerNow) {
    logError("Could not register global shortcut Alt+A (may be in use by another app).");
  } else {
    logInfo("Registered global shortcut Alt+A for instant Answer Now flush.");
  }

  // === TEMPORARILY COMMENTED OUT: Alt+H global shortcut (uncomment when requested) ===
  // const registered = globalShortcut.register("Alt+H", () => {
  //   if (!mainWindow || mainWindow.isDestroyed()) {
  //     createWindow();
  //     return;
  //   }
  //   if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
  //     hideOverlayWindow();
  //   } else {
  //     showOverlayWindow();
  //   }
  // });
  // if (!registered) {
  //   logError("Could not register global shortcut Alt+H (may be in use by another app).");
  // }
  // ===================================================================================

  app.on("activate", () => {
    showOverlayWindow();
  });
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
