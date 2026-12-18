import { useEffect, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { AdRewards } from '../profile/AdRewards'
import { listTables, TABLE_LIST_POLL_MS } from './api'
import { LobbyTableList } from './LobbyTableList'
import { PrivateTablesPage } from './PrivateTablesPage'
import type { CashOutResult, TableList } from './types'
import { useTableJoin } from './useTableJoin'
import { SEAT_OPTIONS } from './validation'
import './lobby.css'

const format = (amount: number) => amount.toLocaleString('en-US')
const advancedFilters = ['min_buy_in', 'max_buy_in', 'big_blind', 'max_players']

export function PokerTablesPage({ view = 'public', accountId }: {
  view?: 'public' | 'mine'
  accountId?: number | null
} = {}) {
  const [params] = useSearchParams()
  const tabSearch = params.toString()
  const mine = view === 'mine'
  return (
    <div className="lobby-page">
      <header className="lobby-intro">
        <div className="lobby-title-row">
          <div>
            <h1>Play Poker</h1>
            <p className="muted">Find a game and take an open seat.</p>
          </div>
          <Link className="button" to="/tables/create">Create Table</Link>
        </div>
        <nav className="lobby-tabs" aria-label="Poker tables">
          <Link to={{ pathname: '/play', search: tabSearch }} aria-current={!mine ? 'page' : undefined}>Public Games</Link>
          <Link to={{ pathname: '/tables/private', search: tabSearch }} aria-current={mine ? 'page' : undefined}>My Tables</Link>
        </nav>
      </header>
      {mine ? <PrivateTablesPage /> : <PublicGames accountId={accountId} />}
    </div>
  )
}

function PublicGames({ accountId }: { accountId?: number | null }) {
  const cashOut = (useLocation().state as { cashOut?: CashOutResult } | null)?.cashOut
  const [params, setParams] = useSearchParams()
  const [attempt, setAttempt] = useState(0)
  const joining = useTableJoin()
  const [response, setResponse] = useState<{ key: string; data?: TableList; error?: string } | null>(null)
  const queryParams = new URLSearchParams(params)
  if (!queryParams.has('available_seats')) queryParams.set('available_seats', 'true')
  const query = queryParams.toString()
  const requestKey = `${query}:${attempt}`
  const state = response?.key === requestKey ? response : null
  const data = state?.data
  const available = queryParams.get('available_seats') === 'true'
  const botTablesOnly = queryParams.get('bot_tables') === 'true'
  const search = params.get('search') || ''
  const filterCount = advancedFilters.filter(field => params.has(field)).length
  const refresh = () => setAttempt(value => value + 1)

  useEffect(() => {
    let active = true
    let loaded = false
    let timer: number | undefined
    const load = async () => {
      try {
        const value = await listTables(query)
        if (!active) return
        loaded = true
        setResponse({ key: requestKey, data: value })
      } catch (cause) {
        if (!active) return
        let error = 'We could not load public tables. Please try again.'
        if (cause instanceof ApiError && cause.status === 400)
          error = 'Some table filters are invalid. Reset filters to continue.'
        else if (cause instanceof ApiError && cause.status === 404)
          error = 'This results page is no longer available. Reset filters to return to the first page.'
        else if (loaded) return
        setResponse({ key: requestKey, error })
      } finally {
        if (active) timer = window.setTimeout(load, TABLE_LIST_POLL_MS)
      }
    }
    void load()
    return () => { active = false; window.clearTimeout(timer) }
  }, [query, requestKey])

  function updateFilter(name: string, value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set(name, value)
    else next.delete(name)
    next.delete('page')
    setParams(next)
  }

  function changePage(page: number) {
    const next = new URLSearchParams(params)
    next.set('page', String(page))
    setParams(next)
  }

  return (
    <>
      <AdRewards key={accountId ?? undefined} placement="lobby" />
      {cashOut && accountId === cashOut.viewer_id && (
        <p className="notice success-notice" role="status">
          <strong>{cashOut.cash_out.is_practice
            ? 'Left retired practice table. Legacy practice chips were discarded.'
            : `Cashed out ${format(cashOut.cash_out.chips)} chips.`}</strong>
          {' '}{cashOut.cash_out.is_practice ? 'Wallet balance' : 'Wallet after cash-out'}: {format(cashOut.chip_balance)} chips.
        </p>
      )}
      <section className="panel lobby-controls" aria-label="Browse public games">
        <div className="lobby-search-controls">
          <form className="form-field" onSubmit={event => {
            event.preventDefault()
            updateFilter('search', String(new FormData(event.currentTarget).get('search') || '').trim())
          }}>
            <label htmlFor="lobby-search">Search tables or hosts</label>
            <div className="lobby-search-input">
              <input key={search} id="lobby-search" name="search" type="search"
                defaultValue={search} maxLength={150} placeholder="Table name or host" />
              <button className="text-button" type="submit">Search</button>
            </div>
          </form>
          <div className="form-field">
            <label htmlFor="lobby-sort">Sort by</label>
            <select id="lobby-sort" value={params.get('ordering') || 'newest'}
              onChange={event => updateFilter('ordering', event.target.value)}>
              <option value="newest">Newest first</option>
              <option value="name">Table name A–Z</option>
              <option value="buy_in">Buy-in: low to high</option>
              <option value="-buy_in">Buy-in: high to low</option>
              <option value="blinds">Blinds: low to high</option>
              <option value="players">Most players</option>
            </select>
          </div>
        </div>
        <div className="lobby-toggles">
          <button className="button" type="button" aria-pressed={available}
            onClick={() => updateFilter('available_seats', available ? 'false' : 'true')}>Available seats</button>
          <button className="button" type="button" aria-pressed={botTablesOnly}
            onClick={() => updateFilter('bot_tables', botTablesOnly ? '' : 'true')}>Bot tables</button>
          <button className="text-button lobby-refresh" type="button" disabled={!state} onClick={refresh}>Refresh tables</button>
        </div>
        <details className="lobby-filters" open={state?.error ? true : undefined}>
          <summary>Filters{filterCount > 0 ? ` · ${filterCount}` : ''}</summary>
          <div className="lobby-filter-fields">
            <div className="form-field">
              <label htmlFor="minimum-buy-in-filter">Minimum buy-in</label>
              <input id="minimum-buy-in-filter" type="number" min="1" step="1" value={params.get('min_buy_in') || ''}
                onChange={event => updateFilter('min_buy_in', event.target.value)} />
            </div>
            <div className="form-field">
              <label htmlFor="buy-in-filter">Maximum buy-in</label>
              <select id="buy-in-filter" value={params.get('max_buy_in') || ''}
                onChange={event => updateFilter('max_buy_in', event.target.value)}>
                <option value="">Any amount</option>
                {[400, 1000, 2000, 20000].map(amount => <option key={amount} value={amount}>Up to {format(amount)} chips</option>)}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="blinds-filter">Blind level</label>
              <select id="blinds-filter" value={params.get('big_blind') || ''}
                onChange={event => updateFilter('big_blind', event.target.value)}>
                <option value="">All blinds</option>
                {[10, 20, 50, 100, 1000].map(amount => <option key={amount} value={amount}>{format(amount / 2)} / {format(amount)}</option>)}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="players-filter">Table size</label>
              <select id="players-filter" value={params.get('max_players') || ''}
                onChange={event => updateFilter('max_players', event.target.value)}>
                <option value="">All sizes</option>
                {SEAT_OPTIONS.map(size => <option key={size} value={size}>{size} seats</option>)}
              </select>
            </div>
          </div>
          <button className="text-button" type="button" onClick={() => { setParams({}); refresh() }}>Reset filters</button>
        </details>
      </section>

      <section className="panel lobby-browser" aria-label="Public table results" aria-busy={!state}>
        {!state ? <p role="status" className="lobby-empty">Loading public tables…</p> : state.error ? (
          <div className="lobby-empty"><p role="alert">{state.error}</p>
            <button className="button" type="button" onClick={refresh}>Try again</button>
          </div>
        ) : data && (
          <>
            {data.results.length ? <LobbyTableList tables={data.results} label="Public games" joining={joining} /> : (
              <div className="lobby-empty" role="status">
                <h2>{data.total_tables ? 'No tables match your filters.' : 'No public tables yet.'}</h2>
                {!data.total_tables && <Link className="button" to="/tables/create">Create the first table</Link>}
              </div>
            )}
            {data.count > 0 && <div className="lobby-browser-footer">
              <p role="status">Showing {(data.page - 1) * data.page_size + 1}–{Math.min(data.page * data.page_size, data.count)} of {format(data.count)} matching tables</p>
              {data.total_pages > 1 && <nav className="lobby-pagination" aria-label="Results pages">
                <button type="button" className="text-button" disabled={!data.previous} onClick={() => changePage(data.page - 1)}>Previous</button>
                <span>Page {data.page} of {data.total_pages}</span>
                <button type="button" className="text-button" disabled={!data.next} onClick={() => changePage(data.page + 1)}>Next</button>
              </nav>}
            </div>}
          </>
        )}
      </section>
      {joining.disclaimer}
    </>
  )
}
