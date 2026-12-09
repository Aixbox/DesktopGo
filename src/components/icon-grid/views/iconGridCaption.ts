import type { CSSProperties } from 'react'
import { getIconGridTitleMetrics, type TitleLineCount } from '../../../types/index'

export const ICON_GRID_CAPTION_CLASS =
  'icon-label text-[11px] text-center text-foreground drop-shadow-md'

/** Give both captions the same first line box and clamp, regardless of their click target. */
export function getIconGridCaptionStyle(lineCount: TitleLineCount): CSSProperties {
  const title = getIconGridTitleMetrics(lineCount)
  return {
    height: title.height,
    lineHeight: `${title.lineHeight}px`,
    display: title.singleLine ? 'block' : '-webkit-box',
    WebkitLineClamp: title.lineClamp,
    WebkitBoxOrient: title.singleLine ? undefined : 'vertical',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: title.singleLine ? 'nowrap' : 'normal',
    overflowWrap: 'anywhere',
  }
}
