import type { ComponentProps } from 'react'
import { LayoutLibraryDrawer } from '../../layout-library/LayoutLibraryDrawer'
import { useOpenAiWindow } from '../useOpenAiWindow'
import { useToast } from '../../ui/toast'
import { translate } from '../../../lib/i18n'
import { sendResourceEntry } from './resourceEntry'

export function AssistantLibraryDrawer(props: ComponentProps<typeof LayoutLibraryDrawer>) {
  const open = useOpenAiWindow(),
    toast = useToast()
  return (
    <LayoutLibraryDrawer
      {...props}
      onAskLibrary={async hint => {
        props.onCancel()
        if (!(await sendResourceEntry({ ...hint, kind: 'versions' }, open).catch(() => false)))
          toast.error(translate('无法打开 AI 对话窗口，请重试。'))
      }}
    />
  )
}
