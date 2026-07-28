import type { DbId } from "./orca"

/** 漫步类型：乱序（清单遍历）/ 随机（每次随机挑一条） */
export type WalkMode = "shuffle" | "random"

/** 一条漫步配置（来源于打了标签的查询块） */
export interface WalkConfigEntry {
  /** 漫步名称 */
  name: string
  /** 漫步类型 */
  mode: WalkMode
  /** 乱序有效期原始文本，如 30m / 20h / 1d */
  ttl: string
}

/** 一次漫步之旅（每个漫步配置有且只有一个活跃的漫步之旅） */
export interface WalkTrip {
  /** 漫步类型（与开启时的配置一致） */
  mode: WalkMode
  /** 漫步开始时间（毫秒时间戳） */
  startedAt: number
  /** 漫步结束时间 = 开始时间 + 有效期（毫秒时间戳） */
  endsAt: number
  /** 乱序模式的漫步块 ID 清单；随机模式不存储结果集，为空数组 */
  ids: string[]
  /** 当前漫步的位置（下一个要访问的下标） */
  pos: number
}

/** 以查询块 ID（字符串形式）为主键保存漫步配置 */
let configs: Record<string, WalkConfigEntry> = {}
/** 以配置块 ID 为主键保存漫步之旅 */
let trips: Record<string, WalkTrip> = {}
/** 最近活跃的漫步配置块 ID */
let lastActiveId: string | null = null
/** 打开方式的临时覆盖（null 表示跟随插件设置） */
let openModeOverride: "current" | "side" | null = null

const CONFIGS_KEY = "walkConfigs"
const TRIPS_KEY = "walkTrips"
const LAST_ACTIVE_KEY = "lastActiveConfig"
const OPEN_MODE_KEY = "openModeOverride"
const SUMMARY_KEY = "summaryBlockId"
const LAST_SCAN_KEY = "lastScan"
const LAST_TAG_KEY = "lastTagId"

export function getWalkConfigs(): Record<string, WalkConfigEntry> {
  return configs
}

export function setWalkConfigs(next: Record<string, WalkConfigEntry>) {
  configs = next
}

export function getTrips(): Record<string, WalkTrip> {
  return trips
}

export function setTrips(next: Record<string, WalkTrip>) {
  trips = next
}

export function getLastActiveId(): string | null {
  return lastActiveId
}

export function getOpenModeOverride(): "current" | "side" | null {
  return openModeOverride
}

function isWalkMode(v: unknown): v is WalkMode {
  return v === "shuffle" || v === "random"
}

/** 加载漫步配置；返回插件数据库中是否存在配置数据（用于判断是否初始运行） */
export async function loadWalkConfigs(pluginName: string): Promise<boolean> {
  try {
    const raw = await orca.plugins.getData(pluginName, CONFIGS_KEY)
    if (raw == null) {
      configs = {}
      return false
    }
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw
    if (parsed == null || typeof parsed !== "object") {
      configs = {}
      return false
    }
    const result: Record<string, WalkConfigEntry> = {}
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (
        value != null &&
        typeof value === "object" &&
        typeof (value as WalkConfigEntry).name === "string" &&
        isWalkMode((value as WalkConfigEntry).mode)
      ) {
        const v = value as WalkConfigEntry
        result[key] = {
          name: v.name,
          mode: v.mode,
          ttl: typeof v.ttl === "string" ? v.ttl : "",
        }
      }
    }
    configs = result
    return true
  } catch (err) {
    console.warn("[super-walker] 加载漫步配置失败:", err)
    configs = {}
    return false
  }
}

export async function saveWalkConfigs(pluginName: string) {
  try {
    await orca.plugins.setData(pluginName, CONFIGS_KEY, JSON.stringify(configs))
  } catch (err) {
    console.warn("[super-walker] 保存漫步配置失败:", err)
  }
}

/** 加载漫步之旅 */
export async function loadTrips(pluginName: string) {
  try {
    const raw = await orca.plugins.getData(pluginName, TRIPS_KEY)
    if (raw == null) {
      trips = {}
      return
    }
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw
    if (parsed == null || typeof parsed !== "object") {
      trips = {}
      return
    }
    const result: Record<string, WalkTrip> = {}
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      const t = value as WalkTrip
      if (
        t != null &&
        typeof t === "object" &&
        isWalkMode(t.mode) &&
        Number.isFinite(Number(t.startedAt)) &&
        Number.isFinite(Number(t.endsAt))
      ) {
        result[key] = {
          mode: t.mode,
          startedAt: Number(t.startedAt),
          endsAt: Number(t.endsAt),
          ids: Array.isArray(t.ids) ? t.ids.map(String) : [],
          pos: Number.isFinite(Number(t.pos)) ? Number(t.pos) : 0,
        }
      }
    }
    trips = result
  } catch (err) {
    console.warn("[super-walker] 加载漫步之旅失败:", err)
    trips = {}
  }
}

export async function saveTrips(pluginName: string) {
  try {
    await orca.plugins.setData(pluginName, TRIPS_KEY, JSON.stringify(trips))
  } catch (err) {
    console.warn("[super-walker] 保存漫步之旅失败:", err)
  }
}

export async function loadLastActiveId(pluginName: string) {
  try {
    const raw = await orca.plugins.getData(pluginName, LAST_ACTIVE_KEY)
    lastActiveId = typeof raw === "string" && raw !== "" ? raw : null
  } catch {
    lastActiveId = null
  }
}

export async function saveLastActiveId(pluginName: string, id: string | null) {
  lastActiveId = id
  try {
    await orca.plugins.setData(pluginName, LAST_ACTIVE_KEY, id ?? "")
  } catch (err) {
    console.warn("[super-walker] 保存最近活跃漫步失败:", err)
  }
}

export async function loadOpenModeOverride(pluginName: string) {
  try {
    const raw = await orca.plugins.getData(pluginName, OPEN_MODE_KEY)
    openModeOverride = raw === "current" || raw === "side" ? raw : null
  } catch {
    openModeOverride = null
  }
}

export async function saveOpenModeOverride(
  pluginName: string,
  mode: "current" | "side" | null,
) {
  openModeOverride = mode
  try {
    await orca.plugins.setData(pluginName, OPEN_MODE_KEY, mode ?? "")
  } catch (err) {
    console.warn("[super-walker] 保存打开方式失败:", err)
  }
}

/** 汇总三个块的 ID：标题块 / 更新时间块 / 表格块 */
export interface SummaryBlockIds {
  heading: DbId | null
  time: DbId | null
  table: DbId | null
}

function toIdOrNull(v: unknown): DbId | null {
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** 读取上次生成的汇总块 ID */
export async function loadSummaryBlockIds(
  pluginName: string,
): Promise<SummaryBlockIds> {
  const empty: SummaryBlockIds = { heading: null, time: null, table: null }
  try {
    const raw = await orca.plugins.getData(pluginName, SUMMARY_KEY)
    if (raw == null) return empty
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw
    if (parsed != null && typeof parsed === "object") {
      const o = parsed as Record<string, unknown>
      return {
        heading: toIdOrNull(o.heading),
        time: toIdOrNull(o.time),
        table: toIdOrNull(o.table),
      }
    }
    return empty
  } catch {
    return empty
  }
}

export async function saveSummaryBlockIds(
  pluginName: string,
  ids: SummaryBlockIds,
) {
  try {
    await orca.plugins.setData(pluginName, SUMMARY_KEY, JSON.stringify(ids))
  } catch (err) {
    console.warn("[super-walker] 保存汇总块 ID 失败:", err)
  }
}

/** 读取上次扫描结果签名（用于判断是否有变更） */
export async function loadLastScan(pluginName: string): Promise<string | null> {
  try {
    const raw = await orca.plugins.getData(pluginName, LAST_SCAN_KEY)
    return typeof raw === "string" ? raw : null
  } catch {
    return null
  }
}

export async function saveLastScan(pluginName: string, signature: string) {
  try {
    await orca.plugins.setData(pluginName, LAST_SCAN_KEY, signature)
  } catch (err) {
    console.warn("[super-walker] 保存扫描签名失败:", err)
  }
}

/** 读取上次同步时使用的标签块 ID（用于检测标签是否被更换） */
export async function loadLastTagId(pluginName: string): Promise<DbId | null> {
  try {
    const raw = await orca.plugins.getData(pluginName, LAST_TAG_KEY)
    if (raw == null) return null
    return toIdOrNull(raw)
  } catch {
    return null
  }
}

export async function saveLastTagId(pluginName: string, tagId: DbId) {
  try {
    await orca.plugins.setData(pluginName, LAST_TAG_KEY, String(tagId))
  } catch (err) {
    console.warn("[super-walker] 保存标签块 ID 失败:", err)
  }
}
