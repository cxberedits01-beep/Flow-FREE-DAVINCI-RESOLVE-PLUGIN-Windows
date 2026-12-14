-- Flow: legt eine Bezier-Kurve (x1, y1, x2, y2) auf Keyframe-Segmente von Fusion-Splines.
-- Runs in Resolve via fusion:Execute(). Request: global FLOW_REQ; response: fu:SetData(key, json).
local R = FLOW_REQ

-- ---------- JSON ----------
local function esc(s)
  return (s:gsub('[%c\\"]', function(c)
    if c == '"' then return '\\"' elseif c == "\\" then return "\\\\" end
    return string.format("\\u%04x", c:byte())
  end))
end
local function json(v)
  local t = type(v)
  if t == "boolean" then return tostring(v) end
  if t == "number" then
    if v ~= v or v == math.huge or v == -math.huge then return "null" end
    return string.format("%.14g", v)
  end
  if t == "string" then return '"' .. esc(v) .. '"' end
  if t ~= "table" then return "null" end
  local n, count = #v, 0
  for _ in pairs(v) do count = count + 1 end
  local out = {}
  if n > 0 and n == count then
    for i = 1, n do out[i] = json(v[i]) end
    return "[" .. table.concat(out, ",") .. "]"
  end
  for k, x in pairs(v) do out[#out + 1] = '"' .. esc(tostring(k)) .. '":' .. json(x) end
  return "{" .. table.concat(out, ",") .. "}"
end

-- Resolve lists may contain a numeric "__flags" entry: keep only actual objects.
local function list(t)
  local keys, out = {}, {}
  for k, v in pairs(t or {}) do if type(k) == "number" and type(v) ~= "number" then keys[#keys + 1] = k end end
  table.sort(keys)
  for _, k in ipairs(keys) do out[#out + 1] = t[k] end
  return out
end
local function clean(t)
  if type(t) ~= "table" then return t end
  local out = {}
  for k, v in pairs(t) do if k ~= "__flags" then out[k] = clean(v) end end
  return out
end
local function fail(code, msg) error({ code = code, msg = msg }, 0) end
local function near(v, want, tol) return type(v) == "number" and math.abs(v - want) <= tol end
local function tkey(t) return string.format("%.3f", t) end

-- ---------- Validate curve ----------
local function checkCurve(p)
  if type(p) ~= "table" or #p ~= 4 then fail("BAD_CURVE", "Curve must contain four numbers.") end
  for i = 1, 4 do if type(p[i]) ~= "number" or p[i] ~= p[i] then fail("BAD_CURVE", "Curve values must be numbers.") end end
  if p[1] < 0 or p[1] > 1 or p[3] < 0 or p[3] > 1 then fail("BAD_CURVE", "x1 and x2 must be between 0 and 1.") end
end

-- ---------- Splines of a node (directly or through path modifiers) ----------
-- Resolve 21 listet Modifier (Splines, Pfade) auch in GetToolList(): deshalb wird nach der
-- Art des verbundenen Objekts entschieden, nicht danach, ob es in der Tool-Liste steht.
-- `seen` is shared across all nodes so each spline is processed only once.
local function splinesOf(tool, seen, found)
  local function walk(t, depth)
    for _, i in ipairs(list(t:GetInputList())) do
      local out = i:GetConnectedOutput()
      local m = out and out:GetTool()
      if m then
        local a = m:GetAttrs()
        local nm, id = a.TOOLS_Name, tostring(a.TOOLS_RegID)
        if not seen[nm] then
          if id == "BezierSpline" then
            seen[nm] = true
            found[#found + 1] = m
          elseif depth < 3 and id:find("Path") then
            seen[nm] = true
            walk(m, depth + 1)
          end
        end
      end
    end
  end
  walk(tool, 1)
end

-- ---------- Read selection from the Spline Editor clipboard ----------
-- Strg+C im Spline-Editor legt die markierten Keyframes ab. Zeiten werden aus der Tabelle
-- und aus dem Text gelesen ("[24] = {").
local function readSelection(comp)
  local times, n = {}, 0
  local debug = {}
  local sv = comp.CurrentFrame and comp.CurrentFrame.SplineView
  if not sv then debug[#debug + 1] = "no SplineView"; return times, n, debug end
  local ok, a, b = pcall(function() return sv:GetClipboard() end)
  if not ok then debug[#debug + 1] = "GetClipboard: " .. tostring(a); return times, n, debug end
  local function add(t)
    if type(t) == "number" and not times[tkey(t)] then times[tkey(t)] = true; n = n + 1 end
  end
  local function walk(tbl, depth)
    if depth > 8 or type(tbl) ~= "table" then return end
    for k, v in pairs(tbl) do
      if type(v) == "table" then
        if type(k) == "number" and type(v[1]) == "number" then add(k) end
        walk(v, depth + 1)
      end
    end
  end
  walk(a, 0)
  if type(b) == "string" then
    for t in b:gmatch("%[%s*(%-?[%d%.]+)%s*%]%s*=%s*{") do add(tonumber(t)) end
    debug[#debug + 1] = "text: " .. b:sub(1, 600)
  else
    debug[#debug + 1] = "text: " .. type(b)
  end
  debug[#debug + 1] = "tabelle: " .. type(a) .. ", Zeiten: " .. n
  return times, n, debug
end

-- ---------- Segmente bestimmen ----------
local function segmentsFor(times, mode, sel, at)
  local segs = {}
  if mode == "all" then
    for i = 1, #times - 1 do segs[#segs + 1] = { times[i], times[i + 1] } end
  elseif mode == "playhead" then
    for i = 1, #times - 1 do
      -- When exactly on the last keyframe, use the last segment.
      if at >= times[i] and (at < times[i + 1] or (i == #times - 1 and at == times[i + 1])) then
        segs[#segs + 1] = { times[i], times[i + 1] }
      end
    end
  else -- selection
    local idx = {}
    for i, t in ipairs(times) do if sel[tkey(t)] then idx[#idx + 1] = i end end
    if #idx == 1 then
      local i = idx[1]
      if i < #times then segs[1] = { times[i], times[i + 1] }
      elseif i > 1 then segs[1] = { times[i - 1], times[i] } end
    else
      for k = 1, #idx - 1 do
        if idx[k + 1] == idx[k] + 1 then segs[#segs + 1] = { times[idx[k]], times[idx[k + 1]] } end
      end
    end
  end
  return segs
end

-- ---------- Kurve auf Segmente anwenden (Handles liegen relativ zum Key) ----------
local function reshape(spline, p, mode, sel, at)
  local old = clean(spline:GetKeyFrames())
  local keys, times = {}, {}
  for t, k in pairs(old) do
    keys[t] = { k[1], LH = k.LH, RH = k.RH, Flags = k.Flags }
    times[#times + 1] = t
  end
  table.sort(times)
  local segs = segmentsFor(times, mode, sel, at)
  local done = {}
  for _, s in ipairs(segs) do
    local t0, t1 = s[1], s[2]
    local dt, dv = t1 - t0, keys[t1][1] - keys[t0][1]
    if dt > 0 then
      keys[t0].Flags, keys[t1].Flags = nil, nil
      keys[t0].RH = { p[1] * dt, p[2] * dv }
      keys[t1].LH = { (p[3] - 1) * dt, (p[4] - 1) * dv }
      done[#done + 1] = { t0, t1, dt, dv }
    end
  end
  if #done == 0 then return 0, nil end
  spline:SetKeyFrames(keys, true)
  -- Read back: Fusion must have kept the handles.
  local got, warn = clean(spline:GetKeyFrames()), nil
  for _, s in ipairs(done) do
    local t0, t1, dt, dv = s[1], s[2], s[3], s[4]
    local rh, lh = got[t0] and got[t0].RH, got[t1] and got[t1].LH
    if not (rh and lh and near(rh[1], p[1] * dt, 0.02 * dt + 0.01) and near(rh[2], p[2] * dv, 0.02 * math.abs(dv) + 0.001)
        and near(lh[1], (p[3] - 1) * dt, 0.02 * dt + 0.01) and near(lh[2], (p[4] - 1) * dv, 0.02 * math.abs(dv) + 0.001)) then
      warn = "Fusion changed the handles between frame " .. t0 .. " und " .. t1 .. "."
    end
  end
  return #done, warn
end

-- ---------- Aktion ----------
local function apply()
  local p = R.p
  checkCurve(p)
  local comp = fu and fu:GetCurrentComp()
  if not comp then fail("NO_COMP", "Open a clip on the Fusion page.") end

  local tools = list(comp:GetToolList(true))
  local scopeNote = nil
  local splines, seen = {}, {}
  for _, t in ipairs(tools) do splinesOf(t, seen, splines) end
  if #splines == 0 then
    -- Nichts markiert (oder markierter Node ohne Animation): all nodes der Comp durchsuchen.
    for _, t in ipairs(list(comp:GetToolList(false))) do splinesOf(t, seen, splines) end
    scopeNote = "all nodes"
  end
  if #splines == 0 then fail("NO_KEYS", "No keyframes found. Animate a parameter with at least two keyframes.") end

  local mode, sel, debug = R.scope, {}, {}
  local selCount = 0
  if mode == "auto" then
    if R.readClipboard then
      sel, selCount, debug = readSelection(comp)
    end
    if selCount > 0 then mode = "selection"
    else
      mode = "playhead"
      debug[#debug + 1] = R.note or "no keyframe selection detected"
    end
  end
  local at = comp.CurrentTime

  local total, touched, warns = 0, 0, {}
  comp:StartUndo("Flow")
  local ok, err = pcall(function()
    for _, sp in ipairs(splines) do
      local n, warn = reshape(sp, p, mode, sel, at)
      if n > 0 then touched = touched + 1; total = total + n end
      if warn then warns[#warns + 1] = warn end
    end
  end)
  comp:EndUndo(true)
  if not ok then error(err, 0) end

  if total == 0 then
    local why = mode == "playhead" and "Kein Segment am Playhead."
      or mode == "selection" and "Select at least one keyframe in the Spline Editor."
      or "At least two keyframes are required."
    fail("NO_SEGMENT", why)
  end
  local label = ({ selection = "Selection", playhead = "Playhead", all = "All" })[mode]
  local msg = total .. (total == 1 and " Segment" or " Segmente") .. " (" .. label .. ")"
  if warns[1] then msg = msg .. " – " .. warns[1] end
  return { message = msg, mode = mode, segments = total, splines = touched, debug = table.concat(debug, " | "), scopeNote = scopeNote }
end

local ok, result = pcall(apply)
local payload
if ok then
  result.ok = true
  payload = result
elseif type(result) == "table" then
  payload = { ok = false, code = result.code, message = result.msg }
else
  payload = { ok = false, code = "SCRIPT_ERROR", message = tostring(result) }
end
fu:SetData(R.key, json(payload))
