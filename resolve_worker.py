"""Flow helper: runs Lua code in Resolve through the external Python scripting API.
Protokoll: pro Zeile ein JSON-Objekt auf stdin, pro Zeile eine JSON-Antwort auf stdout."""
import json
import os
import sys
import time

_out = sys.stdout
sys.stdout = sys.stderr  # stdout bleibt dem Protokoll vorbehalten

HERE = os.path.dirname(os.path.abspath(__file__)).replace("\\", "/")


def _setup_paths():
    if os.name == "nt":
        api = os.path.join(os.environ.get("PROGRAMDATA", r"C:\ProgramData"), "Blackmagic Design", "DaVinci Resolve", "Support", "Developer", "Scripting")
        lib = r"C:\Program Files\Blackmagic Design\DaVinci Resolve\fusionscript.dll"
    elif sys.platform == "darwin":
        api = "/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting"
        lib = "/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/Libraries/Fusion/fusionscript.so"
    else:
        api = "/opt/resolve/Developer/Scripting"
        lib = "/opt/resolve/libs/Fusion/fusionscript.so"
    api = os.environ.setdefault("RESOLVE_SCRIPT_API", api)
    os.environ.setdefault("RESOLVE_SCRIPT_LIB", lib)
    sys.path.append(os.path.join(api, "Modules"))


def _reply(obj):
    _out.write(json.dumps(obj) + "\n")
    _out.flush()


# ---------- Lua-Literale ----------
def lua_str(s):
    out = []
    for ch in s:
        o = ord(ch)
        if ch == "\\" or ch == '"':
            out.append("\\" + ch)
        elif o < 32:
            out.append("\\%03d" % o)
        else:
            out.append(ch)
    return '"' + "".join(out) + '"'


def lua(v):
    if v is None:
        return "nil"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        return repr(v)
    if isinstance(v, str):
        return lua_str(v)
    if isinstance(v, (list, tuple)):
        return "{" + ",".join(lua(x) for x in v) + "}"
    if isinstance(v, dict):
        return "{" + ",".join("[%s]=%s" % (lua_str(str(k)), lua(x)) for k, x in v.items()) + "}"
    raise TypeError("not a Lua value: %r" % (v,))


# ---------- Tastendruck (Strg+C) an Resolve ----------
def _foreground_title():
    if os.name != "nt":
        return ""
    import ctypes
    u = ctypes.windll.user32
    hwnd = u.GetForegroundWindow()
    n = u.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 1)
    u.GetWindowTextW(hwnd, buf, n + 1)
    return buf.value


def _send_copy():
    import ctypes
    u = ctypes.windll.user32
    VK_CONTROL, VK_C, UP = 0x11, 0x43, 0x0002
    u.keybd_event(VK_CONTROL, 0, 0, 0)
    u.keybd_event(VK_C, 0, 0, 0)
    u.keybd_event(VK_C, 0, UP, 0)
    u.keybd_event(VK_CONTROL, 0, UP, 0)


_resolve = None
_fusion = None
_counter = 0


def _connect():
    global _resolve, _fusion
    import DaVinciResolveScript as dvr
    _resolve = dvr.scriptapp("Resolve")
    if not _resolve:
        raise RuntimeError("Resolve is unreachable. Resolve Studio is required; set Preferences > System > General > External Scripting: Local.")
    _fusion = _resolve.Fusion()
    if not _fusion:
        raise RuntimeError("Fusion object is unavailable.")
    return _resolve


def _run_lua(request, timeout=15.0):
    global _counter
    _counter += 1
    key = "Flow.%d.%d.%d" % (os.getpid(), int(time.time() * 1000), _counter)
    request = dict(request, root=HERE, key=key)
    code = (
        "FLOW_REQ=%s\n"
        'local ok,e=pcall(function() assert(loadfile(FLOW_REQ.root.."/flow.lua"))() end)\n'
        'if not ok then fu:SetData(FLOW_REQ.key,"!BOOT "..tostring(e)) end'
    ) % lua(request)
    _fusion.Execute(code)
    end = time.time() + timeout
    raw = None
    while time.time() < end:
        raw = _fusion.GetData(key)
        if raw:
            _fusion.SetData(key)
            break
        time.sleep(0.025)
    if not raw:
        return {"ok": False, "code": "TIMEOUT", "message": "No response from Resolve."}
    if raw.startswith("!BOOT "):
        return {"ok": False, "code": "SCRIPT_ERROR", "message": raw[6:]}
    return json.loads(raw)


def op_apply(req):
    scope = req.get("scope", "auto")
    copied = False
    note = None
    if scope == "auto":
        title = _foreground_title()
        if "DaVinci Resolve" in title:
            _send_copy()
            copied = True
            time.sleep(0.2)
        else:
            note = "Resolve was not in the foreground"
    result = _run_lua({"action": "apply", "p": req["p"], "scope": scope, "readClipboard": copied, "note": note})
    result["copied"] = copied
    return result


def main():
    global _fusion
    _setup_paths()
    for line in sys.stdin:
        req = {}
        try:
            req = json.loads(line)
            op = req["op"]
            if op == "connect":
                r = _connect()
                _reply({"id": req["id"], "ok": True, "product": r.GetProductName(), "version": r.GetVersionString()})
            elif op == "apply":
                if _fusion is None:
                    _connect()
                _reply({"id": req["id"], "ok": True, "result": op_apply(req)})
            else:
                _reply({"id": req.get("id"), "ok": False, "error": "Unknown action"})
        except Exception as e:  # noqa: BLE001
            _fusion = None
            _reply({"id": req.get("id"), "ok": False, "error": "%s: %s" % (type(e).__name__, e)})


main()
