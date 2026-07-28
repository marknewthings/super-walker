import type { Block, ContentFragment, DbId } from "./orca"
import type { ScanEntry } from "./sync"
import { ensureBlocksInState, getBlock, getRepr } from "./blocks"
import {
  getConfig,
  MODE_LABEL_RANDOM,
  MODE_LABEL_SHUFFLE,
  MODE_PROPERTY,
  NAME_PROPERTY,
  TTL_PROPERTY,
} from "./settings"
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
 *   - H3 标题「功能和技巧」
 *     - 纯文字使用说明（概念、打标签、同步、开关、快捷键）
 * 更新策略：插件数据记录各块 ID，存在则就地更新内容；
 * 不全时查找/重建缺失的块，而不是每次删除重建。
 */

export const SUMMARY_TITLE = "配置汇总"
export const TIPS_TITLE = "功能和技巧"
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

/** 把内容块换成指向目标块的引用链接；alias 非空时作为引用的外显别名 */
async function linkContentToBlock(
  contentId: DbId,
  targetId: DbId | string,
  alias?: string,
) {
  const target = Number(targetId)
  if (!Number.isFinite(target)) return
  // 目标块可能仅来自后端扫描、不在前端 state，先预加载
  await ensureBlocksInState([target])
  const refId = await orca.commands.invokeEditorCommand(
    "core.editor.createRef",
    null,
    contentId,
    target,
    REF_TYPE_INLINE,
    alias != null && alias !== "" ? alias : undefined,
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

/** 递归把某块的后代预加载进前端 state（删除/编辑命令依赖 state 中的块） */
async function preloadDescendants(rootId: DbId, depth = 3) {
  let level: number[] = [Number(rootId)]
  for (let d = 0; d < depth; d++) {
    const next: number[] = []
    for (const id of level) {
      const block = await getBlock(id)
      if (block == null || !Array.isArray(block.children)) continue
      next.push(...block.children.map(Number).filter(Number.isFinite))
    }
    if (next.length === 0) return
    await ensureBlocksInState(next)
    level = next
  }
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

function isTipsHeading(block: Block): boolean {
  const repr = getRepr(block)
  return (
    repr?.type === "heading" &&
    (block.text ?? "").trim() === TIPS_TITLE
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

  // 功能和技巧标题块：存在且父块是当前标签才复用
  const tipsBlock = await getBlock(ids.tips)
  let tips =
    tipsBlock != null && Number(tipsBlock.parent) === Number(tagId)
      ? ids.tips
      : null
  if (tips == null) {
    tips = await findChild(tagId, isTipsHeading)
  }

  return { heading, time, table, tips }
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

  // 判断归属：汇总/技巧标题块的父块、或时间/表格块的祖父块，是否为当前标签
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
  if (!stale) {
    const tipsBlock = await getBlock(ids.tips)
    if (tipsBlock != null && Number(tipsBlock.parent) !== Number(tagId)) {
      stale = true
    }
  }
  if (!stale) return false

  // 先删标题块（其下时间/表格块会连带删除），再兜底删残留的块
  for (const id of [ids.heading, ids.tips, ids.time, ids.table]) {
    if (id == null) continue
    if ((await getBlock(id)) == null) continue
    try {
      await preloadDescendants(id)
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
    tips: null,
  })
  return true
}

/**
 * 确保汇总各块存在：
 * 都有记录且存在则直接复用；否则查找「配置汇总」「功能和技巧」块，
 * 找不到就重建，再在汇总标题下补齐时间块与表格块。
 */
async function ensureSummaryBlocks(
  pluginName: string,
  tagId: DbId,
): Promise<SummaryBlockIds | null> {
  const found = await findSummaryBlocks(pluginName, tagId)
  let { heading, time, table, tips } = found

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
  if (tips == null) {
    tips = await insert(tagId, text(TIPS_TITLE), HEADING3_REPR)
  }

  const ids: SummaryBlockIds = { heading, time, table, tips }
  await saveSummaryBlockIds(pluginName, ids)
  return ids
}

/** 清空表格的所有列 */
async function clearTable(tableId: DbId) {
  const table = await getBlock(tableId)
  if (table == null || !Array.isArray(table.children)) return
  const columns = table.children.map((id) => Number(id)).filter(Number.isFinite)
  if (columns.length === 0) return
  // 列及其下单元格/内容块可能不在前端 state，删除前预加载
  await preloadDescendants(tableId)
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

/** 当前漫步截止日期列文本：乱序且有活跃之旅时显示截止时间；
 * 随机类型不生成漫步之旅，恒为空 */
function tripDeadlineText(entry: ScanEntry): string {
  if (!entry.valid) return ""
  if (entry.modeLabel === MODE_LABEL_RANDOM) return ""
  const trip = activeTripOf(entry.blockId)
  if (trip == null) return ""
  return new Date(trip.endsAt).toLocaleString()
}

/** 有效期列文本：随机类型没有有效期概念，填了也标注无效 */
function ttlText(entry: ScanEntry): string {
  if (entry.ttl === "") return "—"
  if (entry.modeLabel === MODE_LABEL_RANDOM) return `${entry.ttl}（无效）`
  return entry.ttl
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
    ...entries.map((e) => text(ttlText(e))),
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

  // 名称列的数据单元格换成指向查询块的引用链接（跳过表头），
  // 外显内容使用标签的名称属性而非查询块文本
  for (let i = 0; i < entries.length; i++) {
    const contentId = nameColumnIds[i + 1]
    if (contentId == null) continue
    try {
      await linkContentToBlock(contentId, entries[i].blockId, entries[i].name)
    } catch (err) {
      console.warn("[super-walker] 生成引用链接失败:", err)
    }
  }

  // 更新「功能和技巧」栏目
  if (ids.tips != null) {
    try {
      await writeTips(pluginName, ids.tips)
    } catch (err) {
      console.warn("[super-walker] 生成功能和技巧失败:", err)
    }
  }
}

/** 全局命令的快捷键描述：命令名（已绑定键 / 未绑定） */
function commandShortcutText(pluginName: string): string {
  const commands: [string, string][] = [
    [`${pluginName}.sync`, "更新超级漫步配置"],
    [`${pluginName}.endAllTrips`, "结束所有的漫步之旅"],
    [`${pluginName}.toggleAutoWalk`, "开启或关闭自动漫步最近之旅"],
  ]
  return commands
    .map(([id, name]) => `「${name}」（${shortcutOf(id) ?? "未绑定"}）`)
    .join("、")
}

/** 重建「功能和技巧」标题下的纯文字使用说明 */
async function writeTips(pluginName: string, tipsId: DbId) {
  const { tagName } = getConfig(pluginName)

  const lines = [
    `1. 概念介绍：超级漫步把打了「${tagName}」标签的查询块变成可漫步的目标清单，每次漫步从查询结果中跳转一条。类型分两种：「${MODE_LABEL_RANDOM}」每次重新执行查询并随机跳一条；「${MODE_LABEL_SHUFFLE}」把结果打乱成清单后按顺序依次访问，直到全部访问完或超过有效期。从开启到结束的一轮称为一次「漫步之旅」。`,
    `2. 打标签流程：给查询块打上「${tagName}」标签，并在标签属性中填写「${NAME_PROPERTY}」（必填且不可重复）与「${MODE_PROPERTY}」（${MODE_LABEL_RANDOM}/${MODE_LABEL_SHUFFLE}）；${MODE_LABEL_SHUFFLE}类型还必须填「${TTL_PROPERTY}」，格式为正整数加单位，单位仅支持 m（分钟）/ h（小时）/ d（天），如 30m / 20h / 1d，不能含小数、空格或其他字符；${MODE_LABEL_RANDOM}类型每次都拉取最新查询结果，没有有效期概念也不生成漫步之旅清单，填写的有效期不生效。只有查询块才会被收录。`,
    `3. 同步配置：点击顶栏的漫步按钮（或执行「更新超级漫步配置」命令）扫描标签，生成漫步命令并更新本页汇总；配置无变动时会自动跳过。也可在插件设置中开启「启动时自动扫描」。`,
    `4. 漫步手动开启、关闭：鼠标悬停顶栏漫步按钮 1 秒弹出菜单，菜单项会按类型区分：${MODE_LABEL_RANDOM}类型显示「随机漫步 xx」（每次重新随机跳一条）；${MODE_LABEL_SHUFFLE}类型未开启时显示「开启乱序漫步 xx」、进行中显示「继续乱序漫步 xx」。也可给每条漫步的「漫步「xx」」命令绑定快捷键后一键漫步；菜单底部的「结束所有的漫步之旅」可随时关闭全部之旅。另有自动漫步：按设置的间隔秒数对最近活跃的之旅自动连续跳转（乱序之旅查询结果为空时自动结束）。`,
    `5. 所有快捷键：全局命令——${commandShortcutText(pluginName)}；各漫步配置专属命令的绑定情况见上方汇总表格的「快捷键」列，均可在 设置 → 快捷键 中搜索「超级漫步」修改。`,
  ]

  // 清空旧内容后重建（快捷键绑定会变，每次同步刷新）
  const tipsBlock = await getBlock(tipsId)
  if (tipsBlock == null) return
  const children = (tipsBlock.children ?? [])
    .map((id) => Number(id))
    .filter(Number.isFinite)
  if (children.length > 0) {
    await preloadDescendants(tipsId)
    await orca.commands.invokeEditorCommand(
      "core.editor.deleteBlocks",
      null,
      children,
    )
  }
  for (const line of lines) {
    await insert(tipsId, text(line))
  }
}
