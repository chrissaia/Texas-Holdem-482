import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { AppRoutes } from '../../App'
import type { GameState, PokerTable } from './types'

vi.mock('../achievements/RewardNotifications', () => ({ RewardNotifications: () => null }))

const host = { id: 7, username: 'Chris' }
const context = { host, csrf_token: 'create-token' }
const table: PokerTable = {
  id: 12,
  name: "Chris's Table",
  host,
  max_players: 6,
  buy_in: 1000,
  minimum_balance: 1000,
  small_blind: 25,
  big_blind: 50,
  bot_count: 0,
  bot_difficulty: 'medium',
  is_public: true,
  player_count: 0,
  status: 'waiting',
  created_at: '2026-10-20T00:00:00Z',
  last_activity_at: '2026-10-20T00:00:00Z',
}
const seatStatus = {
  table_id: table.id,
  table_status: 'waiting',
  player_count: 0,
  chip_balance: 2500,
  seat: null,
  can_leave: true,
  other_table_id: null,
  disclaimer_accepted: true,
  csrf_token: 'seat-token',
}

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status })

function setup(overrides: {
  saved?: PokerTable
  context?: () => Response
  create?: () => Response | Promise<Response>
  seat?: (init?: RequestInit) => Response
  path?: string
} = {}) {
  const saved = overrides.saved ?? table
  const game: GameState = {
    table: saved, viewer_id: host.id, game: null, last_hand: null, seated_players: [],
    viewer_seat: { id: 1, stack: saved.buy_in, can_leave: true, leave_after_hand: false },
    csrf_token: 'seat-token',
  }
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.includes('creation-context')) return overrides.context?.() ?? respond(context)
    if (init?.method === 'POST' && (path === '/api/tables/' || path === '/api/tables/private/')) {
      return overrides.create?.() ?? respond(saved, 201)
    }
    if (path === '/api/tables/12/seat/') {
      return overrides.seat?.(init) ?? respond(init?.method === 'POST'
        ? { ...seatStatus, seat: { id: 1, buy_in: saved.buy_in, stack: saved.buy_in } }
        : seatStatus)
    }
    if (path === '/api/tables/12/game/') return respond(game)
    if (path === '/api/tables/12/') return respond(saved)
    if (path === '/api/tables/current-seat/') return respond({ table_id: null })
    if (path.startsWith('/api/tables/?')) return respond({ results: [], count: 0, total_tables: 0 })
    if (path === '/api/profile/') return respond({
      ...host, avatar_url: null, chip_balance: 1500, starting_chips_granted_at: null,
      daily_reward: { amount: 500, available: false, next_claim_at: null },
      csrf_token: 'seat-token',
    })
    return respond({}, 404)
  })
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('WebSocket', undefined)
  const app = render(
    <MemoryRouter initialEntries={[overrides.path ?? '/tables/create']}>
      <AppRoutes />
    </MemoryRouter>,
  )
  const posts = () => fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
  return { ...app, fetch, posts }
}

async function submit() {
  const button = screen.getByRole('button', { name: 'Create & Play' })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
}

function openAdvanced() {
  fireEvent.click(screen.getByText('Advanced settings', { selector: 'summary' }))
}

afterEach(() => vi.unstubAllGlobals())

test('creates with an optional name and seats the host at the saved buy-in', async () => {
  const { posts } = setup({ saved: { ...table, buy_in: 1500, minimum_balance: 1500 } })
  expect(screen.getByRole('radio', { name: 'Public' })).toBeChecked()
  expect(screen.getByLabelText('Opponents')).toHaveDisplayValue('People only (no bots)')
  fireEvent.change(screen.getByLabelText('Buy-in (chips)'), { target: { value: '1500' } })
  await submit()
  expect(await screen.findByRole('heading', { name: table.name })).toBeVisible()
  expect(posts()).toHaveLength(2)
  const [[createPath, createOptions], [seatPath, seatOptions]] = posts()
  expect(createPath).toBe('/api/tables/')
  expect(createOptions?.credentials).toBe('same-origin')
  expect(createOptions?.headers).toMatchObject({ 'X-CSRFToken': 'create-token' })
  expect(JSON.parse(String(createOptions?.body))).toEqual({
    max_players: 6, buy_in: 1500, minimum_balance: 1500, small_blind: 25,
    big_blind: 50, bot_count: 0, bot_difficulty: 'medium',
  })
  expect(seatPath).toBe('/api/tables/12/seat/')
  expect(seatOptions?.headers).toMatchObject({ 'X-CSRFToken': 'seat-token' })
  expect(JSON.parse(String(seatOptions?.body))).toEqual({})
})

test('preserves an optional custom name and the existing private endpoint', async () => {
  const customName = 'Friday poker'
  const { posts } = setup({ saved: { ...table, name: customName, is_public: false } })
  fireEvent.click(screen.getByRole('radio', { name: 'Private' }))
  expect(screen.getByText('Only you and invited friends can join.')).toBeVisible()
  openAdvanced()
  expect(screen.getByLabelText(/Table name/)).toHaveValue('')
  fireEvent.change(screen.getByLabelText(/Table name/), { target: { value: `  ${customName}  ` } })
  await submit()
  expect(await screen.findByRole('heading', { name: customName })).toBeVisible()
  const [[path, options]] = posts()
  expect(path).toBe('/api/tables/private/')
  const body = JSON.parse(String(options?.body))
  expect(body.name).toBe(customName)
  expect(body).not.toHaveProperty('host')
  expect(body).not.toHaveProperty('is_public')
})

test('shows the saved table and details if seating fails', async () => {
  const { posts } = setup({
    seat: init => init?.method === 'POST'
      ? respond({ detail: 'You need at least 1,000 chips to join this table.' }, 400)
      : respond(seatStatus),
  })
  await submit()
  expect(await screen.findByRole('alert')).toHaveTextContent('You need at least 1,000 chips')
  expect(screen.getByRole('heading', { name: `${table.name} is ready` })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Join & Play' })).toBeEnabled()
  expect(screen.getByRole('link', { name: 'Table details' })).toHaveAttribute('href', '/tables/12')
  expect(posts().map(([path]) => path)).toEqual(['/api/tables/', '/api/tables/12/seat/'])
})

test('leaves a private table saved if the host declines the disclaimer', async () => {
  const { posts } = setup({
    saved: { ...table, is_public: false },
    seat: () => respond({ ...seatStatus, disclaimer_accepted: false }),
  })
  fireEvent.click(screen.getByRole('radio', { name: 'Private' }))
  await submit()
  const dialog = await screen.findByRole('dialog', { name: 'Before you take a seat' })
  expect(posts().map(([path]) => path)).toEqual(['/api/tables/private/'])
  fireEvent.click(within(dialog).getByRole('button', { name: 'Not now' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'My Tables' })).toHaveAttribute('href', '/tables/private')
  expect(screen.getByRole('link', { name: 'Table details' })).toHaveAttribute('href', '/tables/12')
  expect(screen.getByRole('button', { name: 'Join & Play' })).toBeEnabled()
})

test('reveals advanced settings when an optional override fails validation', async () => {
  const { posts } = setup()
  openAdvanced()
  const minimum = screen.getByLabelText(/Minimum balance/)
  fireEvent.change(minimum, { target: { value: '900' } })
  openAdvanced()
  expect(minimum.closest('details')).not.toHaveAttribute('open')
  await submit()
  expect(minimum.closest('details')).toHaveAttribute('open')
  expect(screen.getByText('Minimum balance must be at least the buy-in.')).toBeVisible()
  expect(posts()).toHaveLength(0)
})

test('small blind and available bot seats stay synchronized with the setup', async () => {
  const { posts } = setup()
  const small = screen.getByLabelText('Small blind')
  const big = screen.getByLabelText('Big blind')
  fireEvent.change(small, { target: { value: '40' } })
  expect(big).toHaveTextContent('80')
  fireEvent.change(small, { target: { value: '' } })
  expect(big).toHaveTextContent('—')
  fireEvent.change(small, { target: { value: '15' } })
  expect(big).toHaveTextContent('30')

  const opponents = screen.getByLabelText('Opponents')
  fireEvent.change(opponents, { target: { value: '5' } })
  fireEvent.change(screen.getByLabelText('Table size'), { target: { value: '2' } })
  expect(opponents).toHaveDisplayValue('1 bot')
  expect(screen.getByLabelText('Buy-in (practice chips)')).toBeVisible()
  openAdvanced()
  fireEvent.change(screen.getByLabelText('Bot difficulty'), { target: { value: 'hard' } })
  await submit()
  await screen.findByRole('heading', { name: table.name })
  expect(JSON.parse(String(posts()[0][1]?.body))).toMatchObject({
    small_blind: 15, big_blind: 30, max_players: 2, bot_count: 1, bot_difficulty: 'hard',
  })
})

test('anonymous users may configure but cannot submit', async () => {
  const { posts } = setup({ context: () => respond({ ...context, host: null }) })
  expect(await screen.findByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login')
  expect(screen.getByRole('button', { name: 'Create & Play' })).toBeDisabled()
  fireEvent.submit(screen.getByLabelText('Opponents').closest('form')!)
  expect(posts()).toHaveLength(0)
})

test('session context loading disables creation and can be retried after failure', async () => {
  let first = true
  setup({
    context: () => {
      if (first) {
        first = false
        throw new TypeError('offline')
      }
      return respond(context)
    },
  })
  expect(screen.getByText('Checking your session…')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Create & Play' })).toBeDisabled()
  expect(await screen.findByRole('alert')).toHaveTextContent('We could not check your session')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Create & Play' })).toBeEnabled())
})

test.each([
  [400, { name: ['This table name was rejected.'] }, 'Please check the highlighted settings'],
  [403, { detail: 'CSRF Failed' }, 'Your session could not be verified'],
  [503, { detail: 'Database unavailable' }, 'Database unavailable'],
])('handles server error %s without losing form values', async (status, body, message) => {
  const { fetch } = setup({ create: () => respond(body, status) })
  openAdvanced()
  const name = screen.getByLabelText(/Table name/)
  fireEvent.change(name, { target: { value: 'Friday poker' } })
  await submit()
  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  expect(name).toHaveValue('Friday poker')
  if (status === 400) expect(screen.getByText('This table name was rejected.')).toBeVisible()
  if (status === 403) {
    fireEvent.click(screen.getByRole('button', { name: 'Refresh session' }))
    await waitFor(() => expect(fetch.mock.calls.filter(([path]) => path.includes('creation-context'))).toHaveLength(2))
  }
})

test('network failure reports the error without retrying the create POST', async () => {
  const { posts } = setup({ create: () => { throw new TypeError('offline') } })
  await submit()
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to reach RIVR')
  expect(posts()).toHaveLength(1)
})

test('prevents duplicate creation while waiting for the response', async () => {
  let finish!: (response: Response) => void
  const { posts } = setup({ create: () => new Promise(resolve => { finish = resolve }) })
  await submit()
  expect(screen.getByRole('button', { name: 'Creating table…' })).toBeDisabled()
  fireEvent.submit(screen.getByLabelText('Opponents').closest('form')!)
  fireEvent.click(screen.getByRole('link', { name: 'Cancel' }))
  expect(screen.getByLabelText('Opponents')).toBeVisible()
  expect(posts()).toHaveLength(1)
  finish(respond(table, 201))
  expect(await screen.findByRole('heading', { name: table.name })).toBeVisible()
})

test('cancel returns home and Play Poker leads back to creation', async () => {
  const { posts } = setup()
  fireEvent.click(screen.getByRole('link', { name: 'Cancel' }))
  expect(screen.getByText('Make room for your next poker night.')).toBeVisible()
  fireEvent.click(screen.getByRole('link', { name: 'Play Poker →' }))
  fireEvent.click(await screen.findByRole('link', { name: 'Create Table' }))
  expect(screen.getByRole('heading', { name: 'Create Table' })).toBeVisible()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Create & Play' })).toBeEnabled())
  expect(posts()).toHaveLength(0)
})

test('missing table and unknown route have useful recovery screens', async () => {
  const view = setup({ path: '/tables/999' })
  expect(screen.getByText('Loading table…')).toBeVisible()
  expect(await screen.findByRole('alert')).toHaveTextContent('This table could not be loaded')
  view.unmount()
  setup({ path: '/missing' })
  expect(screen.getByText('Page not found')).toBeVisible()
})
