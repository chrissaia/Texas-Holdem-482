import { useCallback, useEffect, useRef, useState } from 'react'
import type { ActivePokerGame, GameActionEvent, GameActionFeed } from './types'

export const STREET_NAMES: Record<ActivePokerGame['street'], string> = {
  preflop: 'Pre-flop', flop: 'Flop', turn: 'Turn', river: 'River', complete: 'Complete',
}

export const chips = (amount: number) => amount.toLocaleString('en-US')

export function actionLabel(action: GameActionEvent) {
  switch (action.kind) {
    case 'small_blind': return `Small blind ${chips(action.amount)}`
    case 'big_blind': return `Big blind ${chips(action.amount)}`
    case 'check': return 'Check'
    case 'fold': return 'Fold'
    case 'call': return `Call ${chips(action.amount)}`
    case 'bet': return action.bet_to === null ? 'Bet' : `Bet ${chips(action.bet_to)}`
    case 'raise': return action.bet_to === null ? 'Raise' : `Raise to ${chips(action.bet_to)}`
    case 'all_in': return `All-in ${chips(action.amount)}`
    case 'timeout_check': return 'Check (timeout)'
    case 'timeout_fold': return 'Fold (timeout)'
  }
}

const LABEL_TIME = 2000
type TimedAction = { event: GameActionEvent; until: number }

export function useGameActions() {
  const cursor = useRef<number | null>(null)
  const [history, setHistory] = useState<GameActionEvent[]>([])
  const [queues, setQueues] = useState<Map<number, TimedAction[]>>(new Map())

  const addPage = useCallback((page: GameActionFeed) => {
    const previous = cursor.current
    const events = page.events.filter(event => previous === null || event.id > previous)
    cursor.current = Math.max(previous ?? 0, page.cursor)
    if (!events.length) return
    setHistory(history => [...history, ...events])
    // On opening a table, seed history without replaying hands already in progress.
    if (previous === null) return
    const now = Date.now()
    setQueues(current => {
      const next = new Map(current)
      for (const event of events) {
        if (event.kind === 'small_blind' || event.kind === 'big_blind') continue
        const queue = next.get(event.user_id) ?? []
        const until = Math.max(now, queue.at(-1)?.until ?? 0) + LABEL_TIME
        next.set(event.user_id, [...queue, { event, until }])
      }
      return next
    })
  }, [])

  useEffect(() => {
    if (!queues.size) return
    const nextExpiry = Math.min(...Array.from(queues.values(), queue => queue[0].until))
    const timer = window.setTimeout(() => {
      const now = Date.now()
      setQueues(current => {
        const remaining = new Map<number, TimedAction[]>()
        for (const [userId, queue] of current) {
          const visible = queue.filter(item => item.until > now)
          if (visible.length) remaining.set(userId, visible)
        }
        return remaining
      })
    }, Math.max(0, nextExpiry - Date.now()))
    return () => window.clearTimeout(timer)
  }, [queues])

  const seatActions = new Map(Array.from(queues, ([userId, queue]) => [userId, queue[0].event]))
  return { cursor, history, seatActions, addPage }
}
