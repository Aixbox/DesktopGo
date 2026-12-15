import { useCallback, useRef, useState } from 'react'

// One consumer per panel. No automatic follow-up after an interruption, and a
// cancelled task must never drain a later conversation's queue.
export function useQueuedPrompts<T>(dispatch: (item: T) => Promise<boolean>) {
  const [items, setItems] = useState<T[]>([])
  const queue = useRef<T[]>([])
  const executing = useRef(false)
  const clear = useCallback(() => {
    queue.current = []
    setItems([])
  }, [])
  const drain = useCallback(
    async (initial?: () => Promise<boolean>) => {
      if (executing.current) return
      executing.current = true
      try {
        if (initial && !(await initial())) return
        while (queue.current.length) {
          const [next, ...rest] = queue.current
          queue.current = rest
          setItems(rest)
          if (!(await dispatch(next))) return
        }
      } finally {
        executing.current = false
      }
    },
    [dispatch]
  )
  const enqueue = useCallback(
    (item: T) => {
      if (queue.current.length >= 10) return false
      queue.current = [...queue.current, item]
      setItems(queue.current)
      void drain()
      return true
    },
    [drain]
  )
  return { items, enqueue, clear, drain }
}
