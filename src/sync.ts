import type { Block, DbId } from "./orca"
import {
  getConfig,
  MODE_LABEL_RANDOM,
  MODE_LABEL_SHUFFLE,
  MODE_PROPERTY,
  NAME_PROPERTY,
  TTL_PROPERTY,
} from "./settings"
import {
  getTrips,
  getWalkConfigs,
  loadLastScan,
  loadLastTagId,
  saveLastScan,
  saveLastTagId,
  saveTrips,
  saveWalkConfigs,
  setWalkConfigs,
  type WalkConfigEntry,
  type WalkMode,
} from "./store"
import {
  cleanupStaleShortcuts,
  registerWalkCommand,
  unregisterWalkCommand,
  walkCommandId,
} from "./walks"
import { ensureTagExists } from "./tag"
import { getRepr } from "./blocks"
import {
  discardStaleSummaryBlocks,
  walkShortcutOf,
  writeSummary,
} from "./summary"
import { activeTripOf, parseTtlMs } from "./trips"
import { errText } from "./query"
import { conflictReason } from "./restore"

/** 扫描结果条目（供汇总表格使用） */
export interface ScanEntry {
  blockId: string
  name: string
  /** 有效条目的漫步类型 */
  mode: WalkMode | null
  /** 类型属性原始文本（乱序/随机） */
  modeLabel: string
  /** 乱序有效期原始文本 */
  ttl: string
  valid: boolean
  /** 无效原因：标签属性有空 / 名称重复 / 有效期格式错误 / 快捷键冲突 */
  reason?: string
}

let syncing = false

/** 扫描标签块，差量更新漫步配置与命令，并生成汇总表格；quiet 为 true 时无变更不弹通知 */
export async function syncWalks(pluginName: string, quiet = false) {
  if (syncing) return
  syncing = true
  try {
    await doSync(pluginName, quiet)
  } finally {
    syncing = false
  }
}

/** 从块的标签引用中提取指定属性的文本值 */
function extractProp(block: Block, tagId: DbId, propName: string): string {
  try {
    const ref = block.refs.find(
      (r) => Number(r.to) === Number(tagId) && Array.isArray(r.data),
    )
    if (ref?.data != null) {
      for (const prop of ref.data) {
        if (prop != null && typeof prop === "object" && prop.name === propName) {
          const v = prop.value
          if (typeof v === "string") return v.trim()
          if (Array.isArray(v)) return v.map(String).join("").trim()
          if (v != null) return String(v).trim()
        }
      }
    }
  } catch (err) {
    console.warn(`[super-walker] 读取「${propName}」属性失败:`, err)
  }
  return ""
}

/** 解析类型属性文本为漫步类型 */
function parseMode(label: string): WalkMode | null {
  if (label === MODE_LABEL_SHUFFLE) return "shuffle"
  if (label === MODE_LABEL_RANDOM) return "random"
  return null
}

/** 校验单个标签块，产出扫描条目 */
function scanBlock(
  block: Block,
  tagId: DbId,
  useIdFallback: boolean,
  seenNames: Map<string, string>,
): ScanEntry {
  const blockId = String(block.id)
  let name = extractProp(block, tagId, NAME_PROPERTY)
  if (name === "" && useIdFallback) {
    name = `块${blockId}`
  }
  const modeLabel = extractProp(block, tagId, MODE_PROPERTY)
  const ttl = extractProp(block, tagId, TTL_PROPERTY)
  const mode = parseMode(modeLabel)

  const base = { blockId, name, modeLabel, ttl }

  // 名称必填；类型必填；乱序模式必须有有效期
  if (name === "" || modeLabel === "" || (mode === "shuffle" && ttl === "")) {
    return { ...base, mode: null, valid: false, reason: "标签属性有空" }
  }
  if (mode == null) {
    return {
      ...base,
      mode: null,
      valid: false,
      reason: `类型须为${MODE_LABEL_SHUFFLE}或${MODE_LABEL_RANDOM}`,
    }
  }
  // 有效期仅对乱序生效：必填且须为「正整数 + m/h/d」；
  // 随机模式没有有效期概念，填了也不参与校验（汇总中标注无效）
  if (mode === "shuffle" && parseTtlMs(ttl) == null) {
    return {
      ...base,
      mode: null,
      valid: false,
      reason: "有效期需为正整数加单位 m/h/d",
    }
  }
  if (seenNames.has(name)) {
    return { ...base, mode: null, valid: false, reason: "名称重复" }
  }
  // 初始运行恢复时检测到的快捷键冲突
  const conflict = conflictReason(blockId)
  if (conflict != null) {
    return { ...base, mode: null, valid: false, reason: conflict }
  }

  seenNames.set(name, blockId)
  return { ...base, mode, valid: true }
}

async function doSync(pluginName: string, quiet: boolean) {
  const config = getConfig(pluginName)

  const tagId = await ensureTagExists(pluginName)
  if (tagId == null) {
    orca.notify("error", `标签「${config.tagName}」不可用，同步中止`, {
      title: "超级漫步",
    })
    return
  }

  // 检测标签是否被更换（用户可能修改了标签设置，指向了另一个标签块）：
  // 1. 与上次同步记录的标签块 ID 比对；
  // 2. 无论是否记录过，都按实际归属校验记录的汇总块，
  //    不属于当前标签则删除旧块、清空记录，后续在新标签下重建
  const lastTagId = await loadLastTagId(pluginName)
  let tagChanged = lastTagId != null && Number(lastTagId) !== Number(tagId)
  try {
    const discarded = await discardStaleSummaryBlocks(pluginName, tagId)
    tagChanged = tagChanged || discarded
  } catch (err) {
    console.warn("[super-walker] 清理旧汇总块失败:", err)
  }

  let blocks: Block[]
  try {
    const raw = await orca.invokeBackend("get-blocks-with-tags", [
      config.tagName,
    ])
    blocks = Array.isArray(raw) ? (raw as Block[]) : []
  } catch (err) {
    console.error("[super-walker] 扫描标签块失败:", err)
    orca.notify("error", "扫描标签块失败，请查看控制台日志", {
      title: "超级漫步",
    })
    return
  }

  // 排除标签块本身，且只保留查询块
  blocks = blocks.filter((b) => Number(b.id) !== Number(tagId))

  // 提取属性并判定有效性
  const entries: ScanEntry[] = []
  const seenNames = new Map<string, string>() // name -> blockId（先扫到的保留）
  for (const block of blocks) {
    let entry = scanBlock(block, tagId, config.useIdFallback, seenNames)
    // 被标注的块必须是查询块
    if (entry.valid && !String(getRepr(block)?.type ?? "").includes("query")) {
      entry = { ...entry, mode: null, valid: false, reason: "不是查询块" }
      seenNames.delete(entry.name)
    }
    entries.push(entry)
  }

  // 与上次扫描比较，无变更则直接跳过；
  // 快捷键绑定与漫步之旅状态也纳入签名，变化后再同步能刷新汇总
  const signature = JSON.stringify(
    entries.map((e) => [
      e.blockId,
      e.name,
      e.modeLabel,
      e.ttl,
      e.valid,
      e.reason ?? "",
      walkShortcutOf(e.blockId) ?? "",
      activeTripOf(e.blockId)?.endsAt ?? 0,
    ]),
  )
  const lastScan = await loadLastScan(pluginName)
  // 本次扫描仍存在的目标命令（含暂时无效的），清理时必须保留其绑定
  const keepIds = new Set(entries.map((e) => walkCommandId(e.blockId)))
  if (config.smartSync && lastScan === signature && !tagChanged) {
    // 配置虽无变更，残留的无效快捷键绑定也要清理
    await cleanupStaleShortcuts(keepIds)
    // 首次升级到本版本时补记标签块 ID
    if (lastTagId == null) {
      await saveLastTagId(pluginName, tagId)
    }
    if (!quiet) {
      orca.notify("success", "同步完成：配置无变更", { title: "超级漫步" })
    }
    return
  }

  // 以块 ID 为主键差量更新配置与命令
  const prev = getWalkConfigs()
  const next: Record<string, WalkConfigEntry> = {}
  for (const entry of entries) {
    if (!entry.valid || entry.mode == null) continue
    next[entry.blockId] = {
      name: entry.name,
      mode: entry.mode,
      ttl: entry.ttl,
    }
  }

  let added = 0
  let renamed = 0
  let removed = 0
  let tripsChanged = false
  const trips = getTrips()

  for (const [blockId, entry] of Object.entries(next)) {
    const old = prev[blockId]
    if (old == null) {
      registerWalkCommand(blockId, entry.name)
      added++
    } else if (old.name !== entry.name) {
      // 改名：重注册命令（命令 ID 不变，快捷键绑定保留）
      await unregisterWalkCommand(blockId, false)
      registerWalkCommand(blockId, entry.name)
      renamed++
    }
    // 类型变更后旧之旅不再适用，直接作废
    if (old != null && old.mode !== entry.mode && trips[blockId] != null) {
      delete trips[blockId]
      tripsChanged = true
    }
  }
  for (const blockId of Object.keys(prev)) {
    if (next[blockId] == null) {
      // 块仍在扫描结果中（只是配置暂时无效）时保留快捷键绑定，
      // 修好配置后绑定自动恢复；彻底移除（摘标签/删块）才清绑定
      const stillTagged = keepIds.has(walkCommandId(blockId))
      await unregisterWalkCommand(blockId, !stillTagged)
      if (trips[blockId] != null) {
        delete trips[blockId]
        tripsChanged = true
      }
      removed++
    }
  }

  // 清理残留的无效快捷键：命令已不存在（配置因异常丢失、命令被移除等）
  // 且不在本次扫描结果中的，才解绑；暂时无效的配置绑定保留
  await cleanupStaleShortcuts(keepIds)

  setWalkConfigs(next)
  await saveWalkConfigs(pluginName)
  if (tripsChanged) {
    await saveTrips(pluginName)
  }

  // 生成/更新汇总信息（受开关控制）
  if (config.generateSummary) {
    try {
      await writeSummary(pluginName, tagId, entries)
    } catch (err) {
      console.error("[super-walker] 生成汇总表格失败:", err)
      orca.notify("warn", `汇总表格生成失败：${errText(err)}`, {
        title: "超级漫步",
      })
    }
  }

  // 记录本次扫描签名与标签块 ID
  await saveLastScan(pluginName, signature)
  await saveLastTagId(pluginName, tagId)

  const invalid = entries.filter((e) => !e.valid).length
  orca.notify(
    "success",
    `同步完成：共 ${entries.length} 项，有效 ${Object.keys(next).length} 项` +
      (invalid > 0 ? `，无效 ${invalid} 项` : "") +
      (added > 0 ? `，新增 ${added}` : "") +
      (renamed > 0 ? `，改名 ${renamed}` : "") +
      (removed > 0 ? `，移除 ${removed}` : "") +
      (tagChanged ? "；检测到标签变更，汇总已迁移到新标签" : ""),
    { title: "超级漫步" },
  )
}
