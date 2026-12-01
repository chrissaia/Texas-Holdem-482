import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { getCurrentSeat } from './api'
import { PokerTablesPage } from './PokerTablesPage'

export function PlayPokerPage({ accountId }: { accountId?: number }) {
  const [attempt, setAttempt] = useState(0)
  const [tableId, setTableId] = useState<number | null | undefined>()
  const [error, setError] = useState('')

  useEffect(() => {
    if (accountId == null) return
    let active = true
    getCurrentSeat()
      .then(({ table_id }) => { if (active) setTableId(table_id) })
      .catch(() => { if (active) setError('We could not check your current seat.') })
    return () => { active = false }
  }, [accountId, attempt])

  if (tableId != null) return <Navigate to={`/tables/${tableId}/play`} replace />
  if (accountId != null && tableId === undefined && !error) return <p role="status">Checking your seat…</p>
  return (
    <>
      {error && <div className="notice error-notice">
        <span role="alert">{error}</span>{' '}
        <button type="button" className="text-button" onClick={() => {
          setError('')
          setAttempt(value => value + 1)
        }}>Retry seat check</button>
      </div>}
      <PokerTablesPage accountId={accountId} />
    </>
  )
}
