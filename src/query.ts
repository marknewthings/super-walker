import type { Block } from "./orca"
import { getBlock, getRepr, normalizeDbId } from "./blocks"

/**
 * 从查询块的 _repr 中提取查询描述。
 * 查询块 repr 形如 { type: "query", q: <QueryDescription2 或条件组> }，
 * 这里做归一化：若取到的是条件组（带 kind/conditions），包一层 QueryDescription2。
 * 注意：repr 可能来自 orca.state（Valtio Proxy），必须深拷贝成纯对象，
 * 否则 invokeBackend 的 IPC 序列化会报「An object could not be cloned」。
 */
function extractQueryDesc(block: Block): Record<string, unknown> | null {
  const repr = getRepr(block)
  if (repr == null) return null
  const type = String(repr.type ?? "")
  if (!type.includes("query")) return null

  for (const key of ["q", "query", "desc"]) {
    const v = repr[key]
    if (v == null || typeof v !== "object") continue
    const o = v as Record<string, unknown>
    let desc: Record<string, unknown>
    if (o.kind != null && Array.isArray(o.conditions)) {
      // 是条件组，补上 repr 上可能平铺的其他查询参数
      desc = { q: o }
      for (const k of ["sort", "excludeId", "tagName", "randomSeed"]) {
        if (repr[k] != null) desc[k] = repr[k]
      }
    } else {
      desc = o
    }
    return toPlain(desc)
  }
  return null
}

/** 深拷贝为纯 JSON 对象，剥离 Proxy、函数等不可序列化内容 */
function toPlain(
  desc: Record<string, unknown>,
): Record<string, unknown> | null {
  try {
    return JSON.parse(JSON.stringify(desc)) as Record<string, unknown>
  } catch (err) {
    console.warn("[super-walker] 查询描述序列化失败:", err)
    return null
  }
}

/** 归一化查询后端返回的结果列表 */
function normalizeResultList(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  if (raw != null && typeof raw === "object") {
    const o = raw as Record<string, unknown>
    for (const key of ["blocks", "results", "items", "rows", "data"]) {
      if (Array.isArray(o[key])) return o[key] as unknown[]
    }
  }
  return []
}

/** 把任意形态的错误对象转成可读文本（后端可能抛非 Error 对象） */
export function errText(err: unknown): string {
  if (err instanceof Error) return err.message || String(err)
  if (typeof err === "string" && err !== "") return err
  try {
    const s = JSON.stringify(err)
    if (s != null && s !== "{}" && s !== "null") return s
  } catch {
    // 忽略序列化失败
  }
  return String(err)
}

/**
 * 实例化一次查询：执行配置块（查询块）中的查询，分页取回全部结果块 ID。
 * 返回去重后的 ID 列表（已排除配置块本身）。
 */
export async function queryBlockIds(configBlockId: string): Promise<string[]> {
  const block = await getBlock(Number(configBlockId))
  if (block == null) {
    throw new Error(`配置块 ${configBlockId} 不存在`)
  }
  const desc = extractQueryDesc(block)
  if (desc == null) {
    throw new Error(`块 ${configBlockId} 不是查询块或查询条件为空`)
  }

  // 去掉展示相关参数，仅取结果集本身
  delete desc.asTable
  delete desc.asCalendar
  delete desc.stats
  delete desc.groupBy
  delete desc.group
  delete desc.page
  delete desc.pageSize

  const pageSize = 200
  const ids: string[] = []
  const seen = new Set<string>()

  // 分页拉取（page 从 1 开始），防御性限制最多 50 页
  for (let page = 1; page <= 50; page++) {
    let raw: unknown
    const payload = { ...desc, page, pageSize }
    try {
      raw = await orca.invokeBackend("query", payload)
    } catch (err) {
      console.error(
        "[super-walker] 执行查询失败:",
        err,
        "查询参数:",
        JSON.stringify(payload),
      )
      throw new Error(`执行查询失败：${errText(err)}`)
    }
    const list = normalizeResultList(raw)
    let added = 0
    for (const item of list) {
      const id = normalizeDbId(item)
      if (id == null) continue
      const key = String(id)
      if (key === String(configBlockId) || seen.has(key)) continue
      seen.add(key)
      ids.push(key)
      added++
    }
    // 结果不满一页，或整页都是重复数据（兼容不支持分页的后端），停止拉取
    if (list.length < pageSize || added === 0) break
  }

  return ids
}
