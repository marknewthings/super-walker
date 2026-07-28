import type { DbId } from "./orca"
import { walk } from "./trips"

let pluginName = ""

export function initWalkCommands(name: string) {
  pluginName = name
}

export function walkCommandId(blockId: DbId | string): string {
  return `${pluginName}.walk.${blockId}`
}

/** 为一个漫步配置注册「漫步 xx」命令（用户可在快捷键设置中绑定） */
export function registerWalkCommand(blockId: DbId | string, name: string) {
  const id = walkCommandId(blockId)
  if (orca.state.commands[id] == null) {
    orca.commands.registerCommand(
      id,
      () => walk(String(blockId)),
      `超级漫步: 漫步「${name}」`,
    )
  }
}

/**
 * 注销一个漫步配置的命令。
 * clearShortcut 为 true 时会同时清除用户绑定的快捷键（用于配置被移除）；
 * 为 false 时保留绑定（用于改名重注册或插件卸载）。
 */
export async function unregisterWalkCommand(
  blockId: DbId | string,
  clearShortcut: boolean,
) {
  const id = walkCommandId(blockId)
  if (clearShortcut) {
    try {
      // 不依赖映射方向判断，直接解绑（未绑定时调用无副作用）
      await orca.shortcuts.assign("", id)
    } catch (err) {
      console.warn("[super-walker] 清除快捷键绑定失败:", err)
    }
  }
  if (orca.state.commands[id] != null) {
    orca.commands.unregisterCommand(id)
  }
}

/**
 * 清理本插件残留的无效快捷键绑定：
 * 命令因异常丢失配置或被移除后不会再注册，
 * 但用户绑定的快捷键仍留在数据库里，需要主动解绑。
 * keepIds 为本次扫描仍存在的目标命令 ID：即使暂时无效、
 * 命令未注册，绑定也必须保留，不能当残留清理。
 * 返回清理条数。
 */
export async function cleanupStaleShortcuts(
  keepIds?: Set<string>,
): Promise<number> {
  if (pluginName === "") return 0
  const prefix = `${pluginName}.`
  let cleaned = 0
  for (const [key, value] of Object.entries(orca.state.shortcuts)) {
    // 正向：命令 ID -> 快捷键；兜底兼容相反方向的映射
    const commandId = key.startsWith(prefix)
      ? key
      : typeof value === "string" && value.startsWith(prefix)
        ? value
        : null
    if (commandId == null) continue
    if (keepIds?.has(commandId)) continue
    if (orca.state.commands[commandId] != null) continue
    try {
      await orca.shortcuts.assign("", commandId)
      cleaned++
    } catch (err) {
      console.warn("[super-walker] 清理无效快捷键失败:", commandId, err)
    }
  }
  if (cleaned > 0) {
    console.warn(`[super-walker] 已清理 ${cleaned} 条无效的快捷键绑定`)
  }
  return cleaned
}
