import { Channel, invoke } from '@tauri-apps/api/core'

export const DESKTOP_TILE_CHANGED_EVENT = 'desktopgo://desktop-tile-changed'

type TileResult = { Ok: boolean } | { Err: string }

function requestTileMode(
  command: 'get_desktop_tile_enabled' | 'set_desktop_tile_enabled',
  args: { enabled?: boolean; openQuickImport?: boolean } = {}
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const onResult = new Channel<TileResult>(result => {
      if ('Err' in result) reject(new Error(result.Err))
      else resolve(result.Ok)
    })
    // invoke 只确认已受理。窗口仍存在时，由自己的 Channel 接收最终结果。
    void invoke<void>(command, { ...args, onResult }).catch(reject)
  })
}

export const getDesktopTileEnabled = () => requestTileMode('get_desktop_tile_enabled')

export const setDesktopTileEnabled = (enabled: boolean, openQuickImport = false) =>
  requestTileMode('set_desktop_tile_enabled', { enabled, openQuickImport })

/** 屏幕物理坐标；后端统一转换桌面子窗口的客户区坐标。 */
export const setMainWindowPosition = (position: { x: number; y: number }) =>
  invoke<void>('set_main_window_position', { x: position.x, y: position.y })
