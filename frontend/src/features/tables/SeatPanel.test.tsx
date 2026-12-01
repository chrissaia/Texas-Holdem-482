import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { ProfileContext } from '../profile/context'
import { SeatPanel } from './SeatPanel'
import type { PokerTable } from './types'

const table: PokerTable = { id: 1, name: 'Test table', host: { id: 1, username: 'host' }, is_public: true, max_players: 2, buy_in: 100, minimum_balance: 200, small_blind: 5, big_blind: 10, bot_count: 0, bot_difficulty: 'medium', player_count: 0, status: 'waiting', created_at: '', last_activity_at: '' }
const status = { table_id: 1, table_status: 'waiting', player_count: 0, chip_balance: 1000, disclaimer_accepted: true, seat: null, can_leave: true, other_table_id: null, csrf_token: 'server-token' }
const funded = { ...status, player_count: 1, chip_balance: 900, seat: { id: 1, buy_in: 100, stack: 100 } }
const response = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code })
const refresh = vi.fn()
const sync = vi.fn()
function page(registered = true, currentTable = table, loading = false) {
  return (
    <MemoryRouter>
      <ProfileContext.Provider value={{ registered, loading, error: '', profile: null, token: '', refresh, update: vi.fn() }}>
        <Routes>
          <Route path="/" element={<SeatPanel table={currentTable} onSync={sync} />} />
          <Route path="/tables/1/play" element={<h1>Game screen</h1>} />
          <Route path="/play" element={<h1>Play Poker</h1>} />
        </Routes>
      </ProfileContext.Provider>
    </MemoryRouter>
  )
}
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

test('joins from details using the server buy-in and opens play directly', async () => {
  const fetch = vi.fn((_path: string, init?: RequestInit) =>
    Promise.resolve(response(init?.method === 'POST' ? funded : status)),
  )
  vi.stubGlobal('fetch', fetch)
  render(page())
  fireEvent.click(await screen.findByRole('button', { name: /Join & Play/ }))
  expect(await screen.findByRole('heading', { name: 'Game screen' })).toBeInTheDocument()
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => init)).toEqual([
    expect.objectContaining({ body: '{}', headers: expect.objectContaining({ 'X-CSRFToken': 'server-token' }) }),
  ])
  expect(refresh).toHaveBeenCalledTimes(1)
})

test('leaving from details keeps the displayed seat and wallet in sync', async () => {
  const left = { ...status, cash_out: { seat_id: 1, chips: 100, is_practice: false }, viewer_id: 1 }
  let released = false
  const fetch = vi.fn((_path: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      released = true
      return Promise.resolve(response(left))
    }
    return Promise.resolve(response(released ? status : funded))
  })
  vi.stubGlobal('fetch', fetch)
  render(page())
  expect(await screen.findByRole('link', { name: 'Open poker table' })).toHaveAttribute('href', '/tables/1/play')
  fireEvent.click(screen.getByRole('button', { name: /Leave table/ }))
  expect(await screen.findByRole('heading', { name: 'Play Poker' })).toBeVisible()
  expect(fetch.mock.calls[1][1]).toMatchObject({ method: 'DELETE', body: '{"seat_id":1}' })
  expect(sync).toHaveBeenCalledWith(left)
  expect(refresh).toHaveBeenCalledTimes(1)
})

test('insufficient chips block joining and explain the threshold', async () => {
  const fetch = vi.fn().mockResolvedValue(response({ ...status, chip_balance: 199 }))
  vi.stubGlobal('fetch', fetch)
  render(page())
  expect(await screen.findByRole('button', { name: /Join & Play/ })).toBeDisabled()
  expect(screen.getByText(/You need at least 200 chips/)).toBeInTheDocument()
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('tables with bots still require wallet chips to join', async () => {
  const fetch = vi.fn((_path: string, init?: RequestInit) =>
    Promise.resolve(response({ ...(init?.method === 'POST' ? funded : status), chip_balance: 0 })),
  )
  vi.stubGlobal('fetch', fetch)
  render(page(true, { ...table, bot_count: 1 }))
  expect(await screen.findByText(/Joining reserves 100 chips from your wallet/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Join & Play · 100 chips' })).toBeDisabled()
  expect(screen.getByText(/You need at least 200 chips/)).toBeVisible()
})

test('exact minimum balance allows requesting a seat', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ ...status, chip_balance: 200 })))
  render(page())
  expect(await screen.findByRole('button', { name: /Join & Play/ })).toBeEnabled()
  expect(screen.queryByRole('link', { name: 'Open poker table' })).not.toBeInTheDocument()
})

test('server rejection after a stale balance is visible and the seat refreshes automatically', async () => {
  const detail = 'You need at least 200 chips to join this table.'
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(status))
    .mockResolvedValueOnce(response(status))
    .mockResolvedValueOnce(response({ detail }, 409))
    .mockResolvedValueOnce(response({ ...status, chip_balance: 100 })))
  render(page())
  fireEvent.click(await screen.findByRole('button', { name: /Join & Play/ }))
  expect(await screen.findByRole('alert')).toHaveTextContent('at least 200')
  await waitFor(() => expect(screen.getByRole('button', { name: /Join & Play/ })).toBeDisabled())
  expect(screen.getByRole('button', { name: 'Refresh seat' })).toBeEnabled()
  expect(refresh).not.toHaveBeenCalled()
})

test('guests get a sign-in link and no private request', () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  render(page(false))
  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login')
  expect(fetch).not.toHaveBeenCalled()
})

test('account loading is shown without offering a join', () => {
  vi.stubGlobal('fetch', vi.fn())
  render(page(false, table, true))
  expect(screen.getByRole('status')).toHaveTextContent('Checking your account')
})

test('failed status request can be retried', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(response(status)))
  render(page())
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByRole('button', { name: /Join & Play/ })).toBeEnabled()
})

test('another funded table links to the current seat', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ ...status, other_table_id: 5 })))
  render(page())
  expect(await screen.findByRole('link', { name: 'Return to your game' })).toHaveAttribute('href', '/tables/5/play')
  expect(screen.queryByRole('button', { name: /Join & Play/ })).not.toBeInTheDocument()
})

test('full playing tables prevent joining', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ ...status, table_status: 'playing', player_count: 2 })))
  render(page(true, { ...table, status: 'playing' }))
  expect(await screen.findByRole('button', { name: /Join & Play/ })).toBeDisabled()
  expect(screen.getByText('This table is full.')).toBeInTheDocument()
})

test('players can join a playing table for its next hand', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ ...status, table_status: 'playing', player_count: 1 })))
  render(page(true, { ...table, status: 'playing' }))
  expect(await screen.findByRole('button', { name: /Join & Play/ })).toBeEnabled()
  expect(screen.getByText(/dealt into the next hand/)).toBeInTheDocument()
})

test('seated players cannot leave a playing table', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ ...funded, table_status: 'playing', can_leave: false })))
  render(page(true, { ...table, status: 'playing' }))
  expect(await screen.findByRole('button', { name: /Leave table/ })).toBeDisabled()
  expect(screen.getByText(/Finish or fold your hand/)).toBeInTheDocument()
})

test('a folded player can leave during another active hand', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ ...funded, table_status: 'playing' })))
  render(page(true, { ...table, status: 'playing' }))
  expect(await screen.findByRole('button', { name: /Leave table/ })).toBeEnabled()
  expect(screen.getByText(/remaining table chips return/)).toBeInTheDocument()
})

test('a seat taken in another tab is discovered automatically on focus', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(status))
    .mockResolvedValueOnce(response(funded)))
  render(page())
  await screen.findByRole('button', { name: /Join & Play/ })
  fireEvent(window, new Event('focus'))
  expect(await screen.findByRole('link', { name: 'Open poker table' })).toBeVisible()
  expect(sync).toHaveBeenLastCalledWith(funded)
})

test('S3: joining a playing table saves disclaimer acceptance before buying in', async () => {
  let accepted = false
  const fetch = vi.fn((path: string, init?: RequestInit) => {
    if (path === '/api/auth/disclaimer/') {
      accepted = true
      return Promise.resolve(response({ state: 'registered', disclaimer_accepted: true, csrf_token: 'server-token' }))
    }
    if (init?.method === 'POST') {
      return Promise.resolve(response({ ...funded, table_status: 'playing', player_count: 2 }))
    }
    return Promise.resolve(response({ ...status, table_status: 'playing', player_count: 1, disclaimer_accepted: accepted }))
  })
  vi.stubGlobal('fetch', fetch)
  render(page(true, { ...table, status: 'playing' }))
  expect(await screen.findByText(/asked to accept the play-money disclaimer/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /Join & Play/ }))
  const dialog = await screen.findByRole('dialog', { name: 'Before you take a seat' })
  expect(dialog).toHaveTextContent('no real-world monetary value')

  const accept = screen.getByRole('button', { name: 'I accept' })
  expect(accept).toBeDisabled()
  fireEvent.click(screen.getByRole('checkbox', { name: /minimum age requirement/ }))
  fireEvent.click(accept)
  expect(await screen.findByRole('heading', { name: 'Game screen' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  const posts = fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
  expect(posts).toHaveLength(2)
  expect(posts[0][0]).toBe('/api/auth/disclaimer/')
  expect(posts[0][1]).toMatchObject({ body: '{}', headers: { 'X-CSRFToken': 'server-token' } })
  expect(posts[1][0]).toBe('/api/tables/1/seat/')
})

test('S3: closing the disclaimer does not join', async () => {
  const fetch = vi.fn((_path: string, _init?: RequestInit) =>
    Promise.resolve(response({ ...status, disclaimer_accepted: false })),
  )
  vi.stubGlobal('fetch', fetch)
  render(page())
  fireEvent.click(await screen.findByRole('button', { name: /Join & Play/ }))
  await screen.findByRole('dialog')
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
})

test('S3: a server disclaimer refusal opens the dialog instead of an error', async () => {
  vi.stubGlobal('fetch', vi.fn((_path: string, init?: RequestInit) => Promise.resolve(
    init?.method === 'POST'
      ? response({ detail: 'Accept the play-money disclaimer before joining a table.', code: 'disclaimer_required' }, 403)
      : response(status),
  )))
  render(page())
  fireEvent.click(await screen.findByRole('button', { name: /Join & Play/ }))
  expect(await screen.findByRole('dialog')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('S3: a failed acceptance shows an error and keeps the dialog open', async () => {
  vi.stubGlobal('fetch', vi.fn((path: string) => Promise.resolve(
    path === '/api/auth/disclaimer/'
      ? response({ detail: 'Server error' }, 500)
      : response({ ...status, disclaimer_accepted: false }),
  )))
  render(page())
  fireEvent.click(await screen.findByRole('button', { name: /Join & Play/ }))
  fireEvent.click(await screen.findByRole('checkbox'))
  fireEvent.click(screen.getByRole('button', { name: 'I accept' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('could not save your acceptance')
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})
