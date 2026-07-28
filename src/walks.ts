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
      // orca.state.shortcuts 以命令 ID 为键、快捷键为值
      if (orca.state.shortcuts[id] != null) {
        await orca.shortcuts.assign("", id)
      }
    } catch (err) {
      console.warn("[super-walker] 清除快捷键绑定失败:", err)
    }
  }
  if (orca.state.commands[id] != null) {
    orca.commands.unregisterCommand(id)
  }
}
