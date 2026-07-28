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

/** 读取块：优先 state，缺失时走后端 */
export async function getBlock(id: DbId | null): Promise<Block | null> {
  if (id == null) return null
  const n = Number(id)
  if (!Number.isFinite(n)) return null
  const cached = orca.state.blocks[n]
  if (cached != null) return cached as Block
  try {
    const raw = await orca.invokeBackend("get-block", n)
    return (raw as Block) ?? null
  } catch {
    return null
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
