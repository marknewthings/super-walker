import type { Block, DbId } from "./orca"

/** 把后端返回的各种形态归一化为 DbId */
export function normalizeDbId(raw: unknown): DbId | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw
  if (typeof raw === "string" && raw !== "" && Number.isFinite(Number(raw))) {
    return Number(raw)
  }
  if (
    raw != null &&
    typeof raw === "object" &&
    "id" in (raw as Record<string, unknown>)
  ) {
    return normalizeDbId((raw as Record<string, unknown>).id)
  }
  return null
}

/** 读取块：优先 state，缺失时走后端并回写 state（编辑器命令依赖前端 state） */
export async function getBlock(id: DbId | null): Promise<Block | null> {
  if (id == null) return null
  const n = Number(id)
  if (!Number.isFinite(n)) return null
  const cached = orca.state.blocks[n]
  if (cached != null) return cached as Block
  try {
    const raw = await orca.invokeBackend("get-block", n)
    const block = (raw as Block) ?? null
    if (block != null) {
      orca.state.blocks[n] = block
    }
    return block
  } catch {
    return null
  }
}

/**
 * 把一批块预加载进前端 state（缺失的才取）。
 * core.editor.* 命令内部从 orca.state.blocks 查块，
 * 启动时相关页面未打开、块不在 state 会导致命令内部报错。
 */
export async function ensureBlocksInState(ids: (DbId | number)[]) {
  const missing = ids
    .map((id) => Number(id))
    .filter((n) => Number.isFinite(n) && orca.state.blocks[n] == null)
  if (missing.length === 0) return
  try {
    const raw = await orca.invokeBackend("get-blocks", missing)
    for (const block of (raw as Block[]) ?? []) {
      if (block == null) continue
      const n = Number(block.id)
      if (Number.isFinite(n) && orca.state.blocks[n] == null) {
        orca.state.blocks[n] = block
      }
    }
  } catch (err) {
    console.warn("[super-walker] 预加载块失败:", err)
  }
}

/** 读取块的 repr（存于 properties 中的 _repr 属性） */
export function getRepr(block: Block | null): Record<string, unknown> | null {
  if (block == null) return null
  const prop = block.properties?.find((p) => p.name === "_repr")
  return prop?.value != null && typeof prop.value === "object"
    ? (prop.value as Record<string, unknown>)
    : null
}
