import {
  getConfig,
  MODE_LABEL_RANDOM,
  MODE_LABEL_SHUFFLE,
} from "./settings"
import {
  getLastActiveId,
  getOpenModeOverride,
  getTrips,
  getWalkConfigs,
  saveLastActiveId,
  saveOpenModeOverride,
  saveTrips,
  setTrips,
  type WalkTrip,
} from "./store"
import { queryBlockIds } from "./query"

let pluginName = ""

export function initTrips(name: string) {
  pluginName = name
}

/** 解析乱序有效期文本（30m / 20h / 1d）为毫秒，格式非法返回 null */
export function parseTtlMs(ttl: string): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([mhd])\s*$/i.exec(ttl)
  if (m == null) return null
  const v = parseFloat(m[1])
  if (!Number.isFinite(v) || v <= 0) return null
  const unit = m[2].toLowerCase()
  const ms =
    unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000
  return Math.round(v * ms)
}

/** 随机模式没有配置有效期时，之旅记录的默认存续时间（1 天） */
const DEFAULT_RANDOM_TRIP_MS = 86_400_000

/** 漫步类型的显示文本 */
export function modeLabel(mode: "shuffle" | "random"): string {
  return mode === "shuffle" ? MODE_LABEL_SHUFFLE : MODE_LABEL_RANDOM
}

/**
 * 取某配置当前活跃（未过期且未遍历完）的漫步之旅；
 * 过期或清单已遍历结束视为不活跃，返回 null。
 */
export function activeTripOf(configId: string): WalkTrip | null {
  const trip = getTrips()[configId]
  if (trip == null) return null
  if (Date.now() >= trip.endsAt) return null
  if (trip.mode === "shuffle" && trip.pos >= trip.ids.length) return null
  return trip
}

/** 当前生效的打开方式：临时覆盖优先，其次插件设置 */
export function effectiveOpenMode(): "current" | "side" {
  const override = getOpenModeOverride()
  if (override != null) return override
  return getConfig(pluginName).openInSidePanel ? "side" : "current"
}

/** 切换打开漫步的方式（当前面板 <-> 侧边面板） */
export async function toggleOpenMode() {
  const next = effectiveOpenMode() === "side" ? "current" : "side"
  await saveOpenModeOverride(pluginName, next)
  orca.notify(
    "info",
    next === "side" ? "漫步目标将在侧边面板打开" : "漫步目标将在当前面板打开",
    { title: "超级漫步" },
  )
}

/** 跳转到目标块 */
function jumpToBlock(blockId: string) {
  const id = Number(blockId)
  try {
    if (effectiveOpenMode() === "side") {
      orca.nav.openInLastPanel("block", { blockId: id })
    } else {
      orca.nav.goTo("block", { blockId: id })
    }
  } catch (err) {
    console.error("[super-walker] 跳转失败:", err)
    orca.notify("error", `跳转失败：目标块 ${blockId} 可能已被删除`, {
      title: "超级漫步",
    })
  }
}

/** Fisher-Yates 洗牌 */
function shuffle<T>(list: T[]): T[] {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[list[i], list[j]] = [list[j], list[i]]
  }
  return list
}

let walking = false

/**
 * 开始或继续一次漫步之旅：
 * - 随机：不存储结果集，每次实例化查询后随机挑一条跳转；
 * - 乱序：存在且在有效期内的之旅则按清单继续跳转，
 *   过期或遍历完则删掉旧之旅、重新查询并打乱生成新之旅。
 */
export async function walk(configId: string) {
  if (walking) return
  walking = true
  try {
    await doWalk(configId)
  } catch (err) {
    console.error("[super-walker] 漫步失败:", err)
    orca.notify("error", err instanceof Error ? err.message : "漫步失败", {
      title: "超级漫步",
    })
  } finally {
    walking = false
  }
}

async function doWalk(configId: string) {
  const config = getWalkConfigs()[configId]
  if (config == null) {
    orca.notify("warn", "漫步配置不存在，请先同步更新超级漫步配置", {
      title: "超级漫步",
    })
    return
  }

  await saveLastActiveId(pluginName, configId)
  const trips = getTrips()
  const now = Date.now()

  if (config.mode === "random") {
    // 随机模式：每次都实例化查询，随机选中一条跳转
    const ids = await queryBlockIds(configId)
    if (ids.length === 0) {
      orca.notify("warn", `「${config.name}」查询结果为空`, {
        title: "超级漫步",
      })
      return
    }
    // 之旅记录仅用于「继续/开启」菜单与最近活跃标记，不存清单
    if (activeTripOf(configId) == null) {
      const ttlMs = parseTtlMs(config.ttl) ?? DEFAULT_RANDOM_TRIP_MS
      trips[configId] = {
        mode: "random",
        startedAt: now,
        endsAt: now + ttlMs,
        ids: [],
        pos: 0,
      }
      await saveTrips(pluginName)
    }
    jumpToBlock(ids[Math.floor(Math.random() * ids.length)])
    return
  }

  // 乱序模式
  let trip = activeTripOf(configId)
  if (trip == null) {
    // 过期或清单遍历结束：删掉原有的漫步之旅，生成新漫步之旅
    delete trips[configId]
    const ttlMs = parseTtlMs(config.ttl)
    if (ttlMs == null) {
      orca.notify(
        "error",
        `「${config.name}」乱序有效期「${config.ttl}」无效，请使用 30m / 20h / 1d 格式`,
        { title: "超级漫步" },
      )
      await saveTrips(pluginName)
      return
    }
    const ids = shuffle(await queryBlockIds(configId))
    if (ids.length === 0) {
      orca.notify("warn", `「${config.name}」查询结果为空`, {
        title: "超级漫步",
      })
      await saveTrips(pluginName)
      return
    }
    trip = { mode: "shuffle", startedAt: now, endsAt: now + ttlMs, ids, pos: 0 }
    trips[configId] = trip
    orca.notify(
      "info",
      `开启「${config.name}」漫步之旅：共 ${ids.length} 项，` +
        `有效期至 ${new Date(trip.endsAt).toLocaleString()}`,
      { title: "超级漫步" },
    )
  }

  const target = trip.ids[trip.pos]
  trip.pos++
  await saveTrips(pluginName)
  jumpToBlock(target)

  if (trip.pos >= trip.ids.length) {
    orca.notify(
      "info",
      `「${config.name}」漫步清单已全部访问，下次将开启新的漫步之旅`,
      { title: "超级漫步" },
    )
  }
}

/** 结束所有的漫步之旅：摧毁插件数据库中所有之旅记录 */
export async function endAllTrips() {
  stopAutoWalk(true)
  const count = Object.keys(getTrips()).length
  setTrips({})
  await saveTrips(pluginName)
  orca.notify("success", `已结束所有漫步之旅（共 ${count} 个）`, {
    title: "超级漫步",
  })
}

let autoTimer: number | null = null

export function isAutoWalking(): boolean {
  return autoTimer != null
}

/** 开启自动漫步：找到最近活跃的漫步之旅，按配置间隔自动跳转 */
export async function startAutoWalk() {
  if (autoTimer != null) {
    orca.notify("info", "自动漫步已在进行中", { title: "超级漫步" })
    return
  }

  // 最近活跃配置优先，其次取最近开启的之旅
  let configId = getLastActiveId()
  if (configId == null || getWalkConfigs()[configId] == null) {
    configId = null
    let latest = -1
    for (const [id, trip] of Object.entries(getTrips())) {
      if (getWalkConfigs()[id] != null && trip.startedAt > latest) {
        latest = trip.startedAt
        configId = id
      }
    }
  }
  if (configId == null) {
    orca.notify("warn", "没有最近活跃的漫步之旅，请先漫步一次", {
      title: "超级漫步",
    })
    return
  }

  const name = getWalkConfigs()[configId]?.name ?? configId
  const intervalSec = getConfig(pluginName).autoWalkInterval
  orca.notify(
    "info",
    `已开启「${name}」自动漫步，每 ${intervalSec} 秒跳转一次`,
    { title: "超级漫步" },
  )
  const target = configId
  await walk(target)
  autoTimer = window.setInterval(() => {
    walk(target).catch((err) =>
      console.error("[super-walker] 自动漫步失败:", err),
    )
  }, intervalSec * 1000)
}

/** 关闭自动漫步 */
export function stopAutoWalk(silent = false) {
  if (autoTimer == null) {
    if (!silent) {
      orca.notify("info", "当前没有进行中的自动漫步", { title: "超级漫步" })
    }
    return
  }
  window.clearInterval(autoTimer)
  autoTimer = null
  if (!silent) {
    orca.notify("success", "已关闭自动漫步", { title: "超级漫步" })
  }
}
