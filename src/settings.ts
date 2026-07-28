import type { PluginSettingsSchema } from "./orca"

/** 默认的标记标签名 */
export const DEFAULT_TAG_NAME = "超级漫步"
/** 标签上存放漫步名称的属性名 */
export const NAME_PROPERTY = "名称"
/** 标签上存放漫步类型的属性名 */
export const MODE_PROPERTY = "类型"
/** 标签上存放乱序有效期的属性名 */
export const TTL_PROPERTY = "乱序有效期"

/** 漫步类型属性值：乱序 */
export const MODE_LABEL_SHUFFLE = "乱序"
/** 漫步类型属性值：随机 */
export const MODE_LABEL_RANDOM = "随机"

/** 自动漫步默认间隔（秒） */
export const DEFAULT_AUTO_WALK_INTERVAL = 2
/** 自动漫步间隔范围（秒） */
export const MIN_AUTO_WALK_INTERVAL = 1
export const MAX_AUTO_WALK_INTERVAL = 60

export interface SuperWalkerConfig {
  /** 标记标签名 */
  tagName: string
  /** 是否显示顶栏同步按钮 */
  showSyncButton: boolean
  /** 是否在软件启动时自动扫描一次 */
  autoScanOnStartup: boolean
  /** 是否智能同步：检测无变动时跳过同步 */
  smartSync: boolean
  /** 名称为空时是否使用块 ID 候补生成名称 */
  useIdFallback: boolean
  /** 是否在标签文件内生成汇总内容 */
  generateSummary: boolean
  /** 自动漫步间隔（秒） */
  autoWalkInterval: number
}

export const settingsSchema: PluginSettingsSchema = {
  tagName: {
    label: "标记标签名",
    description: `用于标注漫步查询块的标签名，默认为「${DEFAULT_TAG_NAME}」。修改后同步时将按新标签扫描。`,
    type: "string",
    defaultValue: DEFAULT_TAG_NAME,
  },
  showSyncButton: {
    label: "显示同步按钮",
    description: "关闭后顶栏的同步按钮将隐藏，仍可通过命令面板或快捷键执行同步。",
    type: "boolean",
    defaultValue: true,
  },
  autoScanOnStartup: {
    label: "启动时自动扫描",
    description: "开启后，软件启动时自动扫描标签并更新汇总信息（等同点一次同步按钮）。",
    type: "boolean",
    defaultValue: false,
  },
  smartSync: {
    label: "智能同步",
    description: "开启后，同步时先检测配置有无变动，无变动则跳过更新；关闭后每次同步都完整重建命令与汇总信息。",
    type: "boolean",
    defaultValue: true,
  },
  useIdFallback: {
    label: "使用块 ID 候补生成名称",
    description: "开启后，若标签的「名称」属性为空，将自动使用块 ID 生成漫步名称。",
    type: "boolean",
    defaultValue: true,
  },
  generateSummary: {
    label: "生成汇总内容",
    description: "开启后，同步时在标签文件内生成/更新配置汇总内容（标题、更新时间与表格）。",
    type: "boolean",
    defaultValue: true,
  },
  autoWalkInterval: {
    label: "自动漫步间隔（秒）",
    description: `自动漫步时两次跳转之间的间隔秒数，范围 ${MIN_AUTO_WALK_INTERVAL}～${MAX_AUTO_WALK_INTERVAL} 秒，默认 ${DEFAULT_AUTO_WALK_INTERVAL} 秒；超出范围按就近边界取值。`,
    type: "number",
    defaultValue: DEFAULT_AUTO_WALK_INTERVAL,
  },
}

/** 实时读取插件配置（每次调用都从 orca.state 获取，配置修改后立即生效） */
export function getConfig(pluginName: string): SuperWalkerConfig {
  const settings = orca.state.plugins[pluginName]?.settings ?? {}

  const rawTag = settings.tagName
  const tagName =
    typeof rawTag === "string" && rawTag.trim() !== ""
      ? rawTag.trim()
      : DEFAULT_TAG_NAME

  const showSyncButton = settings.showSyncButton !== false
  const autoScanOnStartup = settings.autoScanOnStartup === true
  const smartSync = settings.smartSync !== false
  const useIdFallback = settings.useIdFallback !== false
  const generateSummary = settings.generateSummary !== false

  // 自动漫步间隔：非法值回退默认，合法值取整并限制在 1～60 秒
  let autoWalkInterval = Number(settings.autoWalkInterval)
  if (!Number.isFinite(autoWalkInterval) || autoWalkInterval <= 0) {
    autoWalkInterval = DEFAULT_AUTO_WALK_INTERVAL
  }
  autoWalkInterval = Math.min(
    MAX_AUTO_WALK_INTERVAL,
    Math.max(MIN_AUTO_WALK_INTERVAL, Math.round(autoWalkInterval)),
  )

  return {
    tagName,
    showSyncButton,
    autoScanOnStartup,
    smartSync,
    useIdFallback,
    generateSummary,
    autoWalkInterval,
  }
}

export async function setupSettings(pluginName: string) {
  await orca.plugins.setSettingsSchema(pluginName, settingsSchema)
}
