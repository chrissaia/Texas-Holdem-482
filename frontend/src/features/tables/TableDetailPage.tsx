/**
 * Module: tables/TableDetailPage.tsx.
 * Render the tables screen, including user actions, loading states and request feedback.
 */
import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { getTable } from './api'
import type { SeatStatus } from './api'
import { InvitationPanel } from './InvitationPanel'
import { SeatPanel } from './SeatPanel'
import { TableChat } from '../messages/TableChat'
import type { PokerTable } from './types'

/** Render the table detail page interface and its current state. */
export function TableDetailPage() {
  const { id = '' } = useParams()
  return <TableRecord key={id} id={id} />
}

/** Render the table record interface and its current state. */
function TableRecord({ id }: { id: string }) {
  const [table, setTable] = useState<PokerTable | null>(null)
  const [error, setError] = useState('')
  const syncTable = useCallback((seat: SeatStatus) => {
    setTable(current => current ? {
      ...current, player_count: seat.player_count, status: seat.table_status,
    } : current)
  }, [])
  useEffect(/* Synchronize component state with external data and release resources on cleanup. */ () => {
    let active = true
    getTable(id)
      .then(/* Apply the successful asynchronous result to the current operation. */ (value) => {
        if (active) setTable(value)
      })
      .catch(/* Handle the failed operation without leaving stale UI feedback. */ () => {
        if (active)
          setError(
            'This table could not be loaded. It may no longer be available.',
          )
      })
    return /* Return the derived value for the enclosing operation. */ () => {
      active = false
    }
  }, [id])
  return (
    <>
      <Link className="back-link" to="/play">
        ← Back to Play Poker
      </Link>
      {error ? (
        <div role="alert" className="notice error-notice">
          {error}
        </div>
      ) : !table ? (
        <p role="status">Loading table…</p>
      ) : (
        <section className="panel table-detail">
          <span className="badge">{table.is_public ? "Public" : "Private"} · {table.status}</span>
          <h1>{table.name}</h1>
          <p className="muted">Hosted by {table.host.username}</p>
          {table.bot_count > 0 && (
            <p className="notice">
              Practice table · {table.bot_count} {table.bot_count === 1 ? 'bot' : 'bots'} · {table.bot_difficulty}
              difficulty. Wallet chips and progression are not affected.
            </p>
          )}
          <dl className="summary-list">
            <div>
              <dt>Players</dt>
              <dd>
                {table.player_count} / {table.max_players}
              </dd>
            </div>
            <div>
              <dt>Blinds</dt>
              <dd>
                {table.small_blind} / {table.big_blind}
              </dd>
            </div>
            <div>
              <dt>Buy-in</dt>
              <dd>{table.buy_in.toLocaleString('en-US')} virtual chips</dd>
            </div>
            <div>
              <dt>Minimum balance</dt>
              <dd>{table.minimum_balance.toLocaleString('en-US')}</dd>
            </div>
          </dl>
          <Link className="button" to={`/tables/${table.id}/watch`}>Watch table without taking a seat</Link>
          {!table.is_public && <InvitationPanel table={table} />}
          <SeatPanel table={table} onSync={syncTable} />
          <p className="field-hint">Join this table to play. Players who arrive during a hand are dealt into the next one.</p>
          <TableChat tableId={table.id} />
        </section>
      )}
    </>
  )
}
