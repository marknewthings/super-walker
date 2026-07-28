const DEFAULT_TAG_NAME = "超级漫步";
const NAME_PROPERTY = "名称";
const MODE_PROPERTY = "类型";
const TTL_PROPERTY = "乱序有效期";
const MODE_LABEL_SHUFFLE = "乱序";
const MODE_LABEL_RANDOM = "随机";
const DEFAULT_AUTO_WALK_INTERVAL = 2;
const MIN_AUTO_WALK_INTERVAL = 1;
const MAX_AUTO_WALK_INTERVAL = 60;
const settingsSchema = {
  tagName: {
    label: "标记标签名",
    description: `用于标注漫步查询块的标签名，默认为「${DEFAULT_TAG_NAME}」。修改后同步时将按新标签扫描。`,
    type: "string",
    defaultValue: DEFAULT_TAG_NAME
  },
  showSyncButton: {
    label: "显示同步按钮",
    description: "关闭后顶栏的同步按钮将隐藏，仍可通过命令面板或快捷键执行同步。",
    type: "boolean",
    defaultValue: true
  },
  autoScanOnStartup: {
    label: "启动时自动扫描",
    description: "开启后，软件启动时自动扫描标签并更新汇总信息（等同点一次同步按钮）。",
    type: "boolean",
    defaultValue: false
  },
  smartSync: {
    label: "智能同步",
    description: "开启后，同步时先检测配置有无变动，无变动则跳过更新；关闭后每次同步都完整重建命令与汇总信息。",
    type: "boolean",
    defaultValue: true
  },
  useIdFallback: {
    label: "使用块 ID 候补生成名称",
    description: "开启后，若标签的「名称」属性为空，将自动使用块 ID 生成漫步名称。",
    type: "boolean",
    defaultValue: true
  },
  generateSummary: {
    label: "生成汇总内容",
    description: "开启后，同步时在标签文件内生成/更新配置汇总内容（标题、更新时间与表格）。",
    type: "boolean",
    defaultValue: true
  },
  autoWalkInterval: {
    label: "自动漫步间隔（秒）",
    description: `自动漫步时两次跳转之间的间隔秒数，范围 ${MIN_AUTO_WALK_INTERVAL}～${MAX_AUTO_WALK_INTERVAL} 秒，默认 ${DEFAULT_AUTO_WALK_INTERVAL} 秒；超出范围按就近边界取值。`,
    type: "number",
    defaultValue: DEFAULT_AUTO_WALK_INTERVAL
  }
};
function getConfig(pluginName2) {
  const settings = orca.state.plugins[pluginName2]?.settings ?? {};
  const rawTag = settings.tagName;
  const tagName = typeof rawTag === "string" && rawTag.trim() !== "" ? rawTag.trim() : DEFAULT_TAG_NAME;
  const showSyncButton = settings.showSyncButton !== false;
  const autoScanOnStartup = settings.autoScanOnStartup === true;
  const smartSync = settings.smartSync !== false;
  const useIdFallback = settings.useIdFallback !== false;
  const generateSummary = settings.generateSummary !== false;
  let autoWalkInterval = Number(settings.autoWalkInterval);
  if (!Number.isFinite(autoWalkInterval) || autoWalkInterval <= 0) {
    autoWalkInterval = DEFAULT_AUTO_WALK_INTERVAL;
  }
  autoWalkInterval = Math.min(
    MAX_AUTO_WALK_INTERVAL,
    Math.max(MIN_AUTO_WALK_INTERVAL, Math.round(autoWalkInterval))
  );
  return {
    tagName,
    showSyncButton,
    autoScanOnStartup,
    smartSync,
    useIdFallback,
    generateSummary,
    autoWalkInterval
  };
}
async function setupSettings(pluginName2) {
  await orca.plugins.setSettingsSchema(pluginName2, settingsSchema);
}
let configs = {};
let trips = {};
let lastActiveId = null;
const CONFIGS_KEY = "walkConfigs";
const TRIPS_KEY = "walkTrips";
const LAST_ACTIVE_KEY = "lastActiveConfig";
const SUMMARY_KEY = "summaryBlockId";
const LAST_SCAN_KEY = "lastScan";
const LAST_TAG_KEY = "lastTagId";
function getWalkConfigs() {
  return configs;
}
function setWalkConfigs(next) {
  configs = next;
}
function getTrips() {
  return trips;
}
function setTrips(next) {
  trips = next;
}
function getLastActiveId() {
  return lastActiveId;
}
function isWalkMode(v) {
  return v === "shuffle" || v === "random";
}
async function loadWalkConfigs(pluginName2) {
  try {
    const raw = await orca.plugins.getData(pluginName2, CONFIGS_KEY);
    if (raw == null) {
      configs = {};
      return false;
    }
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (parsed == null || typeof parsed !== "object") {
      configs = {};
      return false;
    }
    const result = {};
    for (const [key, value] of Object.entries(
      parsed
    )) {
      if (value != null && typeof value === "object" && typeof value.name === "string" && isWalkMode(value.mode)) {
        const v = value;
        result[key] = {
          name: v.name,
          mode: v.mode,
          ttl: typeof v.ttl === "string" ? v.ttl : ""
        };
      }
    }
    configs = result;
    return true;
  } catch (err) {
    console.warn("[super-walker] 加载漫步配置失败:", err);
    configs = {};
    return false;
  }
}
async function saveWalkConfigs(pluginName2) {
  try {
    await orca.plugins.setData(pluginName2, CONFIGS_KEY, JSON.stringify(configs));
  } catch (err) {
    console.warn("[super-walker] 保存漫步配置失败:", err);
  }
}
async function loadTrips(pluginName2) {
  try {
    const raw = await orca.plugins.getData(pluginName2, TRIPS_KEY);
    if (raw == null) {
      trips = {};
      return;
    }
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (parsed == null || typeof parsed !== "object") {
      trips = {};
      return;
    }
    const result = {};
    for (const [key, value] of Object.entries(
      parsed
    )) {
      const t = value;
      if (t != null && typeof t === "object" && isWalkMode(t.mode) && Number.isFinite(Number(t.startedAt)) && Number.isFinite(Number(t.endsAt))) {
        result[key] = {
          mode: t.mode,
          startedAt: Number(t.startedAt),
          endsAt: Number(t.endsAt),
          ids: Array.isArray(t.ids) ? t.ids.map(String) : [],
          pos: Number.isFinite(Number(t.pos)) ? Number(t.pos) : 0
        };
      }
    }
    trips = result;
  } catch (err) {
    console.warn("[super-walker] 加载漫步之旅失败:", err);
    trips = {};
  }
}
async function saveTrips(pluginName2) {
  try {
    await orca.plugins.setData(pluginName2, TRIPS_KEY, JSON.stringify(trips));
  } catch (err) {
    console.warn("[super-walker] 保存漫步之旅失败:", err);
  }
}
async function loadLastActiveId(pluginName2) {
  try {
    const raw = await orca.plugins.getData(pluginName2, LAST_ACTIVE_KEY);
    lastActiveId = typeof raw === "string" && raw !== "" ? raw : null;
  } catch {
    lastActiveId = null;
  }
}
async function saveLastActiveId(pluginName2, id) {
  lastActiveId = id;
  try {
    await orca.plugins.setData(pluginName2, LAST_ACTIVE_KEY, id ?? "");
  } catch (err) {
    console.warn("[super-walker] 保存最近活跃漫步失败:", err);
  }
}
function toIdOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
async function loadSummaryBlockIds(pluginName2) {
  const empty = {
    heading: null,
    time: null,
    table: null,
    tips: null
  };
  try {
    const raw = await orca.plugins.getData(pluginName2, SUMMARY_KEY);
    if (raw == null) return empty;
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (parsed != null && typeof parsed === "object") {
      const o = parsed;
      return {
        heading: toIdOrNull(o.heading),
        time: toIdOrNull(o.time),
        table: toIdOrNull(o.table),
        tips: toIdOrNull(o.tips)
      };
    }
    return empty;
  } catch {
    return empty;
  }
}
async function saveSummaryBlockIds(pluginName2, ids) {
  try {
    await orca.plugins.setData(pluginName2, SUMMARY_KEY, JSON.stringify(ids));
  } catch (err) {
    console.warn("[super-walker] 保存汇总块 ID 失败:", err);
  }
}
async function loadLastScan(pluginName2) {
  try {
    const raw = await orca.plugins.getData(pluginName2, LAST_SCAN_KEY);
    return typeof raw === "string" ? raw : null;
  } catch {
    return null;
  }
}
async function saveLastScan(pluginName2, signature) {
  try {
    await orca.plugins.setData(pluginName2, LAST_SCAN_KEY, signature);
  } catch (err) {
    console.warn("[super-walker] 保存扫描签名失败:", err);
  }
}
async function loadLastTagId(pluginName2) {
  try {
    const raw = await orca.plugins.getData(pluginName2, LAST_TAG_KEY);
    if (raw == null) return null;
    return toIdOrNull(raw);
  } catch {
    return null;
  }
}
async function saveLastTagId(pluginName2, tagId) {
  try {
    await orca.plugins.setData(pluginName2, LAST_TAG_KEY, String(tagId));
  } catch (err) {
    console.warn("[super-walker] 保存标签块 ID 失败:", err);
  }
}
function normalizeDbId(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw !== "" && Number.isFinite(Number(raw))) {
    return Number(raw);
  }
  if (raw != null && typeof raw === "object" && "id" in raw) {
    return normalizeDbId(raw.id);
  }
  return null;
}
async function getBlock(id) {
  if (id == null) return null;
  const n = Number(id);
  if (!Number.isFinite(n)) return null;
  const cached = orca.state.blocks[n];
  if (cached != null) return cached;
  try {
    const raw = await orca.invokeBackend("get-block", n);
    const block = raw ?? null;
    if (block != null) {
      orca.state.blocks[n] = block;
    }
    return block;
  } catch {
    return null;
  }
}
async function ensureBlocksInState(ids) {
  const missing = ids.map((id) => Number(id)).filter((n) => Number.isFinite(n) && orca.state.blocks[n] == null);
  if (missing.length === 0) return;
  try {
    const raw = await orca.invokeBackend("get-blocks", missing);
    for (const block of raw ?? []) {
      if (block == null) continue;
      const n = Number(block.id);
      if (Number.isFinite(n) && orca.state.blocks[n] == null) {
        orca.state.blocks[n] = block;
      }
    }
  } catch (err) {
    console.warn("[super-walker] 预加载块失败:", err);
  }
}
function getRepr(block) {
  if (block == null) return null;
  const prop = block.properties?.find((p) => p.name === "_repr");
  return prop?.value != null && typeof prop.value === "object" ? prop.value : null;
}
function extractQueryDesc(block) {
  const repr = getRepr(block);
  if (repr == null) return null;
  const type = String(repr.type ?? "");
  if (!type.includes("query")) return null;
  for (const key of ["q", "query", "desc"]) {
    const v = repr[key];
    if (v == null || typeof v !== "object") continue;
    const o = v;
    let desc;
    if (o.kind != null && Array.isArray(o.conditions)) {
      desc = { q: o };
      for (const k of ["sort", "excludeId", "tagName", "randomSeed"]) {
        if (repr[k] != null) desc[k] = repr[k];
      }
    } else {
      desc = o;
    }
    return toPlain(desc);
  }
  return null;
}
function toPlain(desc) {
  try {
    return JSON.parse(JSON.stringify(desc));
  } catch (err) {
    console.warn("[super-walker] 查询描述序列化失败:", err);
    return null;
  }
}
function normalizeResultList(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw != null && typeof raw === "object") {
    const o = raw;
    for (const key of ["blocks", "results", "items", "rows", "data"]) {
      if (Array.isArray(o[key])) return o[key];
    }
  }
  return [];
}
function errText(err) {
  if (err instanceof Error) return err.message || String(err);
  if (typeof err === "string" && err !== "") return err;
  try {
    const s = JSON.stringify(err);
    if (s != null && s !== "{}" && s !== "null") return s;
  } catch {
  }
  return String(err);
}
async function queryBlockIds(configBlockId) {
  const block = await getBlock(Number(configBlockId));
  if (block == null) {
    throw new Error(`配置块 ${configBlockId} 不存在`);
  }
  const desc = extractQueryDesc(block);
  if (desc == null) {
    throw new Error(`块 ${configBlockId} 不是查询块或查询条件为空`);
  }
  delete desc.asTable;
  delete desc.asCalendar;
  delete desc.stats;
  delete desc.groupBy;
  delete desc.group;
  delete desc.page;
  delete desc.pageSize;
  const pageSize = 200;
  const ids = [];
  const seen = /* @__PURE__ */ new Set();
  for (let page = 1; page <= 50; page++) {
    let raw;
    const payload = { ...desc, page, pageSize };
    try {
      raw = await orca.invokeBackend("query", payload);
    } catch (err) {
      console.error(
        "[super-walker] 执行查询失败:",
        err,
        "查询参数:",
        JSON.stringify(payload)
      );
      throw new Error(`执行查询失败：${errText(err)}`);
    }
    const list = normalizeResultList(raw);
    let added = 0;
    for (const item of list) {
      const id = normalizeDbId(item);
      if (id == null) continue;
      const key = String(id);
      if (key === String(configBlockId) || seen.has(key)) continue;
      seen.add(key);
      ids.push(key);
      added++;
    }
    if (list.length < pageSize || added === 0) break;
  }
  return ids;
}
let pluginName$2 = "";
function initTrips(name) {
  pluginName$2 = name;
}
function parseTtlMs(ttl) {
  const m = /^([1-9]\d*)([mhd])$/.exec(ttl);
  if (m == null) return null;
  const v = parseInt(m[1], 10);
  if (!Number.isFinite(v) || v <= 0) return null;
  const unit = m[2];
  const ms = unit === "m" ? 6e4 : unit === "h" ? 36e5 : 864e5;
  return v * ms;
}
function activeTripOf(configId) {
  const trip = getTrips()[configId];
  if (trip == null) return null;
  if (Date.now() >= trip.endsAt) return null;
  if (trip.mode === "shuffle" && trip.pos >= trip.ids.length) return null;
  return trip;
}
function jumpToBlock(blockId) {
  const id = Number(blockId);
  try {
    orca.nav.goTo("block", { blockId: id });
  } catch (err) {
    console.error("[super-walker] 跳转失败:", err);
    orca.notify("error", `跳转失败：目标块 ${blockId} 可能已被删除`, {
      title: "超级漫步"
    });
  }
}
function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}
let walking = false;
async function walk(configId) {
  if (walking) return;
  walking = true;
  try {
    await doWalk(configId);
  } catch (err) {
    console.error("[super-walker] 漫步失败:", err);
    orca.notify("error", err instanceof Error ? err.message : "漫步失败", {
      title: "超级漫步"
    });
  } finally {
    walking = false;
  }
}
function handleEmptyResult(name) {
  orca.notify("warn", `「${name}」查询结果为空`, {
    title: "超级漫步"
  });
  if (isAutoWalking()) {
    stopAutoWalk(true);
    orca.notify("info", "查询结果为空，已结束自动漫步", {
      title: "超级漫步"
    });
  }
}
async function doWalk(configId) {
  const config = getWalkConfigs()[configId];
  if (config == null) {
    orca.notify("warn", "漫步配置不存在，请先同步更新超级漫步配置", {
      title: "超级漫步"
    });
    return;
  }
  await saveLastActiveId(pluginName$2, configId);
  const trips2 = getTrips();
  const now = Date.now();
  if (config.mode === "random") {
    if (trips2[configId] != null) {
      delete trips2[configId];
      await saveTrips(pluginName$2);
    }
    const ids = await queryBlockIds(configId);
    if (ids.length === 0) {
      handleEmptyResult(config.name);
      return;
    }
    jumpToBlock(ids[Math.floor(Math.random() * ids.length)]);
    return;
  }
  let trip = activeTripOf(configId);
  if (trip == null) {
    delete trips2[configId];
    const ttlMs = parseTtlMs(config.ttl);
    if (ttlMs == null) {
      orca.notify(
        "error",
        `「${config.name}」乱序有效期「${config.ttl}」无效，请使用 30m / 20h / 1d 格式`,
        { title: "超级漫步" }
      );
      await saveTrips(pluginName$2);
      return;
    }
    const ids = shuffle(await queryBlockIds(configId));
    if (ids.length === 0) {
      await saveTrips(pluginName$2);
      handleEmptyResult(config.name);
      return;
    }
    trip = { mode: "shuffle", startedAt: now, endsAt: now + ttlMs, ids, pos: 0 };
    trips2[configId] = trip;
    orca.notify(
      "info",
      `开启「${config.name}」漫步之旅：共 ${ids.length} 项，有效期至 ${new Date(trip.endsAt).toLocaleString()}`,
      { title: "超级漫步" }
    );
  }
  const target = trip.ids[trip.pos];
  trip.pos++;
  await saveTrips(pluginName$2);
  jumpToBlock(target);
  if (trip.pos >= trip.ids.length) {
    orca.notify(
      "info",
      `「${config.name}」漫步清单已全部访问，下次将开启新的漫步之旅`,
      { title: "超级漫步" }
    );
  }
}
async function endAllTrips() {
  stopAutoWalk(true);
  const count = Object.keys(getTrips()).length;
  setTrips({});
  await saveTrips(pluginName$2);
  orca.notify("success", `已结束所有漫步之旅（共 ${count} 个）`, {
    title: "超级漫步"
  });
}
let autoTimer = null;
function isAutoWalking() {
  return autoTimer != null;
}
async function toggleAutoWalk() {
  if (isAutoWalking()) {
    stopAutoWalk();
  } else {
    await startAutoWalk();
  }
}
async function startAutoWalk() {
  if (autoTimer != null) {
    orca.notify("info", "自动漫步已在进行中", { title: "超级漫步" });
    return;
  }
  let configId = getLastActiveId();
  if (configId == null || getWalkConfigs()[configId] == null) {
    configId = null;
    let latest = -1;
    for (const [id, trip] of Object.entries(getTrips())) {
      if (getWalkConfigs()[id] != null && trip.startedAt > latest) {
        latest = trip.startedAt;
        configId = id;
      }
    }
  }
  if (configId == null) {
    orca.notify("warn", "没有最近活跃的漫步之旅，请先漫步一次", {
      title: "超级漫步"
    });
    return;
  }
  const name = getWalkConfigs()[configId]?.name ?? configId;
  const intervalSec = getConfig(pluginName$2).autoWalkInterval;
  orca.notify(
    "info",
    `已开启「${name}」自动漫步，每 ${intervalSec} 秒跳转一次`,
    { title: "超级漫步" }
  );
  const target = configId;
  await walk(target);
  autoTimer = window.setInterval(() => {
    walk(target).catch(
      (err) => console.error("[super-walker] 自动漫步失败:", err)
    );
  }, intervalSec * 1e3);
}
function stopAutoWalk(silent = false) {
  if (autoTimer == null) {
    if (!silent) {
      orca.notify("info", "当前没有进行中的自动漫步", { title: "超级漫步" });
    }
    return;
  }
  window.clearInterval(autoTimer);
  autoTimer = null;
  if (!silent) {
    orca.notify("success", "已关闭自动漫步", { title: "超级漫步" });
  }
}
let pluginName$1 = "";
function initWalkCommands(name) {
  pluginName$1 = name;
}
function walkCommandId(blockId) {
  return `${pluginName$1}.walk.${blockId}`;
}
function registerWalkCommand(blockId, name) {
  const id = walkCommandId(blockId);
  if (orca.state.commands[id] == null) {
    orca.commands.registerCommand(
      id,
      () => walk(String(blockId)),
      `超级漫步: 漫步「${name}」`
    );
  }
}
async function unregisterWalkCommand(blockId, clearShortcut) {
  const id = walkCommandId(blockId);
  if (clearShortcut) {
    try {
      await orca.shortcuts.assign("", id);
    } catch (err) {
      console.warn("[super-walker] 清除快捷键绑定失败:", err);
    }
  }
  if (orca.state.commands[id] != null) {
    orca.commands.unregisterCommand(id);
  }
}
async function cleanupStaleShortcuts(keepIds) {
  if (pluginName$1 === "") return 0;
  const prefix = `${pluginName$1}.`;
  let cleaned = 0;
  for (const [key, value] of Object.entries(orca.state.shortcuts)) {
    const commandId = key.startsWith(prefix) ? key : typeof value === "string" && value.startsWith(prefix) ? value : null;
    if (commandId == null) continue;
    if (keepIds?.has(commandId)) continue;
    if (orca.state.commands[commandId] != null) continue;
    try {
      await orca.shortcuts.assign("", commandId);
      cleaned++;
    } catch (err) {
      console.warn("[super-walker] 清理无效快捷键失败:", commandId, err);
    }
  }
  if (cleaned > 0) {
    console.warn(`[super-walker] 已清理 ${cleaned} 条无效的快捷键绑定`);
  }
  return cleaned;
}
async function resolveTagBlockId(tagName) {
  try {
    const raw = await orca.invokeBackend("get-blockid-by-alias", tagName);
    return normalizeDbId(raw);
  } catch (err) {
    console.warn("[super-walker] 查询标签块失败:", err);
    return null;
  }
}
async function ensureTagExists(pluginName2) {
  const { tagName } = getConfig(pluginName2);
  let tagId = await resolveTagBlockId(tagName);
  if (tagId == null) {
    try {
      const newId = await orca.commands.invokeEditorCommand(
        "core.editor.insertBlock",
        null,
        null,
        null,
        [{ t: "t", v: tagName }]
      );
      tagId = normalizeDbId(newId);
      if (tagId == null) {
        console.warn("[super-walker] 创建标签块失败: 未返回块 ID");
        return null;
      }
      await orca.commands.invokeEditorCommand(
        "core.editor.createAlias",
        null,
        tagName,
        tagId
      );
      try {
        await orca.commands.invokeEditorCommand(
          "core.editor.setProperties",
          null,
          [tagId],
          [{ name: "_icon", type: 1, value: "ti ti-walk" }]
        );
      } catch (err) {
        console.warn("[super-walker] 设置标签图标失败:", err);
      }
      orca.notify("success", `已自动创建标签「${tagName}」`, {
        title: "超级漫步"
      });
    } catch (err) {
      console.error("[super-walker] 创建标签失败:", err);
      orca.notify("error", `创建标签「${tagName}」失败`, {
        title: "超级漫步"
      });
      return null;
    }
  }
  try {
    const block = await getBlock(tagId);
    const modeTypeArgs = {
      subType: "single",
      choices: [MODE_LABEL_RANDOM, MODE_LABEL_SHUFFLE],
      defaultEnabled: true,
      default: MODE_LABEL_RANDOM
    };
    const defs = [];
    for (const name of [NAME_PROPERTY, TTL_PROPERTY]) {
      if (!block?.properties?.some((p) => p.name === name)) {
        defs.push({ name, type: 1 });
      }
    }
    const modeProp = block?.properties?.find((p) => p.name === MODE_PROPERTY);
    if (modeProp == null || modeProp.type !== 6) {
      defs.push({ name: MODE_PROPERTY, type: 6, typeArgs: modeTypeArgs });
    }
    if (defs.length > 0) {
      await orca.commands.invokeEditorCommand(
        "core.editor.setProperties",
        null,
        [tagId],
        defs
      );
    }
  } catch (err) {
    console.warn("[super-walker] 设置标签属性失败:", err);
  }
  return tagId;
}
const SUMMARY_TITLE = "配置汇总";
const TIPS_TITLE = "功能和技巧";
const TIME_PREFIX = "更新时间：";
const TABLE_REPR = { type: "table2", hal: {}, val: {}, sp: {} };
const HEADING3_REPR = { type: "heading", level: 3 };
const REF_TYPE_INLINE = 1;
function text(v) {
  return [{ t: "t", v }];
}
async function insert(refBlockId, content, repr) {
  const refBlock = await getBlock(refBlockId);
  if (refBlock == null) return null;
  const raw = await orca.commands.invokeEditorCommand(
    "core.editor.insertBlock",
    null,
    refBlock,
    "lastChild",
    content ?? null,
    repr ?? void 0
  );
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}
async function setContent(blockId, content) {
  await orca.commands.invokeEditorCommand(
    "core.editor.setBlocksContent",
    null,
    [{ id: Number(blockId), content }],
    false
  );
}
async function addColumn(tableId, cells) {
  const contentIds = [];
  const columnId = await insert(tableId);
  if (columnId == null) return cells.map(() => null);
  for (const cell of cells) {
    const cellId = await insert(columnId);
    if (cellId == null) {
      contentIds.push(null);
      continue;
    }
    contentIds.push(await insert(cellId, cell));
  }
  return contentIds;
}
async function linkContentToBlock(contentId, targetId, alias) {
  const target = Number(targetId);
  if (!Number.isFinite(target)) return;
  await ensureBlocksInState([target]);
  const refId = await orca.commands.invokeEditorCommand(
    "core.editor.createRef",
    null,
    contentId,
    target,
    REF_TYPE_INLINE,
    alias != null && alias !== "" ? alias : void 0
  );
  if (refId == null) return;
  await setContent(contentId, [{ t: "r", v: refId }]);
}
function shortcutOf(commandId) {
  const direct = orca.state.shortcuts[commandId];
  if (typeof direct === "string" && direct !== "") return direct;
  for (const [key, value] of Object.entries(orca.state.shortcuts)) {
    if (value === commandId && key !== "") return key;
  }
  return null;
}
function walkShortcutOf(blockId) {
  return shortcutOf(walkCommandId(blockId));
}
async function preloadDescendants(rootId, depth = 3) {
  let level = [Number(rootId)];
  for (let d = 0; d < depth; d++) {
    const next = [];
    for (const id of level) {
      const block = await getBlock(id);
      if (block == null || !Array.isArray(block.children)) continue;
      next.push(...block.children.map(Number).filter(Number.isFinite));
    }
    if (next.length === 0) return;
    await ensureBlocksInState(next);
    level = next;
  }
}
async function findChild(parentId, match) {
  const parent = await getBlock(parentId);
  if (parent == null || !Array.isArray(parent.children)) return null;
  for (const childId of parent.children) {
    const child = await getBlock(childId);
    if (child != null && match(child)) return Number(child.id);
  }
  return null;
}
function isSummaryHeading(block) {
  const repr = getRepr(block);
  return repr?.type === "heading" && (block.text ?? "").trim() === SUMMARY_TITLE;
}
function isTipsHeading(block) {
  const repr = getRepr(block);
  return repr?.type === "heading" && (block.text ?? "").trim() === TIPS_TITLE;
}
async function findSummaryBlocks(pluginName2, tagId) {
  const ids = await loadSummaryBlockIds(pluginName2);
  const headingBlock = await getBlock(ids.heading);
  let heading = headingBlock != null && Number(headingBlock.parent) === Number(tagId) ? ids.heading : null;
  if (heading == null) {
    heading = await findChild(tagId, isSummaryHeading);
  }
  let time = null;
  let table = null;
  if (heading != null) {
    const timeBlock = await getBlock(ids.time);
    if (timeBlock != null && Number(timeBlock.parent) === Number(heading)) {
      time = ids.time;
    }
    const tableBlock = await getBlock(ids.table);
    if (tableBlock != null && Number(tableBlock.parent) === Number(heading)) {
      table = ids.table;
    }
    if (time == null) {
      time = await findChild(
        heading,
        (b) => (b.text ?? "").includes(TIME_PREFIX)
      );
    }
    if (table == null) {
      table = await findChild(heading, (b) => getRepr(b)?.type === "table2");
    }
  }
  const tipsBlock = await getBlock(ids.tips);
  let tips = tipsBlock != null && Number(tipsBlock.parent) === Number(tagId) ? ids.tips : null;
  if (tips == null) {
    tips = await findChild(tagId, isTipsHeading);
  }
  return { heading, time, table, tips };
}
async function discardStaleSummaryBlocks(pluginName2, tagId) {
  const ids = await loadSummaryBlockIds(pluginName2);
  let stale = false;
  const headingBlock = await getBlock(ids.heading);
  if (headingBlock != null) {
    stale = Number(headingBlock.parent) !== Number(tagId);
  } else {
    for (const id of [ids.time, ids.table]) {
      const block = await getBlock(id);
      if (block == null) continue;
      const parent = await getBlock(block.parent ?? null);
      if (parent == null || Number(parent.parent) !== Number(tagId)) {
        stale = true;
        break;
      }
    }
  }
  if (!stale) {
    const tipsBlock = await getBlock(ids.tips);
    if (tipsBlock != null && Number(tipsBlock.parent) !== Number(tagId)) {
      stale = true;
    }
  }
  if (!stale) return false;
  for (const id of [ids.heading, ids.tips, ids.time, ids.table]) {
    if (id == null) continue;
    if (await getBlock(id) == null) continue;
    try {
      await preloadDescendants(id);
      await orca.commands.invokeEditorCommand(
        "core.editor.deleteBlocks",
        null,
        [Number(id)]
      );
    } catch (err) {
      console.warn("[super-walker] 删除旧汇总块失败:", err);
    }
  }
  await saveSummaryBlockIds(pluginName2, {
    heading: null,
    time: null,
    table: null,
    tips: null
  });
  return true;
}
async function ensureSummaryBlocks(pluginName2, tagId) {
  const found = await findSummaryBlocks(pluginName2, tagId);
  let { heading, time, table, tips } = found;
  if (heading == null) {
    heading = await insert(tagId, text(SUMMARY_TITLE), HEADING3_REPR);
    if (heading == null) return null;
    time = null;
    table = null;
  }
  if (time == null) {
    time = await insert(heading, text(TIME_PREFIX));
  }
  if (table == null) {
    table = await insert(heading, void 0, TABLE_REPR);
  }
  if (tips == null) {
    tips = await insert(tagId, text(TIPS_TITLE), HEADING3_REPR);
  }
  const ids = { heading, time, table, tips };
  await saveSummaryBlockIds(pluginName2, ids);
  return ids;
}
async function clearTable(tableId) {
  const table = await getBlock(tableId);
  if (table == null || !Array.isArray(table.children)) return;
  const columns = table.children.map((id) => Number(id)).filter(Number.isFinite);
  if (columns.length === 0) return;
  await preloadDescendants(tableId);
  await orca.commands.invokeEditorCommand(
    "core.editor.deleteBlocks",
    null,
    columns
  );
}
function statusText(entry) {
  if (!entry.valid) {
    return entry.reason != null && entry.reason !== "" ? `无效：${entry.reason}` : "无效";
  }
  return "有效";
}
function tripDeadlineText(entry) {
  if (!entry.valid) return "";
  if (entry.modeLabel === MODE_LABEL_RANDOM) return "";
  const trip = activeTripOf(entry.blockId);
  if (trip == null) return "";
  return new Date(trip.endsAt).toLocaleString();
}
function ttlText(entry) {
  if (entry.ttl === "") return "—";
  if (entry.modeLabel === MODE_LABEL_RANDOM) return `${entry.ttl}（无效）`;
  return entry.ttl;
}
async function writeSummary(pluginName2, tagId, entries) {
  const ids = await ensureSummaryBlocks(pluginName2, tagId);
  if (ids == null || ids.table == null) {
    throw new Error("创建汇总块失败");
  }
  if (ids.time != null) {
    await setContent(
      ids.time,
      text(`${TIME_PREFIX}${(/* @__PURE__ */ new Date()).toLocaleString()}`)
    );
  }
  await clearTable(ids.table);
  const nameColumnIds = await addColumn(ids.table, [
    text("名称"),
    ...entries.map(
      (e) => text(e.name !== "" ? e.name : `（块 ${e.blockId}）`)
    )
  ]);
  await addColumn(ids.table, [
    text("类型"),
    ...entries.map((e) => text(e.modeLabel !== "" ? e.modeLabel : "—"))
  ]);
  await addColumn(ids.table, [
    text("有效期"),
    ...entries.map((e) => text(ttlText(e)))
  ]);
  await addColumn(ids.table, [
    text("快捷键"),
    ...entries.map((e) => {
      if (!e.valid) return text("—");
      return text(walkShortcutOf(e.blockId) ?? "未绑定");
    })
  ]);
  await addColumn(ids.table, [
    text("当前漫步截止日期"),
    ...entries.map((e) => text(tripDeadlineText(e)))
  ]);
  await addColumn(ids.table, [
    text("是否有效"),
    ...entries.map((e) => text(statusText(e)))
  ]);
  for (let i = 0; i < entries.length; i++) {
    const contentId = nameColumnIds[i + 1];
    if (contentId == null) continue;
    try {
      await linkContentToBlock(contentId, entries[i].blockId, entries[i].name);
    } catch (err) {
      console.warn("[super-walker] 生成引用链接失败:", err);
    }
  }
  if (ids.tips != null) {
    try {
      await writeTips(pluginName2, ids.tips);
    } catch (err) {
      console.warn("[super-walker] 生成功能和技巧失败:", err);
    }
  }
}
function commandShortcutText(pluginName2) {
  const commands = [
    [`${pluginName2}.sync`, "更新超级漫步配置"],
    [`${pluginName2}.endAllTrips`, "结束所有的漫步之旅"],
    [`${pluginName2}.toggleAutoWalk`, "开启或关闭自动漫步最近之旅"]
  ];
  return commands.map(([id, name]) => `「${name}」（${shortcutOf(id) ?? "未绑定"}）`).join("、");
}
async function writeTips(pluginName2, tipsId) {
  const { tagName } = getConfig(pluginName2);
  const lines = [
    `1. 概念介绍：超级漫步把打了「${tagName}」标签的查询块变成可漫步的目标清单，每次漫步从查询结果中跳转一条。类型分两种：「${MODE_LABEL_RANDOM}」每次重新执行查询并随机跳一条；「${MODE_LABEL_SHUFFLE}」把结果打乱成清单后按顺序依次访问，直到全部访问完或超过有效期。从开启到结束的一轮称为一次「漫步之旅」。`,
    `2. 打标签流程：给查询块打上「${tagName}」标签，并在标签属性中填写「${NAME_PROPERTY}」（必填且不可重复）与「${MODE_PROPERTY}」（${MODE_LABEL_RANDOM}/${MODE_LABEL_SHUFFLE}）；${MODE_LABEL_SHUFFLE}类型还必须填「${TTL_PROPERTY}」，格式为正整数加单位，单位仅支持 m（分钟）/ h（小时）/ d（天），如 30m / 20h / 1d，不能含小数、空格或其他字符；${MODE_LABEL_RANDOM}类型每次都拉取最新查询结果，没有有效期概念也不生成漫步之旅清单，填写的有效期不生效。只有查询块才会被收录。`,
    `3. 同步配置：点击顶栏的漫步按钮（或执行「更新超级漫步配置」命令）扫描标签，生成漫步命令并更新本页汇总；配置无变动时会自动跳过。也可在插件设置中开启「启动时自动扫描」。`,
    `4. 漫步手动开启、关闭：鼠标悬停顶栏漫步按钮 1 秒弹出菜单，菜单项会按类型区分：${MODE_LABEL_RANDOM}类型显示「随机漫步 xx」（每次重新随机跳一条）；${MODE_LABEL_SHUFFLE}类型未开启时显示「开启乱序漫步 xx」、进行中显示「继续乱序漫步 xx」。也可给每条漫步的「漫步「xx」」命令绑定快捷键后一键漫步；菜单底部的「结束所有的漫步之旅」可随时关闭全部之旅。另有自动漫步：按设置的间隔秒数对最近活跃的之旅自动连续跳转（乱序之旅查询结果为空时自动结束）。`,
    `5. 所有快捷键：全局命令——${commandShortcutText(pluginName2)}；各漫步配置专属命令的绑定情况见上方汇总表格的「快捷键」列，均可在 设置 → 快捷键 中搜索「超级漫步」修改。`
  ];
  const tipsBlock = await getBlock(tipsId);
  if (tipsBlock == null) return;
  const children = (tipsBlock.children ?? []).map((id) => Number(id)).filter(Number.isFinite);
  if (children.length > 0) {
    await preloadDescendants(tipsId);
    await orca.commands.invokeEditorCommand(
      "core.editor.deleteBlocks",
      null,
      children
    );
  }
  for (const line of lines) {
    await insert(tipsId, text(line));
  }
}
const conflicts = /* @__PURE__ */ new Map();
function conflictReason(blockId) {
  if (!conflicts.has(blockId)) return null;
  if (shortcutOf(walkCommandId(blockId)) != null) {
    conflicts.delete(blockId);
    return null;
  }
  return conflicts.get(blockId) ?? null;
}
async function cellContentBlock(columnId, index) {
  const column = await getBlock(columnId);
  const cellId = column?.children?.[index];
  if (cellId == null) return null;
  const cell = await getBlock(Number(cellId));
  const contentId = cell?.children?.[0];
  if (contentId == null) return null;
  return await getBlock(Number(contentId));
}
function refTargetOf(content) {
  if (content == null) return null;
  const frag = content.content?.find((f) => f.t === "r");
  if (frag == null) return null;
  const ref = content.refs?.find((r) => Number(r.id) === Number(frag.v));
  const to = ref?.to ?? content.refs?.[0]?.to;
  const n = Number(to);
  return Number.isFinite(n) ? n : null;
}
function cellText(raw) {
  const t = raw.trim();
  if (t === "" || t === "未绑定" || t === "—" || t === "-") return "";
  return t;
}
async function parseSummaryTable(tableId) {
  const table = await getBlock(tableId);
  const columns = table?.children?.map((id) => Number(id)) ?? [];
  if (columns.length < 4) return [];
  const nameColBlock = await getBlock(columns[0]);
  const rowCount = (nameColBlock?.children?.length ?? 1) - 1;
  const rows = [];
  for (let i = 1; i <= rowCount; i++) {
    const nameContent = await cellContentBlock(columns[0], i);
    const target = refTargetOf(nameContent);
    if (target == null) continue;
    const modeLabel = cellText(
      (await cellContentBlock(columns[1], i))?.text ?? ""
    );
    const ttl = cellText((await cellContentBlock(columns[2], i))?.text ?? "");
    const shortcut = cellText(
      (await cellContentBlock(columns[3], i))?.text ?? ""
    );
    rows.push({
      blockId: String(target),
      name: (nameContent?.text ?? "").trim(),
      modeLabel,
      ttl,
      shortcut: shortcut === "" ? null : shortcut
    });
  }
  return rows;
}
function occupiedBy(shortcut, selfCommandId) {
  for (const [command, bound] of Object.entries(orca.state.shortcuts)) {
    if (command === selfCommandId) continue;
    if (bound === shortcut) return command;
    if (command === shortcut && bound != null && bound !== selfCommandId) {
      return bound;
    }
  }
  return null;
}
async function restoreFromSummary(pluginName2) {
  const { tagName } = getConfig(pluginName2);
  const tagId = await resolveTagBlockId(tagName);
  if (tagId == null) return false;
  const { table } = await findSummaryBlocks(pluginName2, tagId);
  if (table == null) return false;
  let rows;
  try {
    rows = await parseSummaryTable(table);
  } catch (err) {
    console.warn("[super-walker] 解析汇总表格失败:", err);
    return false;
  }
  if (rows.length === 0) return false;
  const restored = {};
  let bound = 0;
  for (const row of rows) {
    const target = await getBlock(Number(row.blockId));
    if (target == null) continue;
    const name = row.name !== "" ? row.name : `块 ${row.blockId}`;
    registerWalkCommand(row.blockId, name);
    restored[row.blockId] = {
      name,
      mode: row.modeLabel === MODE_LABEL_RANDOM ? "random" : "shuffle",
      ttl: row.ttl
    };
    if (row.shortcut == null) continue;
    const commandId = walkCommandId(row.blockId);
    if (shortcutOf(commandId) != null) continue;
    const holder = occupiedBy(row.shortcut, commandId);
    if (holder != null) {
      conflicts.set(row.blockId, "快捷键冲突");
      console.warn(
        `[super-walker] 快捷键 ${row.shortcut} 已被 ${holder} 占用，跳过恢复`
      );
      continue;
    }
    try {
      await orca.shortcuts.assign(row.shortcut, commandId);
      bound++;
    } catch (err) {
      console.warn(`[super-walker] 恢复快捷键 ${row.shortcut} 失败:`, err);
    }
  }
  if (Object.keys(restored).length > 0) {
    setWalkConfigs(restored);
    await saveWalkConfigs(pluginName2);
  }
  const conflicted = conflicts.size > 0;
  orca.notify(
    conflicted ? "warn" : "success",
    `已从汇总信息恢复 ${Object.keys(restored).length} 项配置、${bound} 个快捷键` + (conflicted ? `，${conflicts.size} 项快捷键冲突` : ""),
    { title: "超级漫步" }
  );
  return conflicted;
}
let syncing = false;
async function syncWalks(pluginName2, quiet = false) {
  if (syncing) return;
  syncing = true;
  try {
    await doSync(pluginName2, quiet);
  } finally {
    syncing = false;
  }
}
function extractProp(block, tagId, propName) {
  try {
    const ref = block.refs.find(
      (r) => Number(r.to) === Number(tagId) && Array.isArray(r.data)
    );
    if (ref?.data != null) {
      for (const prop of ref.data) {
        if (prop != null && typeof prop === "object" && prop.name === propName) {
          const v = prop.value;
          if (typeof v === "string") return v.trim();
          if (Array.isArray(v)) return v.map(String).join("").trim();
          if (v != null) return String(v).trim();
        }
      }
    }
  } catch (err) {
    console.warn(`[super-walker] 读取「${propName}」属性失败:`, err);
  }
  return "";
}
function parseMode(label) {
  if (label === MODE_LABEL_SHUFFLE) return "shuffle";
  if (label === MODE_LABEL_RANDOM) return "random";
  return null;
}
function scanBlock(block, tagId, useIdFallback, seenNames) {
  const blockId = String(block.id);
  let name = extractProp(block, tagId, NAME_PROPERTY);
  if (name === "" && useIdFallback) {
    name = `块${blockId}`;
  }
  const modeLabel = extractProp(block, tagId, MODE_PROPERTY);
  const ttl = extractProp(block, tagId, TTL_PROPERTY);
  const mode = parseMode(modeLabel);
  const base = { blockId, name, modeLabel, ttl };
  if (name === "" || modeLabel === "" || mode === "shuffle" && ttl === "") {
    return { ...base, mode: null, valid: false, reason: "标签属性有空" };
  }
  if (mode == null) {
    return {
      ...base,
      mode: null,
      valid: false,
      reason: `类型须为${MODE_LABEL_SHUFFLE}或${MODE_LABEL_RANDOM}`
    };
  }
  if (mode === "shuffle" && parseTtlMs(ttl) == null) {
    return {
      ...base,
      mode: null,
      valid: false,
      reason: "有效期需为正整数加单位 m/h/d"
    };
  }
  if (seenNames.has(name)) {
    return { ...base, mode: null, valid: false, reason: "名称重复" };
  }
  const conflict = conflictReason(blockId);
  if (conflict != null) {
    return { ...base, mode: null, valid: false, reason: conflict };
  }
  seenNames.set(name, blockId);
  return { ...base, mode, valid: true };
}
async function doSync(pluginName2, quiet) {
  const config = getConfig(pluginName2);
  const tagId = await ensureTagExists(pluginName2);
  if (tagId == null) {
    orca.notify("error", `标签「${config.tagName}」不可用，同步中止`, {
      title: "超级漫步"
    });
    return;
  }
  const lastTagId = await loadLastTagId(pluginName2);
  let tagChanged = lastTagId != null && Number(lastTagId) !== Number(tagId);
  try {
    const discarded = await discardStaleSummaryBlocks(pluginName2, tagId);
    tagChanged = tagChanged || discarded;
  } catch (err) {
    console.warn("[super-walker] 清理旧汇总块失败:", err);
  }
  let blocks;
  try {
    const raw = await orca.invokeBackend("get-blocks-with-tags", [
      config.tagName
    ]);
    blocks = Array.isArray(raw) ? raw : [];
  } catch (err) {
    console.error("[super-walker] 扫描标签块失败:", err);
    orca.notify("error", "扫描标签块失败，请查看控制台日志", {
      title: "超级漫步"
    });
    return;
  }
  blocks = blocks.filter((b) => Number(b.id) !== Number(tagId));
  const entries = [];
  const seenNames = /* @__PURE__ */ new Map();
  for (const block of blocks) {
    let entry = scanBlock(block, tagId, config.useIdFallback, seenNames);
    if (entry.valid && !String(getRepr(block)?.type ?? "").includes("query")) {
      entry = { ...entry, mode: null, valid: false, reason: "不是查询块" };
      seenNames.delete(entry.name);
    }
    entries.push(entry);
  }
  const signature = JSON.stringify(
    entries.map((e) => [
      e.blockId,
      e.name,
      e.modeLabel,
      e.ttl,
      e.valid,
      e.reason ?? "",
      walkShortcutOf(e.blockId) ?? "",
      activeTripOf(e.blockId)?.endsAt ?? 0
    ])
  );
  const lastScan = await loadLastScan(pluginName2);
  const keepIds = new Set(entries.map((e) => walkCommandId(e.blockId)));
  if (config.smartSync && lastScan === signature && !tagChanged) {
    await cleanupStaleShortcuts(keepIds);
    if (lastTagId == null) {
      await saveLastTagId(pluginName2, tagId);
    }
    if (!quiet) {
      orca.notify("success", "同步完成：配置无变更", { title: "超级漫步" });
    }
    return;
  }
  const prev = getWalkConfigs();
  const next = {};
  for (const entry of entries) {
    if (!entry.valid || entry.mode == null) continue;
    next[entry.blockId] = {
      name: entry.name,
      mode: entry.mode,
      ttl: entry.ttl
    };
  }
  let added = 0;
  let renamed = 0;
  let removed = 0;
  let tripsChanged = false;
  const trips2 = getTrips();
  for (const [blockId, entry] of Object.entries(next)) {
    const old = prev[blockId];
    if (old == null) {
      registerWalkCommand(blockId, entry.name);
      added++;
    } else if (old.name !== entry.name) {
      await unregisterWalkCommand(blockId, false);
      registerWalkCommand(blockId, entry.name);
      renamed++;
    }
    if (old != null && old.mode !== entry.mode && trips2[blockId] != null) {
      delete trips2[blockId];
      tripsChanged = true;
    }
  }
  for (const blockId of Object.keys(prev)) {
    if (next[blockId] == null) {
      const stillTagged = keepIds.has(walkCommandId(blockId));
      await unregisterWalkCommand(blockId, !stillTagged);
      if (trips2[blockId] != null) {
        delete trips2[blockId];
        tripsChanged = true;
      }
      removed++;
    }
  }
  await cleanupStaleShortcuts(keepIds);
  setWalkConfigs(next);
  await saveWalkConfigs(pluginName2);
  if (tripsChanged) {
    await saveTrips(pluginName2);
  }
  if (config.generateSummary) {
    try {
      await writeSummary(pluginName2, tagId, entries);
    } catch (err) {
      console.error("[super-walker] 生成汇总表格失败:", err);
      orca.notify("warn", `汇总表格生成失败：${errText(err)}`, {
        title: "超级漫步"
      });
    }
  }
  await saveLastScan(pluginName2, signature);
  await saveLastTagId(pluginName2, tagId);
  const invalid = entries.filter((e) => !e.valid).length;
  orca.notify(
    "success",
    `同步完成：共 ${entries.length} 项，有效 ${Object.keys(next).length} 项` + (invalid > 0 ? `，无效 ${invalid} 项` : "") + (added > 0 ? `，新增 ${added}` : "") + (renamed > 0 ? `，改名 ${renamed}` : "") + (removed > 0 ? `，移除 ${removed}` : "") + (tagChanged ? "；检测到标签变更，汇总已迁移到新标签" : ""),
    { title: "超级漫步" }
  );
}
var jsxRuntime = { exports: {} };
const _global_React = React;
var reactJsxRuntime_development = {};
var hasRequiredReactJsxRuntime_development;
function requireReactJsxRuntime_development() {
  if (hasRequiredReactJsxRuntime_development) return reactJsxRuntime_development;
  hasRequiredReactJsxRuntime_development = 1;
  /**
   * @license React
   * react-jsx-runtime.development.js
   *
   * Copyright (c) Facebook, Inc. and its affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   */
  {
    (function() {
      var React2 = _global_React;
      var REACT_ELEMENT_TYPE = Symbol.for("react.element");
      var REACT_PORTAL_TYPE = Symbol.for("react.portal");
      var REACT_FRAGMENT_TYPE = Symbol.for("react.fragment");
      var REACT_STRICT_MODE_TYPE = Symbol.for("react.strict_mode");
      var REACT_PROFILER_TYPE = Symbol.for("react.profiler");
      var REACT_PROVIDER_TYPE = Symbol.for("react.provider");
      var REACT_CONTEXT_TYPE = Symbol.for("react.context");
      var REACT_FORWARD_REF_TYPE = Symbol.for("react.forward_ref");
      var REACT_SUSPENSE_TYPE = Symbol.for("react.suspense");
      var REACT_SUSPENSE_LIST_TYPE = Symbol.for("react.suspense_list");
      var REACT_MEMO_TYPE = Symbol.for("react.memo");
      var REACT_LAZY_TYPE = Symbol.for("react.lazy");
      var REACT_OFFSCREEN_TYPE = Symbol.for("react.offscreen");
      var MAYBE_ITERATOR_SYMBOL = Symbol.iterator;
      var FAUX_ITERATOR_SYMBOL = "@@iterator";
      function getIteratorFn(maybeIterable) {
        if (maybeIterable === null || typeof maybeIterable !== "object") {
          return null;
        }
        var maybeIterator = MAYBE_ITERATOR_SYMBOL && maybeIterable[MAYBE_ITERATOR_SYMBOL] || maybeIterable[FAUX_ITERATOR_SYMBOL];
        if (typeof maybeIterator === "function") {
          return maybeIterator;
        }
        return null;
      }
      var ReactSharedInternals = React2.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
      function error(format) {
        {
          {
            for (var _len2 = arguments.length, args = new Array(_len2 > 1 ? _len2 - 1 : 0), _key2 = 1; _key2 < _len2; _key2++) {
              args[_key2 - 1] = arguments[_key2];
            }
            printWarning("error", format, args);
          }
        }
      }
      function printWarning(level, format, args) {
        {
          var ReactDebugCurrentFrame2 = ReactSharedInternals.ReactDebugCurrentFrame;
          var stack = ReactDebugCurrentFrame2.getStackAddendum();
          if (stack !== "") {
            format += "%s";
            args = args.concat([stack]);
          }
          var argsWithFormat = args.map(function(item) {
            return String(item);
          });
          argsWithFormat.unshift("Warning: " + format);
          Function.prototype.apply.call(console[level], console, argsWithFormat);
        }
      }
      var enableScopeAPI = false;
      var enableCacheElement = false;
      var enableTransitionTracing = false;
      var enableLegacyHidden = false;
      var enableDebugTracing = false;
      var REACT_MODULE_REFERENCE;
      {
        REACT_MODULE_REFERENCE = Symbol.for("react.module.reference");
      }
      function isValidElementType(type) {
        if (typeof type === "string" || typeof type === "function") {
          return true;
        }
        if (type === REACT_FRAGMENT_TYPE || type === REACT_PROFILER_TYPE || enableDebugTracing || type === REACT_STRICT_MODE_TYPE || type === REACT_SUSPENSE_TYPE || type === REACT_SUSPENSE_LIST_TYPE || enableLegacyHidden || type === REACT_OFFSCREEN_TYPE || enableScopeAPI || enableCacheElement || enableTransitionTracing) {
          return true;
        }
        if (typeof type === "object" && type !== null) {
          if (type.$$typeof === REACT_LAZY_TYPE || type.$$typeof === REACT_MEMO_TYPE || type.$$typeof === REACT_PROVIDER_TYPE || type.$$typeof === REACT_CONTEXT_TYPE || type.$$typeof === REACT_FORWARD_REF_TYPE || // This needs to include all possible module reference object
          // types supported by any Flight configuration anywhere since
          // we don't know which Flight build this will end up being used
          // with.
          type.$$typeof === REACT_MODULE_REFERENCE || type.getModuleId !== void 0) {
            return true;
          }
        }
        return false;
      }
      function getWrappedName(outerType, innerType, wrapperName) {
        var displayName = outerType.displayName;
        if (displayName) {
          return displayName;
        }
        var functionName = innerType.displayName || innerType.name || "";
        return functionName !== "" ? wrapperName + "(" + functionName + ")" : wrapperName;
      }
      function getContextName(type) {
        return type.displayName || "Context";
      }
      function getComponentNameFromType(type) {
        if (type == null) {
          return null;
        }
        {
          if (typeof type.tag === "number") {
            error("Received an unexpected object in getComponentNameFromType(). This is likely a bug in React. Please file an issue.");
          }
        }
        if (typeof type === "function") {
          return type.displayName || type.name || null;
        }
        if (typeof type === "string") {
          return type;
        }
        switch (type) {
          case REACT_FRAGMENT_TYPE:
            return "Fragment";
          case REACT_PORTAL_TYPE:
            return "Portal";
          case REACT_PROFILER_TYPE:
            return "Profiler";
          case REACT_STRICT_MODE_TYPE:
            return "StrictMode";
          case REACT_SUSPENSE_TYPE:
            return "Suspense";
          case REACT_SUSPENSE_LIST_TYPE:
            return "SuspenseList";
        }
        if (typeof type === "object") {
          switch (type.$$typeof) {
            case REACT_CONTEXT_TYPE:
              var context = type;
              return getContextName(context) + ".Consumer";
            case REACT_PROVIDER_TYPE:
              var provider = type;
              return getContextName(provider._context) + ".Provider";
            case REACT_FORWARD_REF_TYPE:
              return getWrappedName(type, type.render, "ForwardRef");
            case REACT_MEMO_TYPE:
              var outerName = type.displayName || null;
              if (outerName !== null) {
                return outerName;
              }
              return getComponentNameFromType(type.type) || "Memo";
            case REACT_LAZY_TYPE: {
              var lazyComponent = type;
              var payload = lazyComponent._payload;
              var init = lazyComponent._init;
              try {
                return getComponentNameFromType(init(payload));
              } catch (x) {
                return null;
              }
            }
          }
        }
        return null;
      }
      var assign = Object.assign;
      var disabledDepth = 0;
      var prevLog;
      var prevInfo;
      var prevWarn;
      var prevError;
      var prevGroup;
      var prevGroupCollapsed;
      var prevGroupEnd;
      function disabledLog() {
      }
      disabledLog.__reactDisabledLog = true;
      function disableLogs() {
        {
          if (disabledDepth === 0) {
            prevLog = console.log;
            prevInfo = console.info;
            prevWarn = console.warn;
            prevError = console.error;
            prevGroup = console.group;
            prevGroupCollapsed = console.groupCollapsed;
            prevGroupEnd = console.groupEnd;
            var props = {
              configurable: true,
              enumerable: true,
              value: disabledLog,
              writable: true
            };
            Object.defineProperties(console, {
              info: props,
              log: props,
              warn: props,
              error: props,
              group: props,
              groupCollapsed: props,
              groupEnd: props
            });
          }
          disabledDepth++;
        }
      }
      function reenableLogs() {
        {
          disabledDepth--;
          if (disabledDepth === 0) {
            var props = {
              configurable: true,
              enumerable: true,
              writable: true
            };
            Object.defineProperties(console, {
              log: assign({}, props, {
                value: prevLog
              }),
              info: assign({}, props, {
                value: prevInfo
              }),
              warn: assign({}, props, {
                value: prevWarn
              }),
              error: assign({}, props, {
                value: prevError
              }),
              group: assign({}, props, {
                value: prevGroup
              }),
              groupCollapsed: assign({}, props, {
                value: prevGroupCollapsed
              }),
              groupEnd: assign({}, props, {
                value: prevGroupEnd
              })
            });
          }
          if (disabledDepth < 0) {
            error("disabledDepth fell below zero. This is a bug in React. Please file an issue.");
          }
        }
      }
      var ReactCurrentDispatcher = ReactSharedInternals.ReactCurrentDispatcher;
      var prefix;
      function describeBuiltInComponentFrame(name, source, ownerFn) {
        {
          if (prefix === void 0) {
            try {
              throw Error();
            } catch (x) {
              var match = x.stack.trim().match(/\n( *(at )?)/);
              prefix = match && match[1] || "";
            }
          }
          return "\n" + prefix + name;
        }
      }
      var reentry = false;
      var componentFrameCache;
      {
        var PossiblyWeakMap = typeof WeakMap === "function" ? WeakMap : Map;
        componentFrameCache = new PossiblyWeakMap();
      }
      function describeNativeComponentFrame(fn, construct) {
        if (!fn || reentry) {
          return "";
        }
        {
          var frame = componentFrameCache.get(fn);
          if (frame !== void 0) {
            return frame;
          }
        }
        var control;
        reentry = true;
        var previousPrepareStackTrace = Error.prepareStackTrace;
        Error.prepareStackTrace = void 0;
        var previousDispatcher;
        {
          previousDispatcher = ReactCurrentDispatcher.current;
          ReactCurrentDispatcher.current = null;
          disableLogs();
        }
        try {
          if (construct) {
            var Fake = function() {
              throw Error();
            };
            Object.defineProperty(Fake.prototype, "props", {
              set: function() {
                throw Error();
              }
            });
            if (typeof Reflect === "object" && Reflect.construct) {
              try {
                Reflect.construct(Fake, []);
              } catch (x) {
                control = x;
              }
              Reflect.construct(fn, [], Fake);
            } else {
              try {
                Fake.call();
              } catch (x) {
                control = x;
              }
              fn.call(Fake.prototype);
            }
          } else {
            try {
              throw Error();
            } catch (x) {
              control = x;
            }
            fn();
          }
        } catch (sample) {
          if (sample && control && typeof sample.stack === "string") {
            var sampleLines = sample.stack.split("\n");
            var controlLines = control.stack.split("\n");
            var s = sampleLines.length - 1;
            var c = controlLines.length - 1;
            while (s >= 1 && c >= 0 && sampleLines[s] !== controlLines[c]) {
              c--;
            }
            for (; s >= 1 && c >= 0; s--, c--) {
              if (sampleLines[s] !== controlLines[c]) {
                if (s !== 1 || c !== 1) {
                  do {
                    s--;
                    c--;
                    if (c < 0 || sampleLines[s] !== controlLines[c]) {
                      var _frame = "\n" + sampleLines[s].replace(" at new ", " at ");
                      if (fn.displayName && _frame.includes("<anonymous>")) {
                        _frame = _frame.replace("<anonymous>", fn.displayName);
                      }
                      {
                        if (typeof fn === "function") {
                          componentFrameCache.set(fn, _frame);
                        }
                      }
                      return _frame;
                    }
                  } while (s >= 1 && c >= 0);
                }
                break;
              }
            }
          }
        } finally {
          reentry = false;
          {
            ReactCurrentDispatcher.current = previousDispatcher;
            reenableLogs();
          }
          Error.prepareStackTrace = previousPrepareStackTrace;
        }
        var name = fn ? fn.displayName || fn.name : "";
        var syntheticFrame = name ? describeBuiltInComponentFrame(name) : "";
        {
          if (typeof fn === "function") {
            componentFrameCache.set(fn, syntheticFrame);
          }
        }
        return syntheticFrame;
      }
      function describeFunctionComponentFrame(fn, source, ownerFn) {
        {
          return describeNativeComponentFrame(fn, false);
        }
      }
      function shouldConstruct(Component) {
        var prototype = Component.prototype;
        return !!(prototype && prototype.isReactComponent);
      }
      function describeUnknownElementTypeFrameInDEV(type, source, ownerFn) {
        if (type == null) {
          return "";
        }
        if (typeof type === "function") {
          {
            return describeNativeComponentFrame(type, shouldConstruct(type));
          }
        }
        if (typeof type === "string") {
          return describeBuiltInComponentFrame(type);
        }
        switch (type) {
          case REACT_SUSPENSE_TYPE:
            return describeBuiltInComponentFrame("Suspense");
          case REACT_SUSPENSE_LIST_TYPE:
            return describeBuiltInComponentFrame("SuspenseList");
        }
        if (typeof type === "object") {
          switch (type.$$typeof) {
            case REACT_FORWARD_REF_TYPE:
              return describeFunctionComponentFrame(type.render);
            case REACT_MEMO_TYPE:
              return describeUnknownElementTypeFrameInDEV(type.type, source, ownerFn);
            case REACT_LAZY_TYPE: {
              var lazyComponent = type;
              var payload = lazyComponent._payload;
              var init = lazyComponent._init;
              try {
                return describeUnknownElementTypeFrameInDEV(init(payload), source, ownerFn);
              } catch (x) {
              }
            }
          }
        }
        return "";
      }
      var hasOwnProperty = Object.prototype.hasOwnProperty;
      var loggedTypeFailures = {};
      var ReactDebugCurrentFrame = ReactSharedInternals.ReactDebugCurrentFrame;
      function setCurrentlyValidatingElement(element) {
        {
          if (element) {
            var owner = element._owner;
            var stack = describeUnknownElementTypeFrameInDEV(element.type, element._source, owner ? owner.type : null);
            ReactDebugCurrentFrame.setExtraStackFrame(stack);
          } else {
            ReactDebugCurrentFrame.setExtraStackFrame(null);
          }
        }
      }
      function checkPropTypes(typeSpecs, values, location, componentName, element) {
        {
          var has = Function.call.bind(hasOwnProperty);
          for (var typeSpecName in typeSpecs) {
            if (has(typeSpecs, typeSpecName)) {
              var error$1 = void 0;
              try {
                if (typeof typeSpecs[typeSpecName] !== "function") {
                  var err = Error((componentName || "React class") + ": " + location + " type `" + typeSpecName + "` is invalid; it must be a function, usually from the `prop-types` package, but received `" + typeof typeSpecs[typeSpecName] + "`.This often happens because of typos such as `PropTypes.function` instead of `PropTypes.func`.");
                  err.name = "Invariant Violation";
                  throw err;
                }
                error$1 = typeSpecs[typeSpecName](values, typeSpecName, componentName, location, null, "SECRET_DO_NOT_PASS_THIS_OR_YOU_WILL_BE_FIRED");
              } catch (ex) {
                error$1 = ex;
              }
              if (error$1 && !(error$1 instanceof Error)) {
                setCurrentlyValidatingElement(element);
                error("%s: type specification of %s `%s` is invalid; the type checker function must return `null` or an `Error` but returned a %s. You may have forgotten to pass an argument to the type checker creator (arrayOf, instanceOf, objectOf, oneOf, oneOfType, and shape all require an argument).", componentName || "React class", location, typeSpecName, typeof error$1);
                setCurrentlyValidatingElement(null);
              }
              if (error$1 instanceof Error && !(error$1.message in loggedTypeFailures)) {
                loggedTypeFailures[error$1.message] = true;
                setCurrentlyValidatingElement(element);
                error("Failed %s type: %s", location, error$1.message);
                setCurrentlyValidatingElement(null);
              }
            }
          }
        }
      }
      var isArrayImpl = Array.isArray;
      function isArray(a) {
        return isArrayImpl(a);
      }
      function typeName(value) {
        {
          var hasToStringTag = typeof Symbol === "function" && Symbol.toStringTag;
          var type = hasToStringTag && value[Symbol.toStringTag] || value.constructor.name || "Object";
          return type;
        }
      }
      function willCoercionThrow(value) {
        {
          try {
            testStringCoercion(value);
            return false;
          } catch (e) {
            return true;
          }
        }
      }
      function testStringCoercion(value) {
        return "" + value;
      }
      function checkKeyStringCoercion(value) {
        {
          if (willCoercionThrow(value)) {
            error("The provided key is an unsupported type %s. This value must be coerced to a string before before using it here.", typeName(value));
            return testStringCoercion(value);
          }
        }
      }
      var ReactCurrentOwner = ReactSharedInternals.ReactCurrentOwner;
      var RESERVED_PROPS = {
        key: true,
        ref: true,
        __self: true,
        __source: true
      };
      var specialPropKeyWarningShown;
      var specialPropRefWarningShown;
      function hasValidRef(config) {
        {
          if (hasOwnProperty.call(config, "ref")) {
            var getter = Object.getOwnPropertyDescriptor(config, "ref").get;
            if (getter && getter.isReactWarning) {
              return false;
            }
          }
        }
        return config.ref !== void 0;
      }
      function hasValidKey(config) {
        {
          if (hasOwnProperty.call(config, "key")) {
            var getter = Object.getOwnPropertyDescriptor(config, "key").get;
            if (getter && getter.isReactWarning) {
              return false;
            }
          }
        }
        return config.key !== void 0;
      }
      function warnIfStringRefCannotBeAutoConverted(config, self) {
        {
          if (typeof config.ref === "string" && ReactCurrentOwner.current && self) ;
        }
      }
      function defineKeyPropWarningGetter(props, displayName) {
        {
          var warnAboutAccessingKey = function() {
            if (!specialPropKeyWarningShown) {
              specialPropKeyWarningShown = true;
              error("%s: `key` is not a prop. Trying to access it will result in `undefined` being returned. If you need to access the same value within the child component, you should pass it as a different prop. (https://reactjs.org/link/special-props)", displayName);
            }
          };
          warnAboutAccessingKey.isReactWarning = true;
          Object.defineProperty(props, "key", {
            get: warnAboutAccessingKey,
            configurable: true
          });
        }
      }
      function defineRefPropWarningGetter(props, displayName) {
        {
          var warnAboutAccessingRef = function() {
            if (!specialPropRefWarningShown) {
              specialPropRefWarningShown = true;
              error("%s: `ref` is not a prop. Trying to access it will result in `undefined` being returned. If you need to access the same value within the child component, you should pass it as a different prop. (https://reactjs.org/link/special-props)", displayName);
            }
          };
          warnAboutAccessingRef.isReactWarning = true;
          Object.defineProperty(props, "ref", {
            get: warnAboutAccessingRef,
            configurable: true
          });
        }
      }
      var ReactElement = function(type, key, ref, self, source, owner, props) {
        var element = {
          // This tag allows us to uniquely identify this as a React Element
          $$typeof: REACT_ELEMENT_TYPE,
          // Built-in properties that belong on the element
          type,
          key,
          ref,
          props,
          // Record the component responsible for creating this element.
          _owner: owner
        };
        {
          element._store = {};
          Object.defineProperty(element._store, "validated", {
            configurable: false,
            enumerable: false,
            writable: true,
            value: false
          });
          Object.defineProperty(element, "_self", {
            configurable: false,
            enumerable: false,
            writable: false,
            value: self
          });
          Object.defineProperty(element, "_source", {
            configurable: false,
            enumerable: false,
            writable: false,
            value: source
          });
          if (Object.freeze) {
            Object.freeze(element.props);
            Object.freeze(element);
          }
        }
        return element;
      };
      function jsxDEV(type, config, maybeKey, source, self) {
        {
          var propName;
          var props = {};
          var key = null;
          var ref = null;
          if (maybeKey !== void 0) {
            {
              checkKeyStringCoercion(maybeKey);
            }
            key = "" + maybeKey;
          }
          if (hasValidKey(config)) {
            {
              checkKeyStringCoercion(config.key);
            }
            key = "" + config.key;
          }
          if (hasValidRef(config)) {
            ref = config.ref;
            warnIfStringRefCannotBeAutoConverted(config, self);
          }
          for (propName in config) {
            if (hasOwnProperty.call(config, propName) && !RESERVED_PROPS.hasOwnProperty(propName)) {
              props[propName] = config[propName];
            }
          }
          if (type && type.defaultProps) {
            var defaultProps = type.defaultProps;
            for (propName in defaultProps) {
              if (props[propName] === void 0) {
                props[propName] = defaultProps[propName];
              }
            }
          }
          if (key || ref) {
            var displayName = typeof type === "function" ? type.displayName || type.name || "Unknown" : type;
            if (key) {
              defineKeyPropWarningGetter(props, displayName);
            }
            if (ref) {
              defineRefPropWarningGetter(props, displayName);
            }
          }
          return ReactElement(type, key, ref, self, source, ReactCurrentOwner.current, props);
        }
      }
      var ReactCurrentOwner$1 = ReactSharedInternals.ReactCurrentOwner;
      var ReactDebugCurrentFrame$1 = ReactSharedInternals.ReactDebugCurrentFrame;
      function setCurrentlyValidatingElement$1(element) {
        {
          if (element) {
            var owner = element._owner;
            var stack = describeUnknownElementTypeFrameInDEV(element.type, element._source, owner ? owner.type : null);
            ReactDebugCurrentFrame$1.setExtraStackFrame(stack);
          } else {
            ReactDebugCurrentFrame$1.setExtraStackFrame(null);
          }
        }
      }
      var propTypesMisspellWarningShown;
      {
        propTypesMisspellWarningShown = false;
      }
      function isValidElement(object) {
        {
          return typeof object === "object" && object !== null && object.$$typeof === REACT_ELEMENT_TYPE;
        }
      }
      function getDeclarationErrorAddendum() {
        {
          if (ReactCurrentOwner$1.current) {
            var name = getComponentNameFromType(ReactCurrentOwner$1.current.type);
            if (name) {
              return "\n\nCheck the render method of `" + name + "`.";
            }
          }
          return "";
        }
      }
      function getSourceInfoErrorAddendum(source) {
        {
          return "";
        }
      }
      var ownerHasKeyUseWarning = {};
      function getCurrentComponentErrorInfo(parentType) {
        {
          var info = getDeclarationErrorAddendum();
          if (!info) {
            var parentName = typeof parentType === "string" ? parentType : parentType.displayName || parentType.name;
            if (parentName) {
              info = "\n\nCheck the top-level render call using <" + parentName + ">.";
            }
          }
          return info;
        }
      }
      function validateExplicitKey(element, parentType) {
        {
          if (!element._store || element._store.validated || element.key != null) {
            return;
          }
          element._store.validated = true;
          var currentComponentErrorInfo = getCurrentComponentErrorInfo(parentType);
          if (ownerHasKeyUseWarning[currentComponentErrorInfo]) {
            return;
          }
          ownerHasKeyUseWarning[currentComponentErrorInfo] = true;
          var childOwner = "";
          if (element && element._owner && element._owner !== ReactCurrentOwner$1.current) {
            childOwner = " It was passed a child from " + getComponentNameFromType(element._owner.type) + ".";
          }
          setCurrentlyValidatingElement$1(element);
          error('Each child in a list should have a unique "key" prop.%s%s See https://reactjs.org/link/warning-keys for more information.', currentComponentErrorInfo, childOwner);
          setCurrentlyValidatingElement$1(null);
        }
      }
      function validateChildKeys(node, parentType) {
        {
          if (typeof node !== "object") {
            return;
          }
          if (isArray(node)) {
            for (var i = 0; i < node.length; i++) {
              var child = node[i];
              if (isValidElement(child)) {
                validateExplicitKey(child, parentType);
              }
            }
          } else if (isValidElement(node)) {
            if (node._store) {
              node._store.validated = true;
            }
          } else if (node) {
            var iteratorFn = getIteratorFn(node);
            if (typeof iteratorFn === "function") {
              if (iteratorFn !== node.entries) {
                var iterator = iteratorFn.call(node);
                var step;
                while (!(step = iterator.next()).done) {
                  if (isValidElement(step.value)) {
                    validateExplicitKey(step.value, parentType);
                  }
                }
              }
            }
          }
        }
      }
      function validatePropTypes(element) {
        {
          var type = element.type;
          if (type === null || type === void 0 || typeof type === "string") {
            return;
          }
          var propTypes;
          if (typeof type === "function") {
            propTypes = type.propTypes;
          } else if (typeof type === "object" && (type.$$typeof === REACT_FORWARD_REF_TYPE || // Note: Memo only checks outer props here.
          // Inner props are checked in the reconciler.
          type.$$typeof === REACT_MEMO_TYPE)) {
            propTypes = type.propTypes;
          } else {
            return;
          }
          if (propTypes) {
            var name = getComponentNameFromType(type);
            checkPropTypes(propTypes, element.props, "prop", name, element);
          } else if (type.PropTypes !== void 0 && !propTypesMisspellWarningShown) {
            propTypesMisspellWarningShown = true;
            var _name = getComponentNameFromType(type);
            error("Component %s declared `PropTypes` instead of `propTypes`. Did you misspell the property assignment?", _name || "Unknown");
          }
          if (typeof type.getDefaultProps === "function" && !type.getDefaultProps.isReactClassApproved) {
            error("getDefaultProps is only used on classic React.createClass definitions. Use a static property named `defaultProps` instead.");
          }
        }
      }
      function validateFragmentProps(fragment) {
        {
          var keys = Object.keys(fragment.props);
          for (var i = 0; i < keys.length; i++) {
            var key = keys[i];
            if (key !== "children" && key !== "key") {
              setCurrentlyValidatingElement$1(fragment);
              error("Invalid prop `%s` supplied to `React.Fragment`. React.Fragment can only have `key` and `children` props.", key);
              setCurrentlyValidatingElement$1(null);
              break;
            }
          }
          if (fragment.ref !== null) {
            setCurrentlyValidatingElement$1(fragment);
            error("Invalid attribute `ref` supplied to `React.Fragment`.");
            setCurrentlyValidatingElement$1(null);
          }
        }
      }
      var didWarnAboutKeySpread = {};
      function jsxWithValidation(type, props, key, isStaticChildren, source, self) {
        {
          var validType = isValidElementType(type);
          if (!validType) {
            var info = "";
            if (type === void 0 || typeof type === "object" && type !== null && Object.keys(type).length === 0) {
              info += " You likely forgot to export your component from the file it's defined in, or you might have mixed up default and named imports.";
            }
            var sourceInfo = getSourceInfoErrorAddendum();
            if (sourceInfo) {
              info += sourceInfo;
            } else {
              info += getDeclarationErrorAddendum();
            }
            var typeString;
            if (type === null) {
              typeString = "null";
            } else if (isArray(type)) {
              typeString = "array";
            } else if (type !== void 0 && type.$$typeof === REACT_ELEMENT_TYPE) {
              typeString = "<" + (getComponentNameFromType(type.type) || "Unknown") + " />";
              info = " Did you accidentally export a JSX literal instead of a component?";
            } else {
              typeString = typeof type;
            }
            error("React.jsx: type is invalid -- expected a string (for built-in components) or a class/function (for composite components) but got: %s.%s", typeString, info);
          }
          var element = jsxDEV(type, props, key, source, self);
          if (element == null) {
            return element;
          }
          if (validType) {
            var children = props.children;
            if (children !== void 0) {
              if (isStaticChildren) {
                if (isArray(children)) {
                  for (var i = 0; i < children.length; i++) {
                    validateChildKeys(children[i], type);
                  }
                  if (Object.freeze) {
                    Object.freeze(children);
                  }
                } else {
                  error("React.jsx: Static children should always be an array. You are likely explicitly calling React.jsxs or React.jsxDEV. Use the Babel transform instead.");
                }
              } else {
                validateChildKeys(children, type);
              }
            }
          }
          {
            if (hasOwnProperty.call(props, "key")) {
              var componentName = getComponentNameFromType(type);
              var keys = Object.keys(props).filter(function(k) {
                return k !== "key";
              });
              var beforeExample = keys.length > 0 ? "{key: someKey, " + keys.join(": ..., ") + ": ...}" : "{key: someKey}";
              if (!didWarnAboutKeySpread[componentName + beforeExample]) {
                var afterExample = keys.length > 0 ? "{" + keys.join(": ..., ") + ": ...}" : "{}";
                error('A props object containing a "key" prop is being spread into JSX:\n  let props = %s;\n  <%s {...props} />\nReact keys must be passed directly to JSX without using spread:\n  let props = %s;\n  <%s key={someKey} {...props} />', beforeExample, componentName, afterExample, componentName);
                didWarnAboutKeySpread[componentName + beforeExample] = true;
              }
            }
          }
          if (type === REACT_FRAGMENT_TYPE) {
            validateFragmentProps(element);
          } else {
            validatePropTypes(element);
          }
          return element;
        }
      }
      function jsxWithValidationStatic(type, props, key) {
        {
          return jsxWithValidation(type, props, key, true);
        }
      }
      function jsxWithValidationDynamic(type, props, key) {
        {
          return jsxWithValidation(type, props, key, false);
        }
      }
      var jsx = jsxWithValidationDynamic;
      var jsxs = jsxWithValidationStatic;
      reactJsxRuntime_development.Fragment = REACT_FRAGMENT_TYPE;
      reactJsxRuntime_development.jsx = jsx;
      reactJsxRuntime_development.jsxs = jsxs;
    })();
  }
  return reactJsxRuntime_development;
}
{
  jsxRuntime.exports = requireReactJsxRuntime_development();
}
var jsxRuntimeExports = jsxRuntime.exports;
let currentPluginName = "";
function WalkMenu({ close }) {
  const Menu = orca.components.Menu;
  const MenuText = orca.components.MenuText;
  const MenuSeparator = orca.components.MenuSeparator;
  const configs2 = Object.entries(getWalkConfigs());
  return /* @__PURE__ */ jsxRuntimeExports.jsxs(Menu, { children: [
    configs2.length === 0 ? /* @__PURE__ */ jsxRuntimeExports.jsx(MenuText, { title: "暂无漫步配置，请先同步", disabled: true, onClick: close }) : configs2.map(([blockId, entry]) => {
      if (entry.mode === "random") {
        return /* @__PURE__ */ jsxRuntimeExports.jsx(
          MenuText,
          {
            title: `随机漫步 ${entry.name}`,
            preIcon: "ti ti-dice",
            onClick: () => {
              close();
              walk(blockId);
            }
          },
          blockId
        );
      }
      const active = activeTripOf(blockId) != null;
      return /* @__PURE__ */ jsxRuntimeExports.jsx(
        MenuText,
        {
          title: active ? `继续乱序漫步 ${entry.name}` : `开启乱序漫步 ${entry.name}`,
          preIcon: active ? "ti ti-player-play" : "ti ti-walk",
          onClick: () => {
            close();
            walk(blockId);
          }
        },
        blockId
      );
    }),
    /* @__PURE__ */ jsxRuntimeExports.jsx(MenuSeparator, {}),
    /* @__PURE__ */ jsxRuntimeExports.jsx(
      MenuText,
      {
        title: "结束所有的漫步之旅",
        preIcon: "ti ti-player-stop",
        dangerous: true,
        onClick: () => {
          close();
          endAllTrips();
        }
      }
    )
  ] });
}
function SyncButton() {
  Valtio.useSnapshot(orca.state.plugins);
  const [busy, setBusy] = React.useState(false);
  const hoverTimer = React.useRef(null);
  const { showSyncButton } = getConfig(currentPluginName);
  if (!showSyncButton) return null;
  const Button = orca.components.Button;
  const Tooltip = orca.components.Tooltip;
  const ContextMenu = orca.components.ContextMenu;
  const clearHoverTimer = () => {
    if (hoverTimer.current != null) {
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
  };
  return /* @__PURE__ */ jsxRuntimeExports.jsx(
    ContextMenu,
    {
      menu: (close) => /* @__PURE__ */ jsxRuntimeExports.jsx(WalkMenu, { close }),
      defaultPlacement: "bottom",
      children: (open) => /* @__PURE__ */ jsxRuntimeExports.jsx(Tooltip, { text: "更新超级漫步配置", defaultPlacement: "bottom", children: /* @__PURE__ */ jsxRuntimeExports.jsx(
        Button,
        {
          variant: "plain",
          onMouseEnter: (e) => {
            clearHoverTimer();
            hoverTimer.current = window.setTimeout(() => {
              hoverTimer.current = null;
              open(e);
            }, 1e3);
          },
          onMouseLeave: clearHoverTimer,
          onClick: async () => {
            clearHoverTimer();
            if (busy) return;
            setBusy(true);
            try {
              await syncWalks(currentPluginName);
            } finally {
              setBusy(false);
            }
          },
          children: /* @__PURE__ */ jsxRuntimeExports.jsx("i", { className: busy ? "ti ti-loader-2" : "ti ti-walk" })
        }
      ) })
    }
  );
}
function setupHeadbar(pluginName2) {
  currentPluginName = pluginName2;
  orca.headbar.registerHeadbarButton(`${pluginName2}.syncButton`, () => /* @__PURE__ */ jsxRuntimeExports.jsx(SyncButton, {}));
}
function teardownHeadbar(pluginName2) {
  orca.headbar.unregisterHeadbarButton(`${pluginName2}.syncButton`);
}
let pluginName = "";
async function load(name) {
  pluginName = name;
  await setupSettings(pluginName);
  try {
    await ensureTagExists(pluginName);
  } catch (err) {
    console.warn("[super-walker] 启动检查标签失败:", err);
  }
  initWalkCommands(pluginName);
  initTrips(pluginName);
  await loadTrips(pluginName);
  await loadLastActiveId(pluginName);
  const hadData = await loadWalkConfigs(pluginName);
  let conflicted = false;
  if (!hadData) {
    try {
      conflicted = await restoreFromSummary(pluginName);
    } catch (err) {
      console.warn("[super-walker] 从汇总信息恢复失败:", err);
    }
  }
  for (const [blockId, entry] of Object.entries(getWalkConfigs())) {
    registerWalkCommand(blockId, entry.name);
  }
  orca.commands.registerCommand(
    `${pluginName}.sync`,
    () => syncWalks(pluginName),
    "更新超级漫步配置"
  );
  orca.commands.registerCommand(
    `${pluginName}.endAllTrips`,
    () => endAllTrips(),
    "结束所有的漫步之旅"
  );
  orca.commands.registerCommand(
    `${pluginName}.toggleAutoWalk`,
    () => toggleAutoWalk(),
    "开启或关闭自动漫步最近之旅"
  );
  setupHeadbar(pluginName);
  if (getConfig(pluginName).autoScanOnStartup || conflicted) {
    setTimeout(() => {
      syncWalks(pluginName, true).catch(
        (err) => console.warn("[super-walker] 启动自动扫描失败:", err)
      );
    }, 3e3);
  }
  console.log(`[super-walker] ${pluginName} 已加载`);
}
async function unload() {
  stopAutoWalk(true);
  teardownHeadbar(pluginName);
  orca.commands.unregisterCommand(`${pluginName}.sync`);
  orca.commands.unregisterCommand(`${pluginName}.endAllTrips`);
  orca.commands.unregisterCommand(`${pluginName}.toggleAutoWalk`);
  for (const blockId of Object.keys(getWalkConfigs())) {
    await unregisterWalkCommand(blockId, false);
  }
  console.log(`[super-walker] ${pluginName} 已卸载`);
}
export {
  load,
  unload
};
