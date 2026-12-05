const { contextBridge, ipcRenderer } = require("electron");
const fs = require("fs");
const path = require("path");

const APP_VERSION = (() => {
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

function invokeSafe(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args).catch((err) => {
    console.error(`[Crackpilot Preload] IPC invoke failed (${channel}):`, err);
    throw err;
  });
}

try {
  contextBridge.exposeInMainWorld("crackpilotDesktop", {
    isElectron: true,
    version: APP_VERSION,
    minimizeWindow: () => invokeSafe("crackpilot:minimize"),
    minimizeWindowSync: () => {
      try {
        return Boolean(ipcRenderer.sendSync("crackpilot:minimize-sync"));
      } catch (err) {
        console.error("[Crackpilot Preload] minimizeWindowSync failed:", err);
        return false;
      }
    },
    hideWindow: () => invokeSafe("crackpilot:hide"),
    closeWindow: () => invokeSafe("crackpilot:close"),
    showWindow: () => invokeSafe("crackpilot:show"),
    toggleMaximize: () => invokeSafe("crackpilot:toggle-maximize"),
    setCompact: (compact) => invokeSafe("crackpilot:set-compact", compact),
    setOpacity: (opacity) => invokeSafe("crackpilot:set-opacity", opacity),
    setAlwaysOnTop: (enabled) =>
      invokeSafe("crackpilot:set-always-on-top", enabled),
    setBehindMode: (enabled) =>
      invokeSafe("crackpilot:set-behind-mode", Boolean(enabled)),
    toggleBehindMode: () => invokeSafe("crackpilot:toggle-behind-mode"),
    getBehindMode: () => invokeSafe("crackpilot:get-behind-mode"),
    setBehindHoverInteractive: (hovering) =>
      invokeSafe("crackpilot:set-behind-hover", Boolean(hovering)),
    openExternal: (url) => invokeSafe("crackpilot:open-external", url),
    reloadLiveApp: () => invokeSafe("crackpilot:reload-live"),
    captureScreen: () => invokeSafe("capture-screen"),
    onBehindModeChanged: (callback) => {
      if (typeof callback !== "function") return () => {};
      const handler = (_event, enabled) => callback(Boolean(enabled));
      ipcRenderer.on("behind-mode-changed", handler);
      return () => ipcRenderer.removeListener("behind-mode-changed", handler);
    },
    onWindowMinimized: (callback) => {
      if (typeof callback !== "function") return () => {};
      const handler = () => callback();
      ipcRenderer.on("crackpilot:window-minimized", handler);
      return () => ipcRenderer.removeListener("crackpilot:window-minimized", handler);
    },
    onWindowClosing: (callback) => {
      if (typeof callback !== "function") return () => {};
      const handler = () => callback();
      ipcRenderer.on("crackpilot:window-closing", handler);
      return () => ipcRenderer.removeListener("crackpilot:window-closing", handler);
    },
    onAnswerNow: (callback) => {
      if (typeof callback !== "function") return () => {};
      const handler = () => callback();
      ipcRenderer.on("crackpilot:answer-now", handler);
      return () => ipcRenderer.removeListener("crackpilot:answer-now", handler);
    },
  });
  console.log(`[Crackpilot Preload] window.crackpilotDesktop bridge exposed (v${APP_VERSION}).`);
} catch (err) {
  console.error("[Crackpilot Preload] Failed to expose crackpilotDesktop bridge:", err);
}
