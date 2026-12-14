"use strict";
// Eingebaute Graphen (kubische Bezier: x1, y1, x2, y2) und das Zeichnen der Vorschauen.
const BUILTIN = [
  ["linear", "Linear", [0, 0, 1, 1]],
  ["sineIn", "Sine In", [0.12, 0, 0.39, 0]],
  ["sineOut", "Sine Out", [0.61, 1, 0.88, 1]],
  ["sineInOut", "Sine In Out", [0.37, 0, 0.63, 1]],
  ["quadIn", "Quad In", [0.11, 0, 0.5, 0]],
  ["quadOut", "Quad Out", [0.5, 1, 0.89, 1]],
  ["quadInOut", "Quad In Out", [0.45, 0, 0.55, 1]],
  ["cubicIn", "Cubic In", [0.32, 0, 0.67, 0]],
  ["cubicOut", "Cubic Out", [0.33, 1, 0.68, 1]],
  ["cubicInOut", "Cubic In Out", [0.65, 0, 0.35, 1]],
  ["quartIn", "Quart In", [0.5, 0, 0.75, 0]],
  ["quartOut", "Quart Out", [0.25, 1, 0.5, 1]],
  ["quartInOut", "Quart In Out", [0.76, 0, 0.24, 1]],
  ["expoIn", "Expo In", [0.7, 0, 0.84, 0]],
  ["expoOut", "Expo Out", [0.16, 1, 0.3, 1]],
  ["expoInOut", "Expo In Out", [0.87, 0, 0.13, 1]],
  ["circIn", "Circ In", [0.55, 0, 1, 0.45]],
  ["circOut", "Circ Out", [0, 0.55, 0.45, 1]],
  ["circInOut", "Circ In Out", [0.85, 0, 0.15, 1]],
  ["backIn", "Back In", [0.36, 0, 0.66, -0.56]],
  ["backOut", "Back Out", [0.34, 1.56, 0.64, 1]],
  ["backInOut", "Back In Out", [0.68, -0.6, 0.32, 1.6]],
].map(([id, name, p]) => ({ id, name, p }));

// y-value of the curve at time x (0..1): solve for t by bisection.
function curveY(p, x) {
  const [x1, y1, x2, y2] = p;
  const bx = (t) => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const by = (t) => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
  let lo = 0, hi = 1;
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2;
    if (bx(mid) < x) lo = mid; else hi = mid;
  }
  return by((lo + hi) / 2);
}

function curveRange(p) {
  let min = 0, max = 1;
  for (let i = 0; i <= 40; i++) { const y = curveY(p, i / 40); if (y < min) min = y; if (y > max) max = y; }
  const pad = 0.12 * (max - min);
  return [min - pad, max + pad];
}

// Draws the curve; returns functions for converting coordinates (for the editor).
// opts: { range:[ymin,ymax], handles:bool, t:0..1|null, pad:px }
function drawCurve(canvas, p, opts = {}) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || canvas.width, h = canvas.clientHeight || canvas.height;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const pad = opts.pad == null ? 5 : opts.pad;
  const [y0, y1] = opts.range || curveRange(p);
  const X = (x) => pad + x * (w - 2 * pad);
  const Y = (y) => h - pad - ((y - y0) / (y1 - y0)) * (h - 2 * pad);
  const css = getComputedStyle(document.documentElement);
  const accent = css.getPropertyValue("--accent").trim() || "#8ea2ff";
  const line = css.getPropertyValue("--line").trim() || "#2a2a31";
  const dim = css.getPropertyValue("--dim").trim() || "#7d7d88";

  // Rahmen 0..1 und Diagonale
  g.strokeStyle = line; g.lineWidth = 1;
  g.strokeRect(X(0), Y(1), X(1) - X(0), Y(0) - Y(1));
  g.beginPath(); g.moveTo(X(0), Y(0)); g.lineTo(X(1), Y(1)); g.setLineDash([2, 3]); g.stroke(); g.setLineDash([]);

  if (opts.handles) {
    g.strokeStyle = dim; g.lineWidth = 1;
    g.beginPath(); g.moveTo(X(0), Y(0)); g.lineTo(X(p[0]), Y(p[1])); g.moveTo(X(1), Y(1)); g.lineTo(X(p[2]), Y(p[3])); g.stroke();
  }

  g.strokeStyle = accent; g.lineWidth = 2; g.lineJoin = "round";
  g.beginPath();
  for (let i = 0; i <= 60; i++) {
    const x = i / 60, y = curveY(p, x);
    if (i === 0) g.moveTo(X(x), Y(y)); else g.lineTo(X(x), Y(y));
  }
  g.stroke();

  if (opts.handles) {
    g.fillStyle = accent;
    for (const [hx, hy] of [[p[0], p[1]], [p[2], p[3]]]) { g.beginPath(); g.arc(X(hx), Y(hy), 5, 0, Math.PI * 2); g.fill(); }
  }
  if (opts.t != null) {
    const y = curveY(p, opts.t);
    g.fillStyle = "#fff";
    g.beginPath(); g.arc(X(opts.t), Y(y), 3, 0, Math.PI * 2); g.fill();
  }
  return {
    toX: X, toY: Y,
    fromX: (px) => (px - pad) / (w - 2 * pad),
    fromY: (py) => y0 + ((h - pad - py) / (h - 2 * pad)) * (y1 - y0),
  };
}
