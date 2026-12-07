import { invoke } from '@tauri-apps/api/core'

export const DESKTOP_TILE_CHANGED_EVENT = 'desktopgo://desktop-tile-changed'

export const getDesktopTileEnabled = () => invoke<boolean>('get_desktop_tile_enabled')

// Rust 在窗口切换和设置保存都成功后才返回；前端不能再单独写入这个设置。
export const setDesktopTileEnabled = (enabled: boolean) =>
  invoke<boolean>('set_desktop_tile_enabled', { enabled })

/** 屏幕物理坐标；后端统一转换桌面子窗口的客户区坐标。 */
export const setMainWindowPosition = (position: { x: number; y: number }) =>
  invoke<void>('set_main_window_position', { x: position.x, y: position.y })
