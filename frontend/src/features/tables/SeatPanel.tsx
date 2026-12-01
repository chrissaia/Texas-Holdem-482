import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useProfile } from '../profile/context'
import { changeSeat, getSeat } from './api'
import type { SeatStatus } from './api'
import type { PokerTable } from './types'
import { useTableJoin } from './useTableJoin'
import { useCashOut } from './useCashOut'

export function SeatPanel({ table, onSync }: {
  table: PokerTable
  onSync: (status: SeatStatus) => void
}) {
  const finishCashOut = useCashOut()
  const { registered, loading: identityLoading, refresh: refreshProfile } = useProfile()
  const { join, joiningTableId, joinError, disclaimer } = useTableJoin()
  const [status, setStatus] = useState<SeatStatus | null>(null)
  const [loadError, setLoadError] = useState('')
  const [leaveError, setLeaveError] = useState('')
  const [leaving, setLeaving] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const pending = joiningTableId !== null || leaving

  useEffect(() => {
    if (!registered || pending) return
    let active = true
    let reading = false
    async function sync() {
      if (reading || document.hidden) return
      reading = true
      try {
        const value = await getSeat(table.id)
        if (!active) return
        setStatus(value)
        setLoadError('')
        onSync(value)
      } catch {
        if (active) setLoadError('We could not check your seat.')
      } finally {
        reading = false
      }
    }
    void sync()
    const timer = window.setInterval(() => void sync(), 5000)
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [table.id, registered, pending, attempt, onSync])

  const leave = async () => {
    if (!status?.seat || pending) return
    setLeaving(true)
    setLeaveError('')
    try {
      const value = await changeSeat(table.id, 'DELETE', status.csrf_token, { seat_id: status.seat.id })
      setStatus(value)
      onSync(value)
      if (value.cash_out) finishCashOut({
        cash_out: value.cash_out, chip_balance: value.chip_balance, viewer_id: value.viewer_id,
      })
      else refreshProfile()
    } catch (reason) {
      setLeaveError(reason instanceof Error ? reason.message : 'Your seat could not be changed.')
    } finally {
      setLeaving(false)
    }
  }

  if (identityLoading) return <p role="status">Checking your account…</p>
  if (!registered) return <p className="notice"><Link to="/login">Sign in</Link> with a registered account to join this table.</p>

  const error = leaveError || joinError?.message || loadError
  const tableStatus = status?.table_status ?? table.status
  const practice = table.bot_count > 0
  const required = Math.max(table.buy_in, table.minimum_balance)
  const insufficient = !practice && status !== null && status.chip_balance < required

  return <section className="seat-panel" aria-label="Your seat">
    <h2>Your seat</h2>
    {error && <p role="alert" className="notice error-notice">{error}</p>}
    {!status && (loadError
      ? <button type="button" className="button" onClick={() => {
        setLoadError('')
        setAttempt(value => value + 1)
      }}>Try again</button>
      : <p role="status">Checking your seat…</p>)}
    {status && <>
      {!practice && <p>Available wallet: <strong>{status.chip_balance.toLocaleString('en-US')} chips</strong></p>}
      {status.seat ? <>
        <p role="status">
          You have a seat. Reserved {practice ? 'practice ' : ''}chips:{' '}
          <strong>{status.seat.stack.toLocaleString('en-US')}</strong>.
          {practice && ' This stack never enters your wallet.'}
        </p>
        <Link className="button primary" to={`/tables/${table.id}/play`}>Open poker table</Link>
        <button className="button" disabled={pending || !!loadError || !status.can_leave} onClick={() => void leave()}>
          {practice ? 'Leave practice table' : 'Leave table and return chips'}
        </button>
        {tableStatus === 'playing' && !status.can_leave && <p className="field-hint">Finish or fold your hand before leaving.</p>}
        {practice && status.can_leave && <p className="field-hint">
          Leaving discards this practice stack; it never enters your wallet.
        </p>}
        {!practice && tableStatus === 'playing' && status.can_leave && <p className="field-hint">
          You can leave now; remaining table chips return to your wallet.
        </p>}
      </> : status.other_table_id ? <p className="notice">
        You already have a seat. <Link to={`/tables/${status.other_table_id}/play`}>Return to your game</Link>
      </p> : <>
        <p className="field-hint">
          {practice
            ? `Joining adds ${table.buy_in.toLocaleString('en-US')} practice chips. They never affect your wallet.`
            : `Joining reserves ${table.buy_in.toLocaleString('en-US')} chips from your wallet. Leaving the waiting table returns them.`}
        </p>
        {insufficient && <p className="notice">
          You need at least {required.toLocaleString('en-US')} chips to join. <Link to="/rewards">Get chips</Link>
        </p>}
        <button className="button primary"
          disabled={pending || !!loadError || insufficient || tableStatus === 'closed' || status.player_count >= table.max_players}
          onClick={() => {
            setLeaveError('')
            void join(table.id)
          }}>
          Join &amp; Play · {table.buy_in.toLocaleString('en-US')} {practice ? 'practice chips' : 'chips'}
        </button>
        {!status.disclaimer_accepted && <p className="field-hint">You’ll be asked to accept the play-money disclaimer before joining.</p>}
        {tableStatus === 'playing' && <p className="field-hint">You can join now; you will be dealt into the next hand.</p>}
        {tableStatus === 'closed' && <p className="field-hint">This table is not accepting players right now.</p>}
        {status.player_count >= table.max_players && <p className="field-hint">This table is full.</p>}
      </>}
    </>}
    {status && <button className="button" disabled={pending || !!loadError} onClick={() => {
      setLoadError('')
      setAttempt(value => value + 1)
    }}>Refresh seat</button>}
    {pending && <p role="status">Saving your seat…</p>}
    {disclaimer}
  </section>
}
