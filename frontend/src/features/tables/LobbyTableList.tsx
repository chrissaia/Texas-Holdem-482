import { Link } from 'react-router-dom'
import { useProfile } from '../profile/context'
import type { PokerTable } from './types'
import type { useTableJoin } from './useTableJoin'

const format = (amount: number) => amount.toLocaleString('en-US')

export function LobbyTableList({ tables, label, joining }: {
  tables: PokerTable[]
  label: string
  joining: ReturnType<typeof useTableJoin>
}) {
  const { registered, loading } = useProfile()
  const { join, joiningTableId, joinError, disclaimer } = joining

  return (
    <table className="lobby-table" role="table" aria-label={label}>
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader" scope="col">Table</th>
          <th role="columnheader" scope="col">Blinds</th>
          <th role="columnheader" scope="col">Buy-in</th>
          <th role="columnheader" scope="col">Seats</th>
          <th role="columnheader" scope="col" aria-label="Actions" />
        </tr>
      </thead>
      <tbody role="rowgroup">
        {tables.map(table => {
          const openSeats = Math.max(0, table.max_players - table.player_count)
          return (
            <tr key={table.id} role="row">
              <th scope="row" className="lobby-table-name" role="rowheader">
                <Link to={`/tables/${table.id}`}>{table.name}</Link>
                <small>Hosted by {table.host.username}</small>
                <span className="lobby-table-tags">
                  <span className={`table-status ${table.status}`}>{table.status === 'playing' ? 'Playing' : 'Waiting'}</span>
                  {table.bot_count > 0 && <span className="table-status practice">
                    {table.bot_count} {table.bot_count === 1 ? 'bot' : 'bots'} · {table.bot_difficulty}
                  </span>}
                </span>
              </th>
              <td role="cell">
                <span className="lobby-cell-label" aria-hidden="true">Blinds</span>
                <strong className="numeric">{format(table.small_blind)} / {format(table.big_blind)}</strong>
              </td>
              <td role="cell">
                <span className="lobby-cell-label" aria-hidden="true">Buy-in</span>
                <strong className="numeric">{format(table.buy_in)}</strong>
                {table.bot_count > 0 ? <small>Practice chips</small> :
                  table.minimum_balance > table.buy_in && <small>Min. balance {format(table.minimum_balance)}</small>}
              </td>
              <td role="cell">
                <span className="lobby-cell-label" aria-hidden="true">Seats</span>
                <strong className={openSeats ? 'lobby-seats-open' : 'muted'}>{openSeats ? `${openSeats} open` : 'Full'}</strong>
                <small>{table.player_count} / {table.max_players}</small>
              </td>
              <td className="lobby-row-actions" role="cell">
                <div>
                  {loading || registered ? (
                    <button className="button primary" type="button" aria-label={`Join & Play at ${table.name}`}
                      disabled={loading || joiningTableId !== null || !!disclaimer} onClick={() => void join(table.id)}>
                      {joiningTableId === table.id ? 'Joining…' : 'Join & Play'}
                    </button>
                  ) : (
                    <Link className="button primary" to="/login"
                      aria-label={`Join & Play at ${table.name} (sign in required)`}>Join &amp; Play</Link>
                  )}
                  <Link to={`/tables/${table.id}`} aria-label={`Details for ${table.name}`}>Details</Link>
                </div>
                {joinError?.tableId === table.id && <p className="field-error" role="alert">
                  {joinError.message}{' '}
                  {joinError.otherTableId && <Link to={`/tables/${joinError.otherTableId}/play`}>Return to your game</Link>}
                </p>}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
