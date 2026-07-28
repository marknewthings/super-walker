import { useRef, useState } from "react"
import { useSnapshot } from "valtio"
import { getConfig } from "./settings"
import { syncWalks } from "./sync"
import { getWalkConfigs } from "./store"
import { activeTripOf, endAllTrips, walk } from "./trips"

let currentPluginName = ""

/** 下拉菜单内容：各漫步配置的开启/继续项 + 结束所有漫步之旅 */
function WalkMenu({ close }: { close: () => void }) {
  const Menu = orca.components.Menu
  const MenuText = orca.components.MenuText
  const MenuSeparator = orca.components.MenuSeparator

  const configs = Object.entries(getWalkConfigs())

  return (
    <Menu>
      {configs.length === 0 ? (
        <MenuText title="暂无漫步配置，请先同步" disabled onClick={close} />
      ) : (
        configs.map(([blockId, entry]) => {
          // 随机类型不生成漫步之旅，每次都是重新随机跳转
          if (entry.mode === "random") {
            return (
              <MenuText
                key={blockId}
                title={`随机漫步 ${entry.name}`}
                preIcon="ti ti-dice"
                onClick={() => {
                  close()
                  walk(blockId)
                }}
              />
            )
          }
          const active = activeTripOf(blockId) != null
          return (
            <MenuText
              key={blockId}
              title={
                active
                  ? `继续乱序漫步 ${entry.name}`
                  : `开启乱序漫步 ${entry.name}`
              }
              preIcon={active ? "ti ti-player-play" : "ti ti-walk"}
              onClick={() => {
                close()
                walk(blockId)
              }}
            />
          )
        })
      )}
      <MenuSeparator />
      <MenuText
        title="结束所有的漫步之旅"
        preIcon="ti ti-player-stop"
        dangerous
        onClick={() => {
          close()
          endAllTrips()
        }}
      />
    </Menu>
  )
}

function SyncButton() {
  // 订阅插件设置变化，配置修改后按钮即时显示/隐藏
  useSnapshot(orca.state.plugins)
  const [busy, setBusy] = useState(false)
  const hoverTimer = useRef<number | null>(null)

  const { showSyncButton } = getConfig(currentPluginName)
  if (!showSyncButton) return null

  const Button = orca.components.Button
  const Tooltip = orca.components.Tooltip
  const ContextMenu = orca.components.ContextMenu

  const clearHoverTimer = () => {
    if (hoverTimer.current != null) {
      window.clearTimeout(hoverTimer.current)
      hoverTimer.current = null
    }
  }

  return (
    <ContextMenu
      menu={(close) => <WalkMenu close={close} />}
      defaultPlacement="bottom"
    >
      {(open) => (
        <Tooltip text="更新超级漫步配置" defaultPlacement="bottom">
          <Button
            variant="plain"
            onMouseEnter={(e: React.MouseEvent) => {
              // 停留 1s 后提示消失，弹出下拉菜单
              clearHoverTimer()
              hoverTimer.current = window.setTimeout(() => {
                hoverTimer.current = null
                open(e)
              }, 1000)
            }}
            onMouseLeave={clearHoverTimer}
            onClick={async () => {
              clearHoverTimer()
              if (busy) return
              setBusy(true)
              try {
                await syncWalks(currentPluginName)
              } finally {
                setBusy(false)
              }
            }}
          >
            <i className={busy ? "ti ti-loader-2" : "ti ti-walk"} />
          </Button>
        </Tooltip>
      )}
    </ContextMenu>
  )
}

export function setupHeadbar(pluginName: string) {
  currentPluginName = pluginName
  orca.headbar.registerHeadbarButton(`${pluginName}.syncButton`, () => (
    <SyncButton />
  ))
}

export function teardownHeadbar(pluginName: string) {
  orca.headbar.unregisterHeadbarButton(`${pluginName}.syncButton`)
}
