import { getConfig, setupSettings } from "./settings"
import {
  getWalkConfigs,
  loadLastActiveId,
  loadOpenModeOverride,
  loadTrips,
  loadWalkConfigs,
} from "./store"
import {
  initWalkCommands,
  registerWalkCommand,
  unregisterWalkCommand,
} from "./walks"
import {
  endAllTrips,
  initTrips,
  startAutoWalk,
  stopAutoWalk,
  toggleOpenMode,
} from "./trips"
import { ensureTagExists } from "./tag"
import { restoreFromSummary } from "./restore"
import { syncWalks } from "./sync"
import { setupHeadbar, teardownHeadbar } from "./headbar"

let pluginName = ""

export async function load(name: string) {
  pluginName = name

  await setupSettings(pluginName)

  // 启动时确保标签与「名称」「类型」「乱序有效期」属性存在
  try {
    await ensureTagExists(pluginName)
  } catch (err) {
    console.warn("[super-walker] 启动检查标签失败:", err)
  }

  // 恢复已保存的漫步配置、之旅与状态
  initWalkCommands(pluginName)
  initTrips(pluginName)
  await loadTrips(pluginName)
  await loadLastActiveId(pluginName)
  await loadOpenModeOverride(pluginName)

  const hadData = await loadWalkConfigs(pluginName)
  let conflicted = false
  if (!hadData) {
    // 初始运行：尝试从已有汇总信息恢复配置与快捷键绑定
    try {
      conflicted = await restoreFromSummary(pluginName)
    } catch (err) {
      console.warn("[super-walker] 从汇总信息恢复失败:", err)
    }
  }
  for (const [blockId, entry] of Object.entries(getWalkConfigs())) {
    registerWalkCommand(blockId, entry.name)
  }

  // 注册全局命令
  orca.commands.registerCommand(
    `${pluginName}.sync`,
    () => syncWalks(pluginName),
    "更新超级漫步配置",
  )
  orca.commands.registerCommand(
    `${pluginName}.endAllTrips`,
    () => endAllTrips(),
    "结束所有的漫步之旅",
  )
  orca.commands.registerCommand(
    `${pluginName}.toggleOpenMode`,
    () => toggleOpenMode(),
    "切换打开漫步的方式",
  )
  orca.commands.registerCommand(
    `${pluginName}.startAutoWalk`,
    () => startAutoWalk(),
    "开启自动漫步最近之旅",
  )
  orca.commands.registerCommand(
    `${pluginName}.stopAutoWalk`,
    () => stopAutoWalk(),
    "关闭自动漫步最近之旅",
  )

  setupHeadbar(pluginName)

  // 启动时自动扫描（延迟等待应用状态就绪）；
  // 恢复时发现快捷键冲突时也需同步一次以把冲突写入汇总信息
  if (getConfig(pluginName).autoScanOnStartup || conflicted) {
    setTimeout(() => {
      syncWalks(pluginName, true).catch((err) =>
        console.warn("[super-walker] 启动自动扫描失败:", err),
      )
    }, 3000)
  }

  console.log(`[super-walker] ${pluginName} 已加载`)
}

export async function unload() {
  stopAutoWalk(true)
  teardownHeadbar(pluginName)
  orca.commands.unregisterCommand(`${pluginName}.sync`)
  orca.commands.unregisterCommand(`${pluginName}.endAllTrips`)
  orca.commands.unregisterCommand(`${pluginName}.toggleOpenMode`)
  orca.commands.unregisterCommand(`${pluginName}.startAutoWalk`)
  orca.commands.unregisterCommand(`${pluginName}.stopAutoWalk`)
  // 注销漫步命令但保留快捷键绑定与持久化数据
  for (const blockId of Object.keys(getWalkConfigs())) {
    await unregisterWalkCommand(blockId, false)
  }
  console.log(`[super-walker] ${pluginName} 已卸载`)
}
