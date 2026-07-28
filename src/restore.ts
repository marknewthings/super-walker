import type { Block, DbId } from "./orca"
import { getBlock } from "./blocks"
import { getConfig, MODE_LABEL_RANDOM } from "./settings"
import { resolveTagBlockId } from "./tag"
import { findSummaryBlocks, shortcutOf } from "./summary"
import { registerWalkCommand, walkCommandId } from "./walks"
import {
  saveWalkConfigs,
  setWalkConfigs,
  type WalkConfigEntry,
} from "./store"

/**
 * 初始运行（插件数据库中不存在配置数据）时，从标签页下已有的
 * 汇总表格恢复漫步配置与快捷键绑定：解析表格各行的查询块、
 * 类型、有效期与快捷键文本，逐条重新注册与绑定；
 * 若快捷键已被其他命令占用则记为冲突，
 * 冲突结果由下一次同步写入汇总信息（无效原因=快捷键冲突）。
 */

/** 本次会话中检测到的快捷键冲突：blockId -> 冲突描述 */
const conflicts = new Map<string, string>()

/** 供 sync 查询冲突（若该配置现已成功绑定快捷键则解除冲突标记） */
export function conflictReason(blockId: string): string | null {
  if (!conflicts.has(blockId)) return null
  if (shortcutOf(walkCommandId(blockId)) != null) {
    conflicts.delete(blockId)
    return null
  }
  return conflicts.get(blockId) ?? null
}

interface RestoredRow {
  blockId: string
  name: string
  modeLabel: string
  ttl: string
  shortcut: string | null
}

/** 读取列块下第 index 个单元格的内容块 */
async function cellContentBlock(
  columnId: DbId,
  index: number,
): Promise<Block | null> {
  const column = await getBlock(columnId)
  const cellId = column?.children?.[index]
  if (cellId == null) return null
  const cell = await getBlock(Number(cellId))
  const contentId = cell?.children?.[0]
  if (contentId == null) return null
  return await getBlock(Number(contentId))
}

/** 从名称单元格解析目标块 ID（内容为 {t:"r",v:refId} 的引用） */
function refTargetOf(content: Block | null): DbId | null {
  if (content == null) return null
  const frag = content.content?.find((f) => f.t === "r")
  if (frag == null) return null
  const ref = content.refs?.find((r) => Number(r.id) === Number(frag.v))
  const to = ref?.to ?? content.refs?.[0]?.to
  const n = Number(to)
  return Number.isFinite(n) ? n : null
}

/** 解析单元格文本，占位符视为空 */
function cellText(raw: string): string {
  const t = raw.trim()
  if (t === "" || t === "未绑定" || t === "—" || t === "-") return ""
  return t
}

/** 解析汇总表格，还原各行的漫步配置 */
async function parseSummaryTable(tableId: DbId): Promise<RestoredRow[]> {
  const table = await getBlock(tableId)
  const columns = table?.children?.map((id) => Number(id)) ?? []
  // 列依次为：名称 / 类型 / 有效期 / 快捷键 / 当前漫步截止日期 / 是否有效
  if (columns.length < 4) return []

  const nameColBlock = await getBlock(columns[0])
  const rowCount = (nameColBlock?.children?.length ?? 1) - 1 // 去掉表头
  const rows: RestoredRow[] = []

  for (let i = 1; i <= rowCount; i++) {
    const nameContent = await cellContentBlock(columns[0], i)
    const target = refTargetOf(nameContent)
    if (target == null) continue

    const modeLabel = cellText(
      (await cellContentBlock(columns[1], i))?.text ?? "",
    )
    const ttl = cellText((await cellContentBlock(columns[2], i))?.text ?? "")
    const shortcut = cellText(
      (await cellContentBlock(columns[3], i))?.text ?? "",
    )

    rows.push({
      blockId: String(target),
      name: (nameContent?.text ?? "").trim(),
      modeLabel,
      ttl,
      shortcut: shortcut === "" ? null : shortcut,
    })
  }
  return rows
}

/** 检查快捷键是否已被其他命令占用 */
function occupiedBy(shortcut: string, selfCommandId: string): string | null {
  for (const [command, bound] of Object.entries(orca.state.shortcuts)) {
    if (command === selfCommandId) continue
    if (bound === shortcut) return command
    // 兼容相反方向的映射
    if (command === shortcut && bound != null && bound !== selfCommandId) {
      return bound
    }
  }
  return null
}

/**
 * 从汇总表格恢复漫步配置与快捷键绑定。返回是否发生了冲突
 * （调用方可据此决定是否触发一次同步以更新汇总信息）。
 */
export async function restoreFromSummary(pluginName: string): Promise<boolean> {
  const { tagName } = getConfig(pluginName)
  const tagId = await resolveTagBlockId(tagName)
  if (tagId == null) return false

  const { table } = await findSummaryBlocks(pluginName, tagId)
  if (table == null) return false

  let rows: RestoredRow[]
  try {
    rows = await parseSummaryTable(table)
  } catch (err) {
    console.warn("[super-walker] 解析汇总表格失败:", err)
    return false
  }
  if (rows.length === 0) return false

  const restored: Record<string, WalkConfigEntry> = {}
  let bound = 0

  for (const row of rows) {
    // 目标块还在才恢复
    const target = await getBlock(Number(row.blockId))
    if (target == null) continue

    const name = row.name !== "" ? row.name : `块 ${row.blockId}`
    registerWalkCommand(row.blockId, name)
    restored[row.blockId] = {
      name,
      mode: row.modeLabel === MODE_LABEL_RANDOM ? "random" : "shuffle",
      ttl: row.ttl,
    }

    if (row.shortcut == null) continue
    const commandId = walkCommandId(row.blockId)
    if (shortcutOf(commandId) != null) continue // 已有绑定，不覆盖
    const holder = occupiedBy(row.shortcut, commandId)
    if (holder != null) {
      conflicts.set(row.blockId, "快捷键冲突")
      console.warn(
        `[super-walker] 快捷键 ${row.shortcut} 已被 ${holder} 占用，跳过恢复`,
      )
      continue
    }
    try {
      await orca.shortcuts.assign(row.shortcut, commandId)
      bound++
    } catch (err) {
      console.warn(`[super-walker] 恢复快捷键 ${row.shortcut} 失败:`, err)
    }
  }

  if (Object.keys(restored).length > 0) {
    setWalkConfigs(restored)
    await saveWalkConfigs(pluginName)
  }

  const conflicted = conflicts.size > 0
  orca.notify(
    conflicted ? "warn" : "success",
    `已从汇总信息恢复 ${Object.keys(restored).length} 项配置、${bound} 个快捷键` +
      (conflicted ? `，${conflicts.size} 项快捷键冲突` : ""),
    { title: "超级漫步" },
  )
  return conflicted
}
