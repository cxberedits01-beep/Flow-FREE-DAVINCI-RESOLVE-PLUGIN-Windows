"use strict";
// Starts the Python helper (resolve_worker.py) and communicates with it using JSON lines.
// Grund: Das Fusion-Objekt der Workflow Integration hat in Resolve 21 kein Execute(),
// die externe Python-Scripting-API schon.
const path = require("path");
const { spawn } = require("child_process");

class Worker {
  constructor({ log }) {
    this.log = log || (() => {});
    this.child = null;
    this.pending = new Map();
    this.id = 0;
    this.buf = "";
    this.err = "";
    this.queue = Promise.resolve();
    this.candidates = process.env.FLOW_PYTHON
      ? [[process.env.FLOW_PYTHON]]
      : [["python"], ["py", "-3"], ["python3"]];
  }

  spawnChild(cmd, args) {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.buf = ""; this.err = "";
    const fail = (e) => {
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(e); }
      this.pending.clear();
      if (this.child === child) this.child = null;
    };
    child.on("error", (e) => fail(new Error(e.message)));
    child.on("exit", (code) => fail(new Error(`Helfer beendet (${code}) ${this.err.trim().split("\n").slice(-2).join(" ")}`)));
    child.stderr.on("data", (d) => { this.err += d; if (this.err.length > 4000) this.err = this.err.slice(-4000); });
    child.stdout.on("data", (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
        let msg; try { msg = JSON.parse(line); } catch (_) { continue; }
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id); clearTimeout(p.timer);
        if (msg.ok) p.resolve(msg); else p.reject(new Error(msg.error || "Helper error"));
      }
    });
    return child;
  }

  request(payload, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!this.child) return reject(new Error("Helper is not running"));
      const id = ++this.id;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("Timed out")); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ ...payload, id }) + "\n");
    });
  }

  async ensure() {
    if (this.child) return;
    const script = path.join(__dirname, "resolve_worker.py");
    const problems = [];
    for (const [cmd, ...pre] of this.candidates) {
      try {
        this.child = this.spawnChild(cmd, [...pre, script]);
        const info = await this.request({ op: "connect" }, 20000);
        this.log("info", `Verbunden mit Resolve (${cmd}): ${info.product} ${info.version}`);
        return;
      } catch (e) {
        problems.push(`${cmd}: ${e.message}`);
        this.stop();
      }
    }
    throw new Error(`Python helper could not reach Resolve (${problems.join(" | ")}). Required: Python 3 and Resolve > Preferences > System > General > External Scripting: Local.`);
  }

  stop() {
    const c = this.child;
    this.child = null;
    if (c) { try { c.kill(); } catch (_) { /* schon beendet */ } }
  }

  run(payload) {
    const job = this.queue.then(() => this.exec(payload));
    this.queue = job.catch(() => {});
    return job;
  }

  async exec(payload) {
    try {
      await this.ensure();
      const r = await this.request(payload, 30000);
      return r.result;
    } catch (e) {
      this.stop();
      return { ok: false, code: "DISCONNECTED", message: `Resolve is unreachable: ${e.message}` };
    }
  }
}

module.exports = { Worker };
