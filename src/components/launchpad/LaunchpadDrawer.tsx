import {
  lazy,
  Suspense,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/toast'
import { translate, useI18n } from '@/lib/i18n'
import { useIconStore } from '../ai/preview/store'
import { ICON_SIZE_CONFIG, type DesktopIcon } from '@/types'
import {
  FOLDER_MODAL_MATERIAL_CLASS,
  FOLDER_MODAL_SHELL_CLASS,
} from '../icon-grid/views/folderVisualPolicy'
import { buildDrawerIndex, getAdjacentPopulatedDrawerGroup, type DrawerGroup } from './drawerIndex'

const Icon = lazy(() => import('@/components/Icon').then(module => ({ default: module.Icon })))
const noop = () => {}

function groupLabel(letter: string) {
  return letter === '#' ? '# · ' + translate('其他文字、数字和符号') : letter
}

function useDrawerNavigation(groups: DrawerGroup[]) {
  const list = useRef<HTMLDivElement>(null)
  const currentRef = useRef(groups.find(group => group.items.length > 0)?.letter)
  const [current, setCurrent] = useState<string>()

  function syncCurrent() {
    const viewport = list.current
    if (!viewport) return
    let letter: string | undefined
    for (const section of viewport.querySelectorAll<HTMLElement>('[data-drawer-group]')) {
      if (section.offsetTop > viewport.scrollTop + 1) break
      letter = section.dataset.drawerGroup
    }
    if (letter) currentRef.current = letter
    setCurrent(letter)
  }

  useLayoutEffect(() => {
    const observer = new ResizeObserver(syncCurrent)
    // A change in icon size or title line count can move the anchors without resizing the list.
    const viewport = list.current!
    observer.observe(viewport)
    for (const section of viewport.children) observer.observe(section)
    return () => observer.disconnect()
  }, [groups])

  function jump(letter: string) {
    const viewport = list.current
    const section = viewport?.querySelector<HTMLElement>(`[data-drawer-group="${letter}"]`)
    if (!viewport || !section) return
    viewport.scrollTop = section.offsetTop
    section.focus({ preventScroll: true })
    currentRef.current = letter
    setCurrent(letter)
  }

  return { list, current, currentRef, jump, syncCurrent }
}

function DrawerContents({
  groups,
  onActivate,
}: {
  groups: DrawerGroup[]
  onActivate: (icon: DesktopIcon) => void
}) {
  const { list, current, currentRef, jump, syncCurrent } = useDrawerNavigation(groups)
  const iconSize = useIconStore(state => state.iconSize)
  const loading = useIconStore(state => state.loading)
  const error = useIconStore(state => state.error)
  const populated = groups.filter(group => group.items.length > 0)
  const columns = `repeat(auto-fill, minmax(${ICON_SIZE_CONFIG[iconSize].columnWidth}px, 1fr))`

  return (
    <div className="flex min-h-0 flex-1 py-3">
      <nav
        aria-label={translate('字母索引')}
        onWheel={event => {
          if (event.deltaY === 0) return
          const next = getAdjacentPopulatedDrawerGroup(
            groups,
            currentRef.current ?? current,
            event.deltaY > 0 ? 1 : -1
          )
          if (!next) return
          event.preventDefault()
          jump(next)
        }}
        className="grid min-h-0 shrink-0 auto-cols-[2rem] grid-flow-col grid-rows-[repeat(27,minmax(0,1fr))] px-2 [@media(max-height:44rem)]:grid-rows-[repeat(14,minmax(0,1fr))]"
      >
        {groups.map(({ letter, items }) => {
          const label = translate('跳转到 {letter}', { letter: groupLabel(letter) })
          return (
            <button
              key={letter}
              type="button"
              title={label}
              aria-label={label}
              aria-current={current === letter && items.length > 0 ? 'location' : undefined}
              disabled={items.length === 0}
              onClick={() => jump(letter)}
              className="cursor-pointer rounded-sm text-xs font-medium text-foreground enabled:hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:text-muted-foreground/45 aria-[current=location]:bg-primary aria-[current=location]:text-primary-foreground"
            >
              {letter}
            </button>
          )
        })}
      </nav>
      <div
        ref={list}
        onScroll={syncCurrent}
        className="launchpad-drawer-scroll native-scroll-area relative min-w-0 flex-1 overflow-y-auto overscroll-contain px-4"
      >
        {populated.length === 0 && (
          <p role="status" className="grid h-full place-items-center text-sm text-muted-foreground">
            {translate(
              loading ? '图标库加载中...' : error ? '图标库加载失败，请重试。' : '暂无可见图标'
            )}
          </p>
        )}
        {populated.map(group => (
          <section
            key={group.letter}
            tabIndex={-1}
            aria-label={groupLabel(group.letter)}
            data-drawer-group={group.letter}
            className="pb-4 outline-none last:min-h-full"
          >
            <h3 className="px-2 py-1.5 text-sm font-semibold">{groupLabel(group.letter)}</h3>
            <div
              className="grid justify-items-center gap-2"
              style={{ gridTemplateColumns: columns }}
            >
              {group.items.map(({ icon, name }) => (
                <Icon
                  key={icon.id}
                  icon={icon}
                  displayName={name || translate('未命名')}
                  selectionKey={icon.id}
                  selectionMode={false}
                  selected={false}
                  onToggleSelect={noop}
                  disableContextMenu
                  onActivate={onActivate}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

export function LaunchpadDrawer({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const toast = useToast()
  const { language } = useI18n()
  const icons = useIconStore(state => state.icons)
  const customNames = useIconStore(state => state.customNames)
  const launchApp = useIconStore(state => state.launchApp)
  const groups = useMemo(
    () => buildDrawerIndex(icons, customNames, language),
    [icons, customNames, language]
  )
  const activate = useCallback(
    (icon: DesktopIcon) => {
      onClose()
      void launchApp(icon.path).catch(() => toast.error(translate('无法启动图标，请检查目标。')))
    },
    [launchApp, onClose, toast]
  )

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])

  return (
    <dialog
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={onClose}
      onKeyDown={event => event.stopPropagation()}
      onPointerDown={event => event.stopPropagation()}
      onClick={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget) onClose()
      }}
      onDragStartCapture={event => event.preventDefault()}
      onContextMenuCapture={event => {
        event.preventDefault()
        event.stopPropagation()
      }}
      className="window-portal-overlay launchpad-drawer-overlay items-center justify-center bg-transparent text-foreground open:flex"
    >
      <div
        aria-hidden="true"
        className="launchpad-overlay-backdrop pointer-events-none absolute inset-0"
      />
      <div className="launchpad-folder-panel relative z-0 h-[94%] max-h-[48rem] w-[94%] max-w-4xl overflow-hidden rounded-2xl">
        <div aria-hidden="true" className={FOLDER_MODAL_SHELL_CLASS}>
          <div className={FOLDER_MODAL_MATERIAL_CLASS} />
        </div>
        <div className="relative z-10 flex h-full min-h-0 flex-col">
          <header className="flex shrink-0 items-center justify-between py-2 pl-6 pr-3">
            <h2 id={titleId} className="text-base font-semibold">
              {translate('全部图标')}
            </h2>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={translate('关闭抽屉')}
              title={translate('关闭抽屉')}
              onClick={onClose}
            >
              <X aria-hidden="true" />
            </Button>
          </header>
          <Suspense fallback={<p className="p-6 text-sm">{translate('图标库加载中...')}</p>}>
            <DrawerContents groups={groups} onActivate={activate} />
          </Suspense>
        </div>
      </div>
    </dialog>
  )
}
