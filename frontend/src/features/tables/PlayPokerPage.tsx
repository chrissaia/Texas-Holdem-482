import { useEffect, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { getCurrentSeat } from './api'

export function PlayPokerPage({ registered }: { registered: boolean }) {
  const [attempt, setAttempt] = useState(0)
  const [tableId, setTableId] = useState<number | null | undefined>()
  const [error, setError] = useState('')

  useEffect(() => {
    if (!registered) return
    let active = true
    getCurrentSeat()
      .then(({ table_id }) => { if (active) setTableId(table_id) })
      .catch(() => { if (active) setError('We could not check your current seat.') })
    return () => { active = false }
  }, [registered, attempt])

  if (!registered || tableId === null) return <Navigate to="/lobby" replace />
  if (tableId !== undefined) return <Navigate to={`/tables/${tableId}/play`} replace />
  if (!error) return <p role="status">Checking your seat…</p>
  return (
    <section className="panel">
      <p role="alert">{error}</p>
      <button type="button" className="button" onClick={() => {
        setError('')
        setAttempt(value => value + 1)
      }}>Try again</button>
      <Link className="button" to="/lobby">Browse tables</Link>
    </section>
  )
}
