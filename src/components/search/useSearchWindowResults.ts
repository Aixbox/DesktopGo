import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useSearch } from '@/lib/search/useSearch'
import { useShortcutSearchResults } from '@/lib/search/useShortcutSearchResults'
import { useIconStore } from '@/stores/iconStore'
import {
  isGridArrowKey,
  resolveUnifiedArrowIndex,
  shouldUseShortcutHorizontalNavigation,
} from './searchNavigation'
import { useSearchResultLaunch } from './useSearchResultLaunch'

function useWindowMatches(search: ReturnType<typeof useSearch>, filesReady: boolean) {
  const icons = useIconStore(state => state.icons)
  const invalidIcons = useIconStore(state => state.invalidIcons)
  const invalidIds = useMemo(() => new Set(Object.keys(invalidIcons)), [invalidIcons])
  const fetchIcons = useIconStore(state => state.fetchIcons)
  useEffect(() => {
    void fetchIcons('ifChanged')
  }, [fetchIcons])

  return useShortcutSearchResults(
    icons,
    invalidIds,
    search.isKeywordCommitted ? search.keyword : '',
    'all',
    filesReady ? search.bestMatchCandidates : [],
    true,
    search.settings.bestMatchFolders
  )
}

type Selection = { match: string } | { file: number }

function useWindowSelection(
  search: ReturnType<typeof useSearch>,
  matches: ReturnType<typeof useWindowMatches>['results'],
  fileCount: number
) {
  const [selection, setSelection] = useState<Selection | null>(null)
  // Late catalog results can move a selected item to a different combined index.
  const selectedMatch =
    selection && 'match' in selection
      ? matches.findIndex(item => item.key === selection.match)
      : !selection && matches.length && search.settings.autoSelectFirst
        ? 0
        : -1
  const selectedFile =
    selection && 'file' in selection
      ? selection.file
      : !selection && selectedMatch < 0 && fileCount
        ? search.selectedIndex
        : -1

  function selectFile(index: number) {
    setSelection({ file: index })
    search.setSelectedIndex(index)
  }
  function selectMatch(index: number) {
    setSelection({ match: matches[index].key })
  }

  function move(event: KeyboardEvent, input: HTMLInputElement) {
    const { key } = event
    if (!isGridArrowKey(key)) return
    const horizontal = shouldUseShortcutHorizontalNavigation({
      key,
      selectionStart: input.selectionStart,
      selectionEnd: input.selectionEnd,
      inputLength: input.value.length,
      hasExplicitResultSelection: selection !== null,
      hasVisibleShortcutSelection: selectedMatch >= 0,
    })
    if (!horizontal && (key === 'ArrowLeft' || key === 'ArrowRight')) return
    event.preventDefault()
    const next = resolveUnifiedArrowIndex({
      key,
      selectedIndex: selectedFile >= 0 ? selectedFile + matches.length : selectedMatch,
      iconCount: matches.length,
      fileCount,
    })
    if (next === null) return
    if (next < matches.length) selectMatch(next)
    else selectFile(next - matches.length)
  }

  return {
    selectedMatch,
    selectedFile,
    selectMatch,
    selectFile,
    move,
    changeKeyword(value: string) {
      setSelection(null)
      search.setKeyword(value)
    },
  }
}

export function useSearchWindowResults(dismiss: () => void) {
  const search = useSearch()
  const filesReady =
    search.isKeywordCommitted &&
    search.resultKeyword === search.keyword.trim() &&
    !search.searchPending &&
    !search.loading &&
    !search.error
  const fileCount = filesReady ? search.totalResults || search.loadedCount : 0
  const { results: matches, recordLaunch } = useWindowMatches(search, filesReady)
  const selection = useWindowSelection(search, matches, fileCount)
  const launch = useSearchResultLaunch({
    keyword: search.keyword,
    source: 'all',
    filter: search.filter,
    visible: true,
    // The icon store's launchApp also hides/restores the main window.
    launchApp: path => invoke<void>('launch_app', { path }),
    recordCurrentSearch: search.recordCurrentSearch,
    recordShortcutLaunch: recordLaunch,
    onSuccess: dismiss,
  })

  function navigate(event: KeyboardEvent, input: HTMLInputElement) {
    if (event.key !== 'Enter') return selection.move(event, input)
    event.preventDefault()
    if (event.repeat || input.value !== search.keyword || !search.keyword.trim()) return
    if (!search.isKeywordCommitted) return search.submitSearch()
    if (!search.settings.openOnEnter) return
    const { selectedMatch, selectedFile } = selection
    if (selectedMatch >= 0) return void launch.activateBestMatch(matches[selectedMatch])
    if (selectedFile < 0 || selectedFile >= fileCount) return
    const item = search.getItemAt(selectedFile)
    if (item) void launch.launchSearchItem(item.path)
    else search.requestRange(selectedFile, selectedFile)
  }

  return { search, matches, fileCount, ...selection, ...launch, navigate }
}
