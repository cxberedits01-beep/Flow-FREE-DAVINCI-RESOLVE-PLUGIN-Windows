"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const call = (name) => (...args) => ipcRenderer.invoke("flow:" + name, ...args);
contextBridge.exposeInMainWorld("flow", {
  state: call("state"),
  apply: call("apply"),
  savePreset: call("savePreset"),
  deletePreset: call("deletePreset"),
  setScope: call("setScope"),
  setPin: call("setPin"),
  focusable: call("focusable"),
  close: () => ipcRenderer.send("flow:close"),
});
