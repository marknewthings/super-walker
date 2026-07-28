import type { Block, ContentFragment, DbId } from "./orca"
import type { ScanEntry } from "./sync"
import { getBlock, getRepr } from "./blocks"
import {
  loadSummaryBlockIds,
  saveSummaryBlockIds,
  type SummaryBlockIds,
} from "./store"
import { walkCommandId } from "./walks"
import { activeTripOf } from "./trips"

/**
 * 汇总信息结构（标签页下）：
 *   - H3 标题「配置汇总」
 *     - 正常文字「更新时间：xxx」
 *     - 汇总表格（table2 块 > 列块 > 单元格块 > 内容块）
 * 更新策略：插件数据记录三个块 ID，存在则就地更新内容；
 * 不全时查找/重建缺失的块，而不是每次删除重建。
 */

export const SUMMARY_TITLE = "配置汇总"
const TIME_PREFIX = "更新时间："

const TABLE_REPR = { type: "table2", hal: {}, val: {}, sp: {} }
const HEADING3_REPR = { type: "heading", level: 3 }
const REF_TYPE_INLINE = 1

function text(v: string): ContentFragment[] {
  return [{ t: "t", v }]
}

/** 在 refBlock 下插入子块（lastChild），返回新块 ID */
async function insert(
  refBlockId: DbId,
  content?: ContentFragment[],
  repr?: Record<string, unknown>,
): Promise<DbId | null> {
  const refBlock = await getBlock(refBlockId)
  if (refBlock == null) return null
  const raw = await orca.commands.invokeEditorCommand(
    "core.editor.insertBlock",
    null,
    refBlock,
    "lastChild",
    content ?? null,
    repr ?? undefined,
  )
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

async function setContent(blockId: DbId, content: ContentFragment[]) {
  await orca.commands.invokeEditorCommand(
    "core.editor.setBlocksContent",
    null,
    [{ id: Number(blockId), content }],
    false,
  )
}

/** 向表格追加一列；cells 为该列从表头到各数据行的内容，返回各单元格内容块 ID */
async function addColumn(
  tableId: DbId,
  cells: ContentFragment[][],
): Promise<(DbId | null)[]> {
  const contentIds: (DbId | null)[] = []
  const columnId = await insert(tableId)
  if (columnId == null) return cells.map(() => null)
  for (const cell of cells) {
    const cellId = await insert(columnId)
    if (cellId == null) {
      contentIds.push(null)
      continue
    }
    contentIds.push(await insert(cellId, cell))
  }
  return contentIds
}

/** 把内容块换成指向目标块的引用链接 */
async function linkContentToBlock(contentId: DbId, targetId: DbId | string) {
  const target = Number(targetId)
  if (!Number.isFinite(target)) return
  const refId = await orca.commands.invokeEditorCommand(
    "core.editor.createRef",
    null,
    contentId,
    target,
    REF_TYPE_INLINE,
  )
  if (refId == null) return
  await setContent(contentId, [{ t: "r", v: refId }])
}

/** 查询命令绑定的快捷键（orca.state.shortcuts 以命令 ID 为键、快捷键为值） */
export function shortcutOf(commandId: string): string | null {
  const direct = orca.state.shortcuts[commandId]
  if (typeof direct === "string" && direct !== "") return direct
  // 兜底：兼容相反方向的映射
  for (const [key, value] of Object.entries(orca.state.shortcuts)) {
    if (value === commandId && key !== "") return key
  }
  return null
}

/** 查询某漫步配置绑定的快捷键 */
export function walkShortcutOf(blockId: DbId | string): string | null {
  return shortcutOf(walkCommandId(blockId))
}

/** 在父块的子块中查找符合条件的块 */
async function findChild(
  parentId: DbId,
  match: (block: Block) => boolean,
): Promise<DbId | null> {
  const parent = await getBlock(parentId)
  if (parent == null || !Array.isArray(parent.children)) return null
  for (const childId of parent.children) {
    const child = await getBlock(childId)
    if (child != null && match(child)) return Number(child.id)
  }
  return null
}

function isSummaryHeading(block: Block): boolean {
  const repr = getRepr(block)
  return (
    repr?.type === "heading" &&
    (block.text ?? "").trim() === SUMMARY_TITLE
  )
}

/**
 * 只查找（不创建）现有汇总块：先按记录的 ID，缺失时在标签页下搜索。
 * 记录的块必须仍属于当前标签（校验父块归属）才可复用，
 * 防止标签被更换后把汇总写到旧标签文件里。
 */
export async function findSummaryBlocks(
  pluginName: string,
  tagId: DbId,
): Promise<SummaryBlockIds> {
  const ids = await loadSummaryBlockIds(pluginName)

  // 标题块：存在且父块是当前标签才复用
  const headingBlock = await getBlock(ids.heading)
  let heading =
    headingBlock != null && Number(headingBlock.parent) === Number(tagId)
      ? ids.heading
      : null
  if (heading == null) {
    heading = await findChild(tagId, isSummaryHeading)
  }

  let time: DbId | null = null
  let table: DbId | null = null
  if (heading != null) {
    // 时间/表格块：存在且父块是当前标题块才复用
    const timeBlock = await getBlock(ids.time)
    if (timeBlock != null && Number(timeBlock.parent) === Number(heading)) {
      time = ids.time
    }
    const tableBlock = await getBlock(ids.table)
    if (tableBlock != null && Number(tableBlock.parent) === Number(heading)) {
      table = ids.table
    }
    if (time == null) {
      time = await findChild(heading, (b) =>
        (b.text ?? "").includes(TIME_PREFIX),
      )
    }
    if (table == null) {
      table = await findChild(heading, (b) => getRepr(b)?.type === "table2")
    }
  }
  return { heading, time, table }
}

/**
 * 若数据库记录的汇总块已不属于当前标签（标签被更换），
 * 删除这些旧块并清空记录；之后的 writeSummary 会在新标签下重新生成。
 * 返回是否执行了清理。
 */
export async function discardStaleSummaryBlocks(
  pluginName: string,
  tagId: DbId,
): Promise<boolean> {
  const ids = await loadSummaryBlockIds(pluginName)

  // 判断归属：标题块的父块、或时间/表格块的祖父块，是否为当前标签
  let stale = false
  const headingBlock = await getBlock(ids.heading)
  if (headingBlock != null) {
    stale = Number(headingBlock.parent) !== Number(tagId)
  } else {
    for (const id of [ids.time, ids.table]) {
      const block = await getBlock(id)
      if (block == null) continue
      const parent = await getBlock(block.parent ?? null)
      if (parent == null || Number(parent.parent) !== Number(tagId)) {
        stale = true
        break
      }
    }
  }
  if (!stale) return false

  // 先删标题块（其下时间/表格块会连带删除），再兜底删残留的块
  for (const id of [ids.heading, ids.time, ids.table]) {
    if (id == null) continue
    if ((await getBlock(id)) == null) continue
    try {
      await orca.commands.invokeEditorCommand(
        "core.editor.deleteBlocks",
        null,
        [Number(id)],
      )
    } catch (err) {
      console.warn("[super-walker] 删除旧汇总块失败:", err)
    }
  }
  await saveSummaryBlockIds(pluginName, {
    heading: null,
    time: null,
    table: null,
  })
  return true
}

/**
 * 确保汇总三个块存在：
 * 三个都有记录且存在则直接复用；否则查找「配置汇总」块，
 * 找不到就重建，再在其下补齐时间块与表格块。
 */
async function ensureSummaryBlocks(
  pluginName: string,
  tagId: DbId,
): Promise<SummaryBlockIds | null> {
  const found = await findSummaryBlocks(pluginName, tagId)
  let { heading, time, table } = found

  if (heading == null) {
    heading = await insert(tagId, text(SUMMARY_TITLE), HEADING3_REPR)
    if (heading == null) return null
    // 旧标题丢了，其下的时间/表格块也视为无效
    time = null
    table = null
  }
  if (time == null) {
    time = await insert(heading, text(TIME_PREFIX))
  }
  if (table == null) {
    table = await insert(heading, undefined, TABLE_REPR)
  }

  const ids: SummaryBlockIds = { heading, time, table }
  await saveSummaryBlockIds(pluginName, ids)
  return ids
}

/** 清空表格的所有列 */
async function clearTable(tableId: DbId) {
  const table = await getBlock(tableId)
  if (table == null || !Array.isArray(table.children)) return
  const columns = table.children.map((id) => Number(id)).filter(Number.isFinite)
  if (columns.length === 0) return
  await orca.commands.invokeEditorCommand(
    "core.editor.deleteBlocks",
    null,
    columns,
  )
}

/** 状态列文本：有效 / 无效：原因 */
function statusText(entry: ScanEntry): string {
  if (!entry.valid) {
    return entry.reason != null && entry.reason !== ""
      ? `无效：${entry.reason}`
      : "无效"
  }
  return "有效"
}

/** 当前漫步截止日期列文本：有活跃之旅显示截止时间，没有留空 */
function tripDeadlineText(entry: ScanEntry): string {
  if (!entry.valid) return ""
  const trip = activeTripOf(entry.blockId)
  if (trip == null) return ""
  return new Date(trip.endsAt).toLocaleString()
}

/** 更新（或重建）标签页下的汇总信息 */
export async function writeSummary(
  pluginName: string,
  tagId: DbId,
  entries: ScanEntry[],
) {
  const ids = await ensureSummaryBlocks(pluginName, tagId)
  if (ids == null || ids.table == null) {
    throw new Error("创建汇总块失败")
  }

  // 更新时间
  if (ids.time != null) {
    await setContent(
      ids.time,
      text(`${TIME_PREFIX}${new Date().toLocaleString()}`),
    )
  }

  // 清空并重建表格列
  await clearTable(ids.table)

  const nameColumnIds = await addColumn(ids.table, [
    text("名称"),
    ...entries.map((e) =>
      text(e.name !== "" ? e.name : `（块 ${e.blockId}）`),
    ),
  ])
  await addColumn(ids.table, [
    text("类型"),
    ...entries.map((e) => text(e.modeLabel !== "" ? e.modeLabel : "—")),
  ])
  await addColumn(ids.table, [
    text("有效期"),
    ...entries.map((e) => text(e.ttl !== "" ? e.ttl : "—")),
  ])
  await addColumn(ids.table, [
    text("快捷键"),
    ...entries.map((e) => {
      if (!e.valid) return text("—")
      return text(walkShortcutOf(e.blockId) ?? "未绑定")
    }),
  ])
  await addColumn(ids.table, [
    text("当前漫步截止日期"),
    ...entries.map((e) => text(tripDeadlineText(e))),
  ])
  await addColumn(ids.table, [
    text("是否有效"),
    ...entries.map((e) => text(statusText(e))),
  ])

  // 名称列的数据单元格换成指向查询块的引用链接（跳过表头）
  for (let i = 0; i < entries.length; i++) {
    const contentId = nameColumnIds[i + 1]
    if (contentId == null) continue
    try {
      await linkContentToBlock(contentId, entries[i].blockId)
    } catch (err) {
      console.warn("[super-walker] 生成引用链接失败:", err)
    }
  }
}
