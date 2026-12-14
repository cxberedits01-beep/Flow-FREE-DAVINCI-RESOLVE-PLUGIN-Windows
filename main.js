"use strict";
const { app, BrowserWindow, ipcMain, clipboard, screen } = require("electron");
const path = require("path");
const fs = require("fs");
const { Worker } = require("./engine/worker");

const VERSION = require("./package.json").version;
const PLUGIN_ID = "com.flow.resolve";
const SCOPES = ["auto", "playhead", "all"];
const dataDir = path.join(app.getPath("appData"), "Flow");
const logFile = path.join(dataDir, "flow.log");
const presetsFile = path.join(dataDir, "presets.json");
const settingsFile = path.join(dataDir, "settings.json");

// ---------- kleine Helfer: Log + JSON-Dateien ----------
function log(level, msg) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 200000) {
      fs.writeFileSync(logFile, fs.readFileSync(logFile, "utf8").slice(-100000));
    }
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${level} ${msg}\n`);
  } catch (_) { /* Logging must never interfere */ }
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return fallback; }
}
function writeJson(file, data) {
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// ---------- Einstellungen und eigene Presets (liegen ausserhalb des Plugin-Ordners) ----------
const isNum = (n) => typeof n === "number" && Number.isFinite(n);
function settings() {
  const s = readJson(settingsFile, {});
  const b = s.bounds;
  return {
    scope: SCOPES.includes(s.scope) ? s.scope : "auto",
    pinned: s.pinned !== false,
    bounds: b && [b.x, b.y, b.width, b.height].every(isNum) ? b : null,
  };
}
function saveSettings(patch) { const s = { ...settings(), ...patch }; writeJson(settingsFile, s); return s; }

function validCurve(p) {
  return Array.isArray(p) && p.length === 4 && p.every(isNum)
    && p[0] >= 0 && p[0] <= 1 && p[2] >= 0 && p[2] <= 1
    && p[1] >= -3 && p[1] <= 4 && p[3] >= -3 && p[3] <= 4;
}
const round = (n) => Math.round(n * 1000) / 1000;
function listPresets() {
  const d = readJson(presetsFile, { presets: [] });
  return (Array.isArray(d.presets) ? d.presets : []).filter((x) => x && typeof x.name === "string" && validCurve(x.p));
}
function savePreset(input) {
  if (!input || !validCurve(input.p)) throw new Error("Invalid curve");
  const name = String(input.name || "").trim().slice(0, 24) || "Preset";
  const list = listPresets();
  const p = input.p.map(round);
  const i = list.findIndex((x) => x.id === input.id);
  if (i >= 0) list[i] = { id: input.id, name, p };
  else list.push({ id: "u" + Date.now().toString(36), name, p });
  writeJson(presetsFile, { version: 1, presets: list });
  return list;
}
function deletePreset(id) {
  const list = listPresets().filter((x) => x.id !== id);
  writeJson(presetsFile, { version: 1, presets: list });
  return list;
}

// ---------- Clipboard: temporarily overwritten for keyframe selection and then restored ----------
function snapshotClipboard() {
  try {
    const image = clipboard.readImage();
    return { text: clipboard.readText(), html: clipboard.readHTML(), image: image.isEmpty() ? null : image };
  } catch (_) { return null; }
}
function restoreClipboard(s) {
  if (!s) return;
  try {
    if (s.image) clipboard.write({ text: s.text, html: s.html, image: s.image });
    else if (s.text || s.html) clipboard.write({ text: s.text, html: s.html });
    else clipboard.clear();
  } catch (e) { log("warn", `Clipboard could not be restored: ${e.message}`); }
}

// ---------- Resolve-Anbindung ----------
const worker = new Worker({ log });
let win = null;

function handlers() {
  ipcMain.handle("flow:state", () => ({ version: VERSION, presets: listPresets(), settings: settings() }));

  ipcMain.handle("flow:apply", async (_e, p, scope) => {
    if (!validCurve(p)) return { ok: false, message: "Invalid curve" };
    const mode = SCOPES.includes(scope) ? scope : "auto";
    const snap = snapshotClipboard();
    let r;
    try {
      r = await worker.run({ op: "apply", p, scope: mode });
    } catch (e) {
      r = { ok: false, message: e.message };
    }
    if (r && r.copied) restoreClipboard(snap);
    if (r && r.debug) log("debug", String(r.debug).slice(0, 1500));
    log(r && r.ok ? "info" : "warn", `apply [${mode}] ${r && r.message}`);
    return r;
  });

  ipcMain.handle("flow:savePreset", (_e, preset) => {
    try { return { ok: true, presets: savePreset(preset) }; } catch (e) { return { ok: false, message: e.message }; }
  });
  ipcMain.handle("flow:deletePreset", (_e, id) => ({ ok: true, presets: deletePreset(id) }));
  ipcMain.handle("flow:setScope", (_e, scope) => { if (SCOPES.includes(scope)) saveSettings({ scope }); return settings(); });
  ipcMain.handle("flow:setPin", (_e, pinned) => { saveSettings({ pinned: !!pinned }); applyPin(); return settings(); });

  // The window never takes focus away from Resolve (so the keyframe selection in the Spline Editor is preserved).
  // It is made focusable briefly only when entering a preset name.
  ipcMain.handle("flow:focusable", (_e, on) => {
    if (!win) return false;
    win.setFocusable(!!on);
    if (on) win.focus();
    return true;
  });
  ipcMain.on("flow:close", () => app.quit());
}

function applyPin() {
  if (!win) return;
  if (settings().pinned) win.setAlwaysOnTop(true, "screen-saver");
  else win.setAlwaysOnTop(false);
}

function startBounds() {
  const b = settings().bounds;
  const fits = b && screen.getAllDisplays().some((d) => {
    const w = d.workArea;
    return b.x < w.x + w.width - 40 && b.x + b.width > w.x + 40 && b.y < w.y + w.height - 40 && b.y + 40 > w.y;
  });
  return fits ? b : { width: 264, height: 400 };
}

function createWindow() {
  win = new BrowserWindow({
    ...startBounds(),
    minWidth: 228, minHeight: 190,
    frame: false, show: false, focusable: false, title: "Flow",
    backgroundColor: "#141417",
    alwaysOnTop: settings().pinned,
    webPreferences: { preload: path.join(__dirname, "preload.js") },
  });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.loadFile("index.html");
  win.once("ready-to-show", () => { applyPin(); win.showInactive(); });

  let timer = null;
  const remember = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (win && !win.isMinimized()) saveSettings({ bounds: win.getBounds() }); }, 400);
  };
  win.on("moved", remember);
  win.on("resized", remember);
  win.on("closed", () => { win = null; app.quit(); });
}

app.whenReady().then(() => {
  // Connect to Resolve (best effort). The actual work runs through the Python helper.
  try {
    const wi = require("./WorkflowIntegration.node");
    Promise.resolve(wi.Initialize(PLUGIN_ID)).catch((e) => log("warn", `Initialize: ${e && e.message}`));
  } catch (e) { log("warn", `WorkflowIntegration.node: ${e.message}`); }
  handlers();
  createWindow();
  log("info", `Flow ${VERSION} gestartet`);
});
app.on("will-quit", () => worker.stop());
app.on("window-all-closed", () => app.quit());
