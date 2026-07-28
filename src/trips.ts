import {
  getConfig,
  MODE_LABEL_RANDOM,
  MODE_LABEL_SHUFFLE,
} from "./settings"
import {
  getLastActiveId,
  getTrips,
  getWalkConfigs,
  saveLastActiveId,
  saveTrips,
  setTrips,
  type WalkTrip,
} from "./store"
import { queryBlockIds } from "./query"

let pluginName = ""

export function initTrips(name: string) {
  pluginName = name
}

/**
 * 解析有效期文本为毫秒：仅接受「正整数 + 单位 m/h/d」（如 30m / 20h / 1d），
 * 含小数、空格、大写单位或其他字符一律视为非法，返回 null
 */
export function parseTtlMs(ttl: string): number | null {
  const m = /^([1-9]\d*)([mhd])$/.exec(ttl)
  if (m == null) return null
  const v = parseInt(m[1], 10)
  if (!Number.isFinite(v) || v <= 0) return null
  const unit = m[2]
  const ms =
    unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000
  return v * ms
}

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

/** 跳转到目标块 */
function jumpToBlock(blockId: string) {
  const id = Number(blockId)
  try {
    orca.nav.goTo("block", { blockId: id })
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

/** 查询结果为空时的统一处理：提示，且自动漫步进行中则顺带结束 */
function handleEmptyResult(name: string) {
  orca.notify("warn", `「${name}」查询结果为空`, {
    title: "超级漫步",
  })
  if (isAutoWalking()) {
    stopAutoWalk(true)
    orca.notify("info", "查询结果为空，已结束自动漫步", {
      title: "超级漫步",
    })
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
    // 随机模式不生成漫步之旅：每次实例化查询随机跳一条，
    // 不存清单也不记录开启/结束时间（顺带清理旧版本的残留记录）
    if (trips[configId] != null) {
      delete trips[configId]
      await saveTrips(pluginName)
    }
    const ids = await queryBlockIds(configId)
    if (ids.length === 0) {
      handleEmptyResult(config.name)
      return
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
      await saveTrips(pluginName)
      handleEmptyResult(config.name)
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

/** 开启或关闭自动漫步：进行中则关闭，否则开启（两个方向都会弹提示） */
export async function toggleAutoWalk() {
  if (isAutoWalking()) {
    stopAutoWalk()
  } else {
    await startAutoWalk()
  }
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
