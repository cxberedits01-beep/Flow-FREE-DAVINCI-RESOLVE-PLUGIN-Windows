"use strict";
(() => {
  const $ = (s) => document.querySelector(s);
  const SCOPES = [
    ["auto", "Auto", "Selected keyframes in the Spline Editor; the playhead segment if none are selected"],
    ["playhead", "Playhead", "Playhead segment only"],
    ["all", "All", "All segments on the nodes (selected nodes, or all if none are selected)"],
  ];
  const EDIT_RANGE = [-0.6, 1.6];
  let state = { presets: [], settings: { scope: "auto", pinned: true } };
  let busy = false;
  let hover = null;      // { canvas, p, start }
  let editing = null;    // { id, name, p }
  let editMap = null;
  let drag = -1;

  // ---------- Status ----------
  let statusTimer = null;
  function status(text, kind) {
    const el = $("#status");
    el.textContent = text || "";
    el.className = kind || "";
    clearTimeout(statusTimer);
    if (text) statusTimer = setTimeout(() => { el.textContent = ""; el.className = ""; }, 6000);
  }

  // ---------- Kacheln ----------
  function tile(item, user) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tile";
    b.title = user ? `${item.name} – Right-click to edit` : item.name;
    const c = document.createElement("canvas");
    const label = document.createElement("span");
    label.textContent = item.name;
    b.append(c, label);
    b.addEventListener("click", () => apply(item.p, b));
    b.addEventListener("mouseenter", () => { hover = { canvas: c, p: item.p, start: performance.now() }; });
    b.addEventListener("mouseleave", () => { if (hover && hover.canvas === c) { hover = null; drawCurve(c, item.p); } });
    if (user) b.addEventListener("contextmenu", (e) => { e.preventDefault(); openEditor(item); });
    requestAnimationFrame(() => drawCurve(c, item.p));
    return b;
  }

  function section(title, items, user, withAdd) {
    const frag = document.createDocumentFragment();
    const label = document.createElement("div");
    label.className = "label";
    label.textContent = title;
    const grid = document.createElement("div");
    grid.className = "tiles";
    if (withAdd) {
      const add = document.createElement("button");
      add.type = "button"; add.className = "tile add"; add.title = "Create a new curve"; add.textContent = "+";
      add.addEventListener("click", () => openEditor(null));
      grid.append(add);
    }
    for (const it of items) grid.append(tile(it, user));
    frag.append(label, grid);
    return frag;
  }

  function render() {
    const g = $("#grid");
    hover = null;
    g.replaceChildren(
      section("Custom", state.presets, true, true),
      section("Built-in", BUILTIN, false, false),
    );
  }

  // ---------- Anwenden ----------
  async function apply(p, el) {
    if (busy) return;
    busy = true;
    el.classList.add("busy");
    status("…");
    try {
      const r = await window.flow.apply(p, state.settings.scope);
      status(r && r.message ? r.message : "Done", r && r.ok ? "ok" : "bad");
    } catch (e) {
      status(e.message, "bad");
    } finally {
      busy = false;
      el.classList.remove("busy");
    }
  }

  // ---------- Kopfzeile ----------
  function renderBar() {
    const s = SCOPES.find((x) => x[0] === state.settings.scope) || SCOPES[0];
    const chip = $("#scope");
    chip.textContent = s[1];
    chip.title = s[2] + " (Klick: wechseln)";
    $("#pin").classList.toggle("on", !!state.settings.pinned);
  }
  $("#scope").addEventListener("click", async () => {
    const i = SCOPES.findIndex((x) => x[0] === state.settings.scope);
    const next = SCOPES[(i + 1) % SCOPES.length][0];
    state.settings = await window.flow.setScope(next);
    renderBar();
  });
  $("#pin").addEventListener("click", async () => {
    state.settings = await window.flow.setPin(!state.settings.pinned);
    renderBar();
  });
  $("#close").addEventListener("click", () => window.flow.close());

  // ---------- Editor ----------
  const fmt = (n) => (Math.round(n * 100) / 100).toString();
  function drawEditor(t) {
    if (!editing) return;
    editMap = drawCurve($("#editCanvas"), editing.p, { range: EDIT_RANGE, handles: true, t, pad: 14 });
    $("#values").textContent = editing.p.map(fmt).join(",  ");
  }
  async function openEditor(preset) {
    editing = preset ? { id: preset.id, name: preset.name, p: [...preset.p] } : { id: null, name: "", p: [0.42, 0, 0.58, 1] };
    $("#view").hidden = true;
    $("#editor").hidden = false;
    $("#name").value = editing.name;
    $("#remove").hidden = !preset;
    await window.flow.focusable(true);
    $("#name").focus();
    requestAnimationFrame(() => drawEditor(null));
  }
  async function closeEditor() {
    editing = null;
    $("#editor").hidden = true;
    $("#view").hidden = false;
    $("#name").blur();
    await window.flow.focusable(false);
    render();
  }
  $("#name").addEventListener("focus", () => window.flow.focusable(true));
  $("#name").addEventListener("blur", () => window.flow.focusable(false));
  $("#name").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#save").click(); if (e.key === "Escape") closeEditor(); });
  $("#cancel").addEventListener("click", closeEditor);
  $("#save").addEventListener("click", async () => {
    if (!editing) return;
    const name = $("#name").value.trim() || `Preset ${state.presets.length + 1}`;
    const r = await window.flow.savePreset({ id: editing.id, name, p: editing.p });
    if (r && r.ok) { state.presets = r.presets; status(`"${name}" saved`, "ok"); }
    else status((r && r.message) || "Could not save", "bad");
    closeEditor();
  });
  $("#remove").addEventListener("click", async () => {
    if (!editing || !editing.id) return;
    const r = await window.flow.deletePreset(editing.id);
    if (r && r.ok) { state.presets = r.presets; status("Curve deleted", "ok"); }
    closeEditor();
  });

  const canvas = $("#editCanvas");
  function pointer(e) {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }
  canvas.addEventListener("pointerdown", (e) => {
    if (!editing || !editMap) return;
    const [px, py] = pointer(e);
    const p = editing.p;
    const d = [0, 1].map((i) => Math.hypot(editMap.toX(p[i * 2]) - px, editMap.toY(p[i * 2 + 1]) - py));
    drag = d[0] <= d[1] ? 0 : 1;
    if (d[drag] > 24) { drag = -1; return; }
    canvas.setPointerCapture(e.pointerId);
    move(e);
  });
  function move(e) {
    if (drag < 0 || !editing) return;
    const [px, py] = pointer(e);
    const x = Math.min(1, Math.max(0, editMap.fromX(px)));
    const y = Math.min(EDIT_RANGE[1], Math.max(EDIT_RANGE[0], editMap.fromY(py)));
    editing.p[drag * 2] = x;
    editing.p[drag * 2 + 1] = y;
    drawEditor(null);
  }
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", () => { if (drag >= 0 && editing) editing.p = editing.p.map((n) => Math.round(n * 100) / 100); drag = -1; drawEditor(null); });
  window.addEventListener("keydown", (e) => { if (e.key === "Escape" && editing) closeEditor(); });

  // ---------- Animation (Hover-Vorschau und Editor) ----------
  function ease01(t) { return Math.min(1, t / 0.75); }  // 75 % Bewegung, Rest Pause
  function frame(now) {
    if (hover) {
      const t = ((now - hover.start) % 1600) / 1600;
      drawCurve(hover.canvas, hover.p, { t: ease01(t) });
    }
    if (editing && drag < 0) {
      const t = (now % 1800) / 1800;
      drawEditor(ease01(t));
    }
    requestAnimationFrame(frame);
  }

  // ---------- Start ----------
  (async () => {
    state = await window.flow.state();
    renderBar();
    render();
    requestAnimationFrame(frame);
    window.addEventListener("resize", () => { if (editing) drawEditor(null); else render(); });
  })();
})();
