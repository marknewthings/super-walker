import type { DbId } from "./orca"
import { getBlock, normalizeDbId } from "./blocks"
import {
  getConfig,
  MODE_LABEL_RANDOM,
  MODE_LABEL_SHUFFLE,
  MODE_PROPERTY,
  NAME_PROPERTY,
  TTL_PROPERTY,
} from "./settings"

/** 按别名（标签名）查询块 ID，不存在返回 null */
export async function resolveTagBlockId(tagName: string): Promise<DbId | null> {
  try {
    const raw = await orca.invokeBackend("get-blockid-by-alias", tagName)
    return normalizeDbId(raw)
  } catch (err) {
    console.warn("[super-walker] 查询标签块失败:", err)
    return null
  }
}

/**
 * 确保配置的标签存在：
 * 1. 不存在则在根级创建一个块并设置别名；
 * 2. 标签块上确保有「名称」「乱序有效期」文本属性与「类型」单选属性定义。
 * 返回标签块 ID（失败返回 null）。
 */
export async function ensureTagExists(pluginName: string): Promise<DbId | null> {
  const { tagName } = getConfig(pluginName)

  let tagId = await resolveTagBlockId(tagName)

  if (tagId == null) {
    try {
      const newId = await orca.commands.invokeEditorCommand(
        "core.editor.insertBlock",
        null,
        null,
        null,
        [{ t: "t", v: tagName }],
      )
      tagId = normalizeDbId(newId)
      if (tagId == null) {
        console.warn("[super-walker] 创建标签块失败: 未返回块 ID")
        return null
      }
      await orca.commands.invokeEditorCommand(
        "core.editor.createAlias",
        null,
        tagName,
        tagId,
      )
      // 新建标签时统一设置漫步图标（_icon 属性，PropType.Text = 1）
      try {
        await orca.commands.invokeEditorCommand(
          "core.editor.setProperties",
          null,
          [tagId],
          [{ name: "_icon", type: 1, value: "ti ti-walk" }],
        )
      } catch (err) {
        console.warn("[super-walker] 设置标签图标失败:", err)
      }
      orca.notify("success", `已自动创建标签「${tagName}」`, {
        title: "超级漫步",
      })
    } catch (err) {
      console.error("[super-walker] 创建标签失败:", err)
      orca.notify("error", `创建标签「${tagName}」失败`, {
        title: "超级漫步",
      })
      return null
    }
  }

  // 确保标签上有「名称」「乱序有效期」文本属性（PropType.Text = 1）
  // 与「类型」单选属性（PropType.TextChoices = 6，可选项：随机/乱序，默认随机）
  try {
    const block = await getBlock(tagId)
    const modeTypeArgs = {
      subType: "single",
      choices: [MODE_LABEL_RANDOM, MODE_LABEL_SHUFFLE],
      defaultEnabled: true,
      default: MODE_LABEL_RANDOM,
    }
    const defs: Record<string, unknown>[] = []
    for (const name of [NAME_PROPERTY, TTL_PROPERTY]) {
      if (!block?.properties?.some((p) => p.name === name)) {
        defs.push({ name, type: 1 })
      }
    }
    // 类型属性不存在，或此前建成了文本类型，都重设为单选
    const modeProp = block?.properties?.find((p) => p.name === MODE_PROPERTY)
    if (modeProp == null || modeProp.type !== 6) {
      defs.push({ name: MODE_PROPERTY, type: 6, typeArgs: modeTypeArgs })
    }
    if (defs.length > 0) {
      await orca.commands.invokeEditorCommand(
        "core.editor.setProperties",
        null,
        [tagId],
        defs,
      )
    }
  } catch (err) {
    console.warn("[super-walker] 设置标签属性失败:", err)
  }

  return tagId
}
