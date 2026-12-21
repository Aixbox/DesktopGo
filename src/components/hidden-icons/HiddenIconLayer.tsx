import { lazy, Suspense } from 'react'
import { useHiddenAccess, useVisibilityRefresh } from './useHiddenAccess'
import { PasswordDialog } from './PasswordDialog'
import { useIconStore } from '@/stores/iconStore'

const Folder = lazy(() =>
  import('./HiddenIconFolder').then(module => ({ default: module.HiddenIconFolder }))
)

export function HiddenIconLayer() {
  const { prompt, access } = useHiddenAccess(true)
  useVisibilityRefresh(useIconStore(state => state.fetchIcons))
  if (prompt) return <PasswordDialog prompt={prompt} />
  if (!access) return null
  return (
    <Suspense fallback={null}>
      <Folder access={access} />
    </Suspense>
  )
}
