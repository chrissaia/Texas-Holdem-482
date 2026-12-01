/**
 * Module: tables/LobbyPage.tsx.
 * Render the tables screen, including user actions, loading states and request feedback.
 */
import { useEffect, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import info from '../../assets/figma/info.svg'
import { useProfile } from '../profile/context'
import { listTables } from './api'
import type { CashOutResult, TableList } from './types'
import { useTableJoin } from './useTableJoin'
import { SEAT_OPTIONS } from './validation'
import './lobby.css'

/** Format a chip amount for display in the table interface. */
const format = (n: number) => n.toLocaleString('en-US')

/** Render the lobby page interface and its current state. */
export function LobbyPage({ accountId }: { accountId: number | null }) {
  const { registered, loading: identityLoading, profile } = useProfile()
  const cashOut = (useLocation().state as { cashOut?: CashOutResult } | null)?.cashOut
  const { join, joiningTableId, joinError, disclaimer } = useTableJoin()
  const [params, setParams] = useSearchParams()
  const [attempt, setAttempt] = useState(0)
  const [response, setResponse] = useState<{
    key: string
    data?: TableList
    error?: string
  } | null>(null)
  const queryParams = new URLSearchParams(params)
  if (!queryParams.has('available_seats'))
    queryParams.set('available_seats', 'true')
  const query = queryParams.toString()
  const requestKey = `${query}:${attempt}`
  const state = response?.key === requestKey ? response : null
  const loading = !state
  const data = state?.data
  const error = state?.error
  const available = queryParams.get('available_seats') === 'true'
  const search = params.get('search') || ''

  useEffect(/* Synchronize component state with external data and release resources on cleanup. */ () => {
    let active = true
    listTables(query)
      .then(/* Apply the successful asynchronous result to the current operation. */ (value) => {
        if (active) setResponse({ key: requestKey, data: value })
      })
      .catch(/* Handle the failed operation without leaving stale UI feedback. */ (cause) => {
        if (!active) return
        let message = 'We could not load public tables. Please try again.'
        if (cause instanceof ApiError && cause.status === 400)
          message = 'Some lobby filters are invalid. Reset filters to continue.'
        if (cause instanceof ApiError && cause.status === 404)
          message =
            'This results page is no longer available. Reset filters to return to the first page.'
        setResponse({ key: requestKey, error: message })
      })
    return /* Return the derived value for the enclosing operation. */ () => {
      active = false
    }
  }, [query, requestKey])

  /** Set the chosen lobby filter and reset pagination in the URL. */
  function updateFilter(name: string, value: string) {
    setParams(/* Handle the setParams callback using the current operation's state. */ (current) => {
      const next = new URLSearchParams(current)
      if (value) next.set(name, value)
      else next.delete(name)
      next.delete('page')
      return next
    })
  }
  /** Navigate to the requested lobby page while preserving active filters. */
  function changePage(page: number) {
    setParams(/* Handle the setParams callback using the current operation's state. */ (current) => {
      const next = new URLSearchParams(current)
      next.set('page', String(page))
      return next
    })
  }

  return (
    <div className="lobby-page">
      <div className="page-intro lobby-intro">
        <p className="lobby-totals">
          {data
            ? `${format(data.total_tables)} ACTIVE TABLES · ${format(data.total_players)} PLAYERS`
            : 'PUBLIC POKER TABLES'}
        </p>
        <div className="lobby-title-row">
          <h1>Find your table.</h1>
          <Link className="button primary" to="/tables/create">
            Create Table
          </Link>
        </div>
        <p>Live tables. Open seats. A game that fits your pace.</p>
      </div>
      {cashOut && accountId === cashOut.viewer_id && (
        <p className="notice success-notice" role="status">
          <strong>{cashOut.cash_out.is_practice
            ? 'Left practice table. Practice chips were discarded.'
            : `Cashed out ${format(cashOut.cash_out.chips)} chips.`}</strong>
          {' '}Wallet balance: {format(profile?.chip_balance ?? cashOut.chip_balance)} chips.
        </p>
      )}
      <div className="lobby-search-controls">
        <form
          className="form-field"
          onSubmit={/* Return the derived value for the enclosing operation. */ (event) => {
            event.preventDefault()
            updateFilter(
              'search',
              String(
                new FormData(event.currentTarget).get('search') || '',
              ).trim(),
            )
          }}
        >
          <label htmlFor="lobby-search">Search tables or hosts</label>
          <div className="lobby-search-input">
            <input
              key={search}
              id="lobby-search"
              name="search"
              type="search"
              defaultValue={search}
              maxLength={150}
              placeholder="Search live tables…"
            />
            <button className="text-button" type="submit">
              Search
            </button>
          </div>
        </form>
        <div className="form-field">
          <label htmlFor="lobby-sort">Sort by</label>
          <select
            id="lobby-sort"
            value={params.get('ordering') || 'newest'}
            onChange={/* Return the derived value for the enclosing operation. */ (e) => updateFilter('ordering', e.target.value)}
          >
            <option value="newest">Newest first</option>
            <option value="name">Table name A–Z</option>
            <option value="buy_in">Buy-in: low to high</option>
            <option value="-buy_in">Buy-in: high to low</option>
            <option value="blinds">Blinds: low to high</option>
            <option value="players">Most players</option>
          </select>
        </div>
      </div>
      <Link className="button" to="/tables/private">My private tables and invitations</Link>
      <section className="panel lobby-filters" aria-labelledby="filters-title">
        <div className="panel-heading">
          <h2 id="filters-title">Table filters</h2>
          <button
            className="text-button"
            type="button"
            onClick={/* Return the derived value for the enclosing operation. */ () => {
              setParams({})
              setAttempt(/* Handle the setAttempt callback using the current operation's state. */ (n) => n + 1)
            }}
          >
            Reset filters
          </button>
        </div>
        <div className="lobby-filter-fields">
          <div className="form-field">
            <label htmlFor="minimum-buy-in-filter">Minimum buy-in</label>
            <input id="minimum-buy-in-filter" type="number" min="1" step="1"
              value={params.get('min_buy_in') || ''}
              onChange={e => updateFilter('min_buy_in', e.target.value)} />
          </div>
          <div className="form-field">
            <label htmlFor="buy-in-filter">Buy-in</label>
            <select
              id="buy-in-filter"
              value={params.get('max_buy_in') || ''}
              onChange={/* Return the derived value for the enclosing operation. */ (e) => updateFilter('max_buy_in', e.target.value)}
            >
              <option value="">Any amount</option>
              {[400, 1000, 2000, 20000].map(/* Convert this item into the value or UI element expected by the collection. */ (n) => (
                <option key={n} value={n}>
                  Up to {format(n)} chips
                </option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="blinds-filter">Blind level</label>
            <select
              id="blinds-filter"
              value={params.get('big_blind') || ''}
              onChange={/* Return the derived value for the enclosing operation. */ (e) => updateFilter('big_blind', e.target.value)}
            >
              <option value="">All blinds</option>
              {[10, 20, 50, 100, 1000].map(/* Convert this item into the value or UI element expected by the collection. */ (n) => (
                <option key={n} value={n}>
                  {format(n / 2)} / {format(n)}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="players-filter">Table size</label>
            <select
              id="players-filter"
              value={params.get('max_players') || ''}
              onChange={/* Return the derived value for the enclosing operation. */ (e) => updateFilter('max_players', e.target.value)}
            >
              <option value="">2–9 seats</option>
              {SEAT_OPTIONS.map(/* Convert this item into the value or UI element expected by the collection. */ (n) => (
                <option key={n} value={n}>
                  {n} seats
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="lobby-toggles">
          <button
            className={`button ${available ? 'primary' : ''}`}
            type="button"
            aria-pressed={available}
            onClick={/* Return the derived value for the enclosing operation. */ () =>
              updateFilter('available_seats', available ? 'false' : 'true')
            }
          >
            {available ? '✓ ' : ''}Available seats
          </button>
          <span className="button primary">✓ Public tables</span>
          <button
            className="button"
            type="button"
            disabled
            title="Friends are coming in a later story"
          >
            Friends playing
          </button>
          <button
            className="button"
            type="button"
            aria-pressed={params.get('bot_tables') === 'true'}
            onClick={() => updateFilter('bot_tables', params.get('bot_tables') === 'true' ? '' : 'true')}
          >
            {params.get('bot_tables') === 'true' ? '✓ ' : ''}Bot tables
          </button>
        </div>
      </section>
      <section
        className="panel lobby-browser"
        aria-label="Public table results"
        aria-busy={loading}
      >
        {loading ? (
          <div className="lobby-empty" role="status">
            Loading public tables…
          </div>
        ) : error ? (
          <div className="lobby-empty">
            <p role="alert">{error}</p>
            <button
              className="button"
              type="button"
              onClick={/* Return the derived value for the enclosing operation. */ () => setAttempt(/* Handle the setAttempt callback using the current operation's state. */ (n) => n + 1)}
            >
              Try again
            </button>
          </div>
        ) : (
          data && (
            <>
              {data.results.length === 0 ? (
                <div className="lobby-empty" role="status">
                  <h2>
                    {data.total_tables === 0
                      ? 'The next poker night starts with you.'
                      : 'No tables match your filters.'}
                  </h2>
                  <p className="muted">
                    {data.total_tables === 0
                      ? 'There are no public tables yet. Create the first one.'
                      : 'Try another search, a higher buy-in, or include full tables.'}
                  </p>
                  {data.total_tables === 0 && (
                    <Link className="button primary" to="/tables/create">
                      Create the first table
                    </Link>
                  )}
                </div>
              ) : (
                <div
                  className="lobby-table-scroll"
                  role="region"
                  aria-label="Public poker tables"
                  tabIndex={0}
                >
                  <table className="lobby-table">
                    <caption className="sr-only">
                      Public Texas Hold’em tables and their current settings
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Table</th>
                        <th scope="col">Host</th>
                        <th scope="col">SB / BB</th>
                        <th scope="col">Buy-in</th>
                        <th scope="col">Min. balance</th>
                        <th scope="col">Players</th>
                        <th scope="col">Practice</th>
                        <th scope="col">Size</th>
                        <th scope="col">Status</th>
                        <th scope="col">
                          <span className="sr-only">Action</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.results.map(/* Convert this item into the value or UI element expected by the collection. */ (table) => (
                        <tr key={table.id}>
                          <th scope="row">
                            <Link to={`/tables/${table.id}`}>{table.name}</Link>
                          </th>
                          <td>{table.host.username}</td>
                          <td className="numeric">
                            {format(table.small_blind)} /{' '}
                            {format(table.big_blind)}
                          </td>
                          <td className="numeric">{format(table.buy_in)}</td>
                          <td className="numeric">
                            {format(table.minimum_balance)}
                          </td>
                          <td className="numeric">
                            {table.player_count} / {table.max_players}
                          </td>
                          <td>{table.bot_count ? `${table.bot_count} bots · ${table.bot_difficulty}` : '—'}</td>
                          <td className="numeric">{table.max_players}</td>
                          <td>
                            <span
                              className={`table-status ${table.player_count >= table.max_players ? 'full' : table.status === 'playing' ? 'playing' : 'available'}`}
                            >
                              {table.player_count >= table.max_players
                                ? 'Full'
                                : table.status === 'playing'
                                  ? 'Playing'
                                  : 'Available'}
                            </span>
                          </td>
                          <td>
                            {identityLoading || registered ? (
                              <button
                                className="button primary table-action"
                                type="button"
                                aria-label={`Join & Play at ${table.name}`}
                                disabled={!registered || joiningTableId !== null || !!disclaimer}
                                onClick={() => void join(table.id)}
                              >
                                {joiningTableId === table.id ? 'Joining…' : 'Join & Play'}
                              </button>
                            ) : (
                              <Link className="button primary table-action" to="/login"
                                aria-label={`Join & Play at ${table.name} (sign in required)`}>Join &amp; Play</Link>
                            )}
                            <Link
                              className="button quiet table-action"
                              aria-label={`Details for ${table.name}`}
                              to={`/tables/${table.id}`}
                            >
                              Details
                            </Link>
                            {joinError?.tableId === table.id && (
                              <p className="field-error" role="alert">
                                {joinError.message}{' '}
                                {joinError.otherTableId && <Link to={`/tables/${joinError.otherTableId}/play`}>Return to your game</Link>}
                              </p>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="lobby-browser-footer">
                <p role="status">
                  {data.count
                    ? `Showing ${(data.page - 1) * data.page_size + 1}–${Math.min(data.page * data.page_size, data.count)} of ${format(data.count)} matching tables`
                    : '0 matching tables'}
                  <span className="mobile-scroll-hint">
                    {' '}
                    · Scroll across for all settings
                  </span>
                </p>
                <nav className="lobby-pagination" aria-label="Results pages">
                  <button
                    type="button"
                    className="text-button"
                    disabled={!data.previous}
                    onClick={/* Return the derived value for the enclosing operation. */ () => changePage(data.page - 1)}
                  >
                    Previous
                  </button>
                  <span>
                    Page {data.page} of {data.total_pages}
                  </span>
                  <button
                    type="button"
                    className="text-button"
                    disabled={!data.next}
                    onClick={/* Return the derived value for the enclosing operation. */ () => changePage(data.page + 1)}
                  >
                    Next
                  </button>
                </nav>
              </div>
            </>
          )
        )}
      </section>
      <div className="lobby-footer">
        <div className="notice lobby-notice">
          <img src={info} alt="" />
          <div>
            <strong>All stakes use virtual chips.</strong>
            <p>
              Bot tables use non-transferable practice chips and do not award
              XP or achievements.
            </p>
          </div>
        </div>
        <button
          className="button"
          type="button"
          disabled={loading}
          onClick={/* Return the derived value for the enclosing operation. */ () => setAttempt(/* Handle the setAttempt callback using the current operation's state. */ (n) => n + 1)}
        >
          Refresh tables
        </button>
      </div>
      {disclaimer}
    </div>
  )
}
