/**
 * Regression tests: tables/PlayPokerPage.test.tsx.
 * Exercises observable behavior and isolates API or browser dependencies.
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { stubFetch } from '../../test/fetch'
import { AppRoutes } from '../../App'
import { TABLE_LIST_POLL_MS } from './api'

// Background rewards are tested separately; keep table API fixtures scoped here.
vi.mock('../achievements/RewardNotifications', () => ({ RewardNotifications: () => null }))
import type { GameState, PokerTable, TableList } from './types'

const host = { id: 7, username: 'Mira' }
const context = { host, csrf_token: 'test-csrf' }
const blue: PokerTable = {
  id: 12,
  name: 'Blue Hour',
  host,
  max_players: 6,
  buy_in: 1000,
  minimum_balance: 1000,
  small_blind: 25,
  big_blind: 50,
  bot_count: 0,
  bot_difficulty: 'medium',
  is_public: true,
  player_count: 4,
  status: 'waiting',
  created_at: '2026-10-19T00:00:00Z',
  last_activity_at: '2026-10-19T00:00:00Z',
}
const seatStatus = {
  table_id: blue.id, table_status: 'waiting', player_count: blue.player_count,
  viewer_id: host.id,
  chip_balance: 2000, seat: null, can_leave: true, other_table_id: null,
  disclaimer_accepted: true, csrf_token: 'test-csrf',
}
const fundedSeat = { id: 17, buy_in: blue.buy_in, stack: blue.buy_in }
const game: GameState = {
  table: blue, viewer_id: host.id, game: null, last_hand: null, seated_players: [],
  viewer_seat: { id: fundedSeat.id, stack: fundedSeat.stack, can_leave: true, leave_after_hand: false },
  csrf_token: 'test-csrf',
}
/** Respond for this module's test scenario. */
const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status })
/** Results for this module's test scenario. */
const results = (
  tables: PokerTable[] = [blue],
  overrides: Partial<TableList> = {},
): TableList => ({
  count: tables.length,
  next: null,
  previous: null,
  page: 1,
  page_size: 8,
  total_pages: 1,
  total_tables: tables.length,
  total_players: tables.reduce(/* Handle the reduce callback using the current operation's state. */ (sum, t) => sum + t.player_count, 0),
  results: tables,
  ...overrides,
})
/** Setup for this module's test scenario. */
function setup(
  handler: (
    url: URL,
    init?: RequestInit,
  ) => Response | Promise<Response> = /* Return the derived value for the enclosing operation. */ () => respond(results()),
  path = '/play',
  options: {
    currentSeat?: () => Response
    seat?: (init?: RequestInit) => Response | Promise<Response>
    profile?: () => Response | Promise<Response>
    anonymous?: boolean
  } = {},
) {
  const fetch = vi
    .fn()
    .mockImplementation(/* Handle the mockImplementation callback using the current operation's state. */ (path: string, init?: RequestInit) => {
      const url = new URL(path, 'http://localhost')
      if (url.pathname === '/api/tables/current-seat/') return options.currentSeat?.() ?? respond({ table_id: null })
      return Promise.resolve(
        url.pathname.includes('creation-context')
          ? respond(options.anonymous ? { ...context, host: null } : context)
          : url.pathname.endsWith('/seat/')
            ? options.seat?.(init) ?? respond(seatStatus)
            : url.pathname.startsWith('/api/messages/tables/')
              ? respond({ table_id: blue.id, can_post: false, player_count: blue.player_count, messages: [], csrf_token: 'test-csrf' })
            : url.pathname === '/api/profile/'
              ? options.profile?.() ?? respond({ id: host.id, username: host.username, avatar_url: null, chip_balance: 2000, starting_chips_granted_at: null, daily_reward: { amount: 500, available: false, next_claim_at: null }, csrf_token: 'test-csrf' })
              : url.pathname === '/api/profile/ads/'
                ? respond({ ads: [], daily_limit: 3, remaining: 3 })
                : handler(url, init),
      )
    })
  stubFetch(fetch)
  vi.stubGlobal('WebSocket', undefined)
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
      <BackButton />
    </MemoryRouter>,
  )
  return fetch
}
/** Render the back button interface and its current state. */
function BackButton() {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  return <>
    <button onClick={() => navigate(-1)}>Browser back</button>
    <output data-testid="route">{pathname}{search}</output>
  </>
}
/** List calls for this module's test scenario. */
const listCalls = (fetch: ReturnType<typeof vi.fn>) =>
  fetch.mock.calls.filter(/* Keep only entries satisfying the surrounding collection rule. */ ([path]) => String(path).startsWith('/api/tables/?'))
function openFilters() {
  fireEvent.click(screen.getByText(/^Filters/, { selector: 'summary' }))
}
async function clickJoinButton() {
  const button = await screen.findByRole('button', { name: 'Join & Play at Blue Hour' })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

test('loads public database-shaped data and opens saved table details', /* Verify loads public database-shaped data and opens saved table details. */ async () => {
  setup(/* Handle the setup callback using the current operation's state. */ (url) =>
    url.pathname.endsWith('/12/') ? respond(blue) : respond(results()),
  )
  expect(screen.getByText('Checking your account…')).toBeVisible()
  expect(await screen.findByRole('link', { name: 'Blue Hour' })).toBeVisible()
  expect(screen.getByText('Find a game and take an open seat.')).toBeVisible()
  const table = screen.getByRole('table')
  expect(within(table).getByText('4 / 6')).toBeVisible()
  expect(within(table).getByText('25 / 50')).toBeVisible()
  expect(within(table).getByText('2 open')).toBeVisible()
  expect(within(table).getByText('1,000')).toBeVisible()
  await waitFor(() => expect(
    within(table).getByRole('button', { name: 'Join & Play at Blue Hour' }),
  ).toBeEnabled())
  fireEvent.click(screen.getByRole('link', { name: 'Details for Blue Hour' }))
  expect(await screen.findByText('Hosted by Mira')).toBeVisible()
  expect(await screen.findByRole('button', { name: /Join & Play/ })).toBeEnabled()
  expect(screen.getByRole('link', { name: /Watch table/ })).toHaveAttribute('href', '/tables/12/watch')
  fireEvent.click(screen.getByRole('link', { name: '← Back to Play Poker' }))
  expect(await screen.findByRole('link', { name: 'Blue Hour' })).toBeVisible()
})

test('search submits trimmed terms and filters/sort combine in URL requests', /* Verify search submits trimmed terms and filters/sort combine in URL requests. */ async () => {
  const fetch = setup()
  await screen.findByRole('link', { name: 'Blue Hour' })
  fireEvent.change(screen.getByRole('searchbox'), {
    target: { value: '  Mira  ' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  await waitFor(/* Wait for the expected asynchronous UI or request state. */ () =>
    expect(
      new URL(listCalls(fetch).at(-1)![0], 'http://local').searchParams.get(
        'search',
      ),
    ).toBe('Mira'),
  )
  openFilters()
  for (const [label, value] of [
    ['Maximum buy-in', '1000'],
    ['Blind level', '50'],
    ['Table size', '6'],
    ['Sort by', 'buy_in'],
  ]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
    await waitFor(/* Wait for the expected asynchronous UI or request state. */ () =>
      expect(
        screen.queryByText('Loading public tables…'),
      ).not.toBeInTheDocument(),
    )
  }
  const query = new URL(listCalls(fetch).at(-1)![0], 'http://local')
    .searchParams
  expect(Object.fromEntries(query)).toMatchObject({
    search: 'Mira',
    max_buy_in: '1000',
    big_blind: '50',
    max_players: '6',
    ordering: 'buy_in',
    available_seats: 'true',
  })
  fireEvent.click(screen.getByRole('button', { name: /Available seats/ }))
  await waitFor(/* Wait for the expected asynchronous UI or request state. */ () =>
    expect(
      new URL(listCalls(fetch).at(-1)![0], 'http://local').searchParams.get(
        'available_seats',
      ),
    ).toBe('false'),
  )
  expect(
    screen.getByRole('button', { name: /Available seats/ }),
  ).toHaveAttribute('aria-pressed', 'false')
})

test('filter changes reset page and browser back restores previous filters', /* Verify filter changes reset page and browser back restores previous filters. */ async () => {
  const fetch = setup(
    /* Handle the setup callback using the current operation's state. */
    () => respond(results()),
    '/play?search=Mira&page=2&ordering=name',
  )
  await screen.findByRole('link', { name: 'Blue Hour' })
  expect(screen.getByRole('searchbox')).toHaveValue('Mira')
  openFilters()
  fireEvent.change(screen.getByLabelText('Maximum buy-in'), {
    target: { value: '400' },
  })
  await screen.findByRole('link', { name: 'Blue Hour' })
  expect(
    new URL(listCalls(fetch).at(-1)![0], 'http://local').searchParams.has(
      'page',
    ),
  ).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
  await screen.findByRole('link', { name: 'Blue Hour' })
  expect(screen.getByLabelText('Maximum buy-in')).toHaveValue('')
  expect(
    new URL(listCalls(fetch).at(-1)![0], 'http://local').searchParams.get(
      'page',
    ),
  ).toBe('2')
})

test('pagination preserves filters and updates the matching range', /* Verify pagination preserves filters and updates the matching range. */ async () => {
  const fetch = setup(/* Handle the setup callback using the current operation's state. */ (url) => {
    const page = Number(url.searchParams.get('page') || 1)
    return respond(
      results([blue], {
        page,
        page_size: 1,
        count: 2,
        total_tables: 2,
        total_pages: 2,
        next: page === 1 ? 'next' : null,
        previous: page === 2 ? 'previous' : null,
      }),
    )
  }, '/play?search=Mira&page_size=1')
  await screen.findByText('Showing 1–1 of 2 matching tables')
  expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  await screen.findByText('Showing 2–2 of 2 matching tables')
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  expect(listCalls(fetch).at(-1)![0]).toContain('search=Mira')
  fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
  await screen.findByText('Showing 1–1 of 2 matching tables')
})

test('empty lobby invites creation without fake rows', /* Verify empty lobby invites creation without fake rows. */ async () => {
  setup(/* Handle the setup callback using the current operation's state. */ () => respond(results([])))
  expect(
    await screen.findByText('No public tables yet.'),
  ).toBeVisible()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('link', { name: 'Create the first table' }))
  expect(await screen.findByRole('heading', { name: 'Create Table' })).toBeVisible()
})

test('no-match message and reset clear search, filters, sorting, and page', /* Verify no-match message and reset clear search, filters, sorting, and page. */ async () => {
  const fetch = setup(
    /* Handle the setup callback using the current operation's state. */
    () => respond(results([], { total_tables: 3 })),
    '/play?search=missing&max_players=2&ordering=name&page=2',
  )
  expect(await screen.findByText('No tables match your filters.')).toBeVisible()
  openFilters()
  fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }))
  await waitFor(/* Wait for the expected asynchronous UI or request state. */ () =>
    expect(listCalls(fetch).at(-1)![0]).toBe(
      '/api/tables/?available_seats=true',
    ),
  )
  expect(screen.getByRole('searchbox')).toHaveValue('')
  expect(screen.getByLabelText('Sort by')).toHaveValue('newest')
})

test.each([
  [400, 'Some table filters are invalid'],
  [404, 'This results page is no longer available'],
  [503, 'We could not load public tables'],
])('server error %s is actionable and retryable', /* Handle the enclosing callback using the current operation's state. */ async (status, message) => {
  let fail = true
  setup(/* Handle the setup callback using the current operation's state. */ () => (fail ? respond({}, status) : respond(results())))
  expect(await screen.findByRole('alert')).toHaveTextContent(message)
  fail = false
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByRole('link', { name: 'Blue Hour' })).toBeVisible()
})

test('network failure can recover and manual refresh gets current occupancy', /* Verify network failure can recover and manual refresh gets current occupancy. */ async () => {
  let requests = 0
  setup(/* Handle the setup callback using the current operation's state. */ () => {
    requests++
    if (requests === 1) return Promise.reject(new Error('offline'))
    return respond(results([{ ...blue, player_count: requests === 2 ? 4 : 5 }]))
  })
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('4 / 6')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Refresh tables' }))
  expect(await screen.findByText('5 / 6')).toBeVisible()
})

test('an expired bot table disappears from an open lobby automatically', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let expired = false
  const botTable: PokerTable = { ...blue, id: 13, name: 'Bot practice', bot_count: 1 }
  setup(() => respond(results(expired ? [blue] : [blue, botTable])))
  expect(await screen.findByRole('link', { name: 'Bot practice' })).toBeVisible()

  expired = true
  await act(async () => { await vi.advanceTimersByTimeAsync(TABLE_LIST_POLL_MS) })
  expect(screen.queryByRole('link', { name: 'Bot practice' })).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Blue Hour' })).toBeVisible()
})

test('out-of-order responses cannot replace the latest search', /* Verify out-of-order responses cannot replace the latest search. */ async () => {
  let finish!: (response: Response) => void
  setup(/* Handle the setup callback using the current operation's state. */ (url) =>
    url.searchParams.get('search') === 'latest'
      ? respond(results([{ ...blue, name: 'Latest table' }]))
      : new Promise(/* Return the derived value for the enclosing operation. */ (resolve) => {
          finish = resolve
        }),
  )
  fireEvent.change(await screen.findByRole('searchbox'), {
    target: { value: 'latest' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  expect(
    await screen.findByRole('link', { name: 'Latest table' }),
  ).toBeVisible()
  finish(respond(results([{ ...blue, name: 'Stale table' }])))
  await waitFor(/* Wait for the expected asynchronous UI or request state. */ () =>
    expect(screen.queryByText('Stale table')).not.toBeInTheDocument(),
  )
})

test('full and playing statuses are distinct and filters show only implemented options', /* Verify full and playing statuses are distinct and filters show only implemented options. */ async () => {
  setup(
    /* Handle the setup callback using the current operation's state. */
    () =>
      respond(
        results([
          { ...blue, player_count: 6 },
          { ...blue, id: 13, name: 'Playing table', status: 'playing' },
        ]),
      ),
    '/play?available_seats=false',
  )
  expect(await screen.findByText('Full')).toBeVisible()
  expect(screen.getByText('Playing')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Friends playing' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Bot tables' })).toBeEnabled()
})

const seatPosts = (fetch: ReturnType<typeof vi.fn>) =>
  fetch.mock.calls.filter(([path, init]) => path === '/api/tables/12/seat/' && init?.method === 'POST')

test('the confirmed buy-in updates the visible wallet while the profile refresh is pending', async () => {
  let joined = false
  setup(url => url.pathname.endsWith('/game/') ? respond(game) : respond(results()), '/play', {
    profile: () => joined ? new Promise(() => {}) : respond({
      ...host, avatar_url: null, chip_balance: 2000,
      daily_reward: { amount: 500, available: false, next_claim_at: null },
    }),
    seat: init => {
      if (init?.method !== 'POST') return respond(seatStatus)
      joined = true
      return respond({ ...seatStatus, seat: fundedSeat, chip_balance: 1000, viewer_id: undefined })
    },
  })
  await screen.findByRole('link', { name: '2,000 virtual chips' })
  fireEvent.click(await screen.findByRole('button', { name: 'Join & Play at Blue Hour' }))
  await screen.findByRole('heading', { name: blue.name })
  expect(screen.getByRole('link', { name: '1,000 virtual chips' })).toBeVisible()
  expect(screen.getByText('Wallet · 1,000 chips')).toBeVisible()
})

test.each([
  { chips: 1400, botCount: 3, practice: false, viewerId: host.id },
  { chips: 600, botCount: 0, practice: false, viewerId: undefined },
  { chips: 0, botCount: 3, practice: true, viewerId: undefined },
])('leaving a waiting game with $botCount bots confirms $chips wallet chips', async ({ chips, botCount, practice, viewerId }) => {
  let wallet = 1500
  let left = false
  let finishProfile: ((response: Response) => void) | undefined
  const profile = () => respond({
    id: host.id, username: host.username, avatar_url: null, chip_balance: wallet,
    starting_chips_granted_at: null,
    daily_reward: { amount: 500, available: false, next_claim_at: null }, csrf_token: 'test-csrf',
  })
  const fetch = setup(url => url.pathname.endsWith('/game/')
    ? respond({
      ...game, table: { ...game.table, bot_count: botCount, legacy_practice: practice },
      viewer_seat: { ...game.viewer_seat, stack: practice ? 1400 : chips },
    })
    : respond(results()), '/tables/12/play', {
    profile: () => !left ? profile() : new Promise(resolve => { finishProfile = resolve }),
    seat: init => {
      expect(init?.method).toBe('DELETE')
      left = true
      wallet += chips
      return respond({
        cash_out: { seat_id: fundedSeat.id, chips, is_practice: practice },
        chip_balance: wallet, viewer_id: viewerId,
      })
    },
  })
  await screen.findByRole('link', { name: '1,500 virtual chips' })
  fireEvent.click(await screen.findByRole('button', { name: 'Leave Table' }))
  expect(await screen.findByText(practice
    ? 'Left retired practice table. Legacy practice chips were discarded.'
    : `Cashed out ${chips.toLocaleString('en-US')} chips.`)).toBeVisible()
  expect(screen.getByText(`${practice ? 'Wallet balance' : 'Wallet after cash-out'}: ${wallet.toLocaleString('en-US')} chips.`)).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Play Poker' })).toBeVisible()
  expect(screen.getByRole('link', { name: `${wallet.toLocaleString('en-US')} virtual chips` })).toBeVisible()
  expect(seatPosts(fetch)).toHaveLength(0)
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1)
  await waitFor(() => expect(finishProfile).toBeDefined())
  finishProfile?.(profile())
})

test('Play Poker resumes the current game directly, without a buy-in or lobby lookup', async () => {
  const fetch = setup(url => {
    if (url.pathname.endsWith('/game/')) return respond({ ...game, table: { ...blue, is_public: false } })
    return respond({}, 404)
  }, '/', { currentSeat: () => respond({ table_id: blue.id }) })
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('link', { name: 'Play Poker' }))
  expect(await screen.findByRole('heading', { name: blue.name })).toBeVisible()
  expect(listCalls(fetch)).toHaveLength(0)
  expect(seatPosts(fetch)).toHaveLength(0)
})

test('Play Poker offers selection and creation when there is no current seat', async () => {
  const fetch = setup(undefined, '/')
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('link', { name: 'Play Poker' }))
  expect(await screen.findByRole('button', { name: /Join & Play at Blue Hour/ })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Create Table' })).toHaveAttribute('href', '/tables/create')
  expect(seatPosts(fetch)).toHaveLength(0)
})

test('Join & Play reserves the server buy-in and opens the game with one press', async () => {
  const fetch = setup(url =>
    url.pathname.endsWith('/game/') ? respond(game) : respond(results()), '/play', {
      seat: init => respond(init?.method === 'POST' ? { ...seatStatus, seat: fundedSeat } : seatStatus),
    })
  await clickJoinButton()
  expect(await screen.findByRole('heading', { name: blue.name })).toBeVisible()
  expect(seatPosts(fetch).map(([, init]) => init)).toEqual([
    expect.objectContaining({ body: '{}', headers: expect.objectContaining({ 'X-CSRFToken': 'test-csrf' }) }),
  ])
  expect(fetch.mock.calls.some(([path]) => path === '/api/tables/12/')).toBe(false)
})

test('Join & Play opens an existing seat even when the table is full', async () => {
  const full = { ...blue, player_count: blue.max_players }
  const fetch = setup(url =>
    url.pathname.endsWith('/game/') ? respond({ ...game, table: full }) : respond(results([full])),
  '/play?available_seats=false', {
    seat: () => respond({ ...seatStatus, seat: fundedSeat, player_count: blue.max_players }),
  })
  await clickJoinButton()
  expect(await screen.findByRole('heading', { name: blue.name })).toBeVisible()
  expect(seatPosts(fetch)).toHaveLength(0)
})

test.each(['This table is full.', 'You need at least 1,000 chips to join this table.'])(
  'a rejected buy-in stays in the lobby and shows the server error %s',
  async detail => {
    const fetch = setup(undefined, '/play', {
      seat: init => init?.method === 'POST' ? respond({ detail }, 409) : respond(seatStatus),
    })
    await clickJoinButton()
    expect(await screen.findByRole('alert')).toHaveTextContent(detail)
    expect(screen.getByRole('heading', { name: 'Play Poker' })).toBeVisible()
    expect(seatPosts(fetch)).toHaveLength(1)
    expect(fetch.mock.calls.some(([path]) => path === '/api/tables/12/game/')).toBe(false)
  },
)

test('Join & Play waits for disclaimer acceptance and cancellation leaves the wallet alone', async () => {
  let accepted = false
  const fetch = setup((url, init) => {
    if (url.pathname === '/api/auth/disclaimer/' && init?.method === 'POST') {
      accepted = true
      return respond({ ...context, state: 'registered', user: host, guest: null, disclaimer_accepted: true })
    }
    if (url.pathname.endsWith('/game/')) return respond(game)
    return respond(results())
  }, '/play', {
    seat: init => respond({ ...seatStatus, disclaimer_accepted: accepted, seat: init?.method === 'POST' ? fundedSeat : null }),
  })
  await clickJoinButton()
  const dialog = await screen.findByRole('dialog', { name: 'Before you take a seat' })
  expect(within(dialog).getByRole('button', { name: 'I accept' })).toBeDisabled()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Not now' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(seatPosts(fetch)).toHaveLength(0)
  expect(accepted).toBe(false)

  await clickJoinButton()
  fireEvent.click(await screen.findByRole('checkbox'))
  fireEvent.click(screen.getByRole('button', { name: 'I accept' }))
  expect(await screen.findByRole('heading', { name: blue.name })).toBeVisible()
  expect(fetch.mock.calls.findIndex(([path]) => path === '/api/auth/disclaimer/'))
    .toBeLessThan(fetch.mock.calls.findIndex(([path, init]) => path === '/api/tables/12/seat/' && init?.method === 'POST'))
  expect(seatPosts(fetch)).toHaveLength(1)
})

test('anonymous players browse tables and are directed to sign in instead of writing seats', async () => {
  const fetch = setup(undefined, '/', { anonymous: true })
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('link', { name: 'Play Poker' }))
  expect(await screen.findByRole('link', { name: 'Join & Play at Blue Hour (sign in required)' })).toHaveAttribute('href', '/login')
  expect(fetch.mock.calls.some(([path]) => path.endsWith('/current-seat/') || path.endsWith('/seat/'))).toBe(false)
})

test('a disclaimer denial on the seat POST reopens the required confirmation', async () => {
  const fetch = setup(undefined, '/play', {
    seat: init => init?.method === 'POST'
      ? respond({ code: 'disclaimer_required' }, 403)
      : respond(seatStatus),
  })
  await clickJoinButton()
  expect(await screen.findByRole('dialog', { name: 'Before you take a seat' })).toBeVisible()
  expect(seatPosts(fetch)).toHaveLength(1)
  expect(fetch.mock.calls.some(([path]) => path === '/api/tables/12/game/')).toBe(false)
})

test('bot tables are labeled and the working lobby filter adds its query', async () => {
  const botTable = { ...blue, bot_count: 2, bot_difficulty: 'hard' as const }
  const fetch = setup(url =>
    respond(results(url.searchParams.get('bot_tables') === 'true' ? [botTable] : [blue])),
  )
  await screen.findByRole('link', { name: 'Blue Hour' })
  fireEvent.click(screen.getByRole('button', { name: 'Bot tables' }))
  expect(await screen.findByText('2 bots · hard')).toBeVisible()
  expect(screen.queryByText('Practice chips')).not.toBeInTheDocument()
  await waitFor(() => {
    const request = listCalls(fetch).at(-1)?.[0]
    expect(new URL(request!, 'http://local').searchParams.get('bot_tables')).toBe('true')
  })
})

test('creation appears in lobby through the new success link', /* Verify creation appears in lobby through the new success link. */ async () => {
  let saved = false
  setup(/* Handle the setup callback using the current operation's state. */ (url, init) => {
    if (init?.method === 'POST') {
      saved = true
      return respond(blue, 201)
    }
    if (url.pathname === '/api/tables/')
      return respond(results(saved ? [blue] : []))
    return respond(blue)
  }, '/tables/create', {
    seat: init => init?.method === 'POST'
      ? respond({ detail: 'You need at least 1,000 chips to join this table.' }, 409)
      : respond(seatStatus),
  })
  await waitFor(/* Wait for the expected asynchronous UI or request state. */ () =>
    expect(
      screen.getByRole('button', { name: 'Create & Play' }),
    ).toBeEnabled(),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Create & Play' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('You need at least 1,000 chips')
  fireEvent.click(screen.getByRole('link', { name: 'Back to Play Poker' }))
  expect(await screen.findByRole('link', { name: 'Blue Hour' })).toBeVisible()
})

/** Range filters survive in the request URL alongside existing lobby filters. */
test('minimum buy-in is sent to the server and reset with other filters', async () => {
  const fetch = setup()
  await screen.findByRole('searchbox')
  openFilters()
  fireEvent.change(screen.getByLabelText('Minimum buy-in'), { target: { value: '100' } })
  await waitFor(() => expect(fetch.mock.calls.some(([path]) => String(path).includes('min_buy_in=100'))).toBe(true))
  fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }))
  await waitFor(() => expect(screen.getByLabelText('Minimum buy-in')).toHaveValue(null))
})

test('My Tables shows private invitations and keeps the public filters when switching', async () => {
  const invited = { ...blue, name: 'Crew Table', is_public: false }
  const fetch = setup(url => {
    if (url.pathname === '/api/tables/private/') return respond({ results: [invited] })
    if (url.pathname === '/api/tables/12/game/') return respond({ ...game, table: invited })
    return respond(results())
  }, '/play?search=Mira', {
    seat: init => respond(init?.method === 'POST' ? { ...seatStatus, seat: fundedSeat } : seatStatus),
  })

  await screen.findByRole('link', { name: blue.name })
  expect(fetch.mock.calls.some(([path]) => path === '/api/tables/private/')).toBe(false)
  fireEvent.click(screen.getByRole('link', { name: 'My Tables' }))
  expect(await screen.findByRole('link', { name: invited.name })).toBeVisible()
  expect(screen.getByRole('link', { name: 'My Tables' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('link', { name: 'Details for Crew Table' })).toHaveAttribute('href', '/tables/12')
  expect(screen.queryByRole('link', { name: blue.name })).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('link', { name: 'Public Games' }))
  await screen.findByRole('link', { name: blue.name })
  expect(screen.getByRole('searchbox')).toHaveValue('Mira')
  fireEvent.click(screen.getByRole('link', { name: 'My Tables' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Join & Play at Crew Table' }))
  expect(await screen.findByRole('heading', { name: invited.name })).toBeVisible()
  expect(seatPosts(fetch)).toHaveLength(1)
})

test('guests can open My Tables without fetching the private directory', async () => {
  const fetch = setup(undefined, '/tables/private', { anonymous: true })
  expect(await screen.findByText('to see your private tables and invitations.')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Public Games' })).toHaveAttribute('href', '/play')
  expect(fetch.mock.calls.some(([path]) => path === '/api/tables/private/')).toBe(false)
})


test('old lobby bookmarks redirect to Play Poker and keep the filters', async () => {
  setup(undefined, '/lobby?search=Mira&bot_tables=true')
  expect(await screen.findByRole('heading', { name: 'Play Poker' })).toBeVisible()
  expect(screen.getByTestId('route')).toHaveTextContent('/play?search=Mira&bot_tables=true')
  expect(screen.getByRole('searchbox')).toHaveValue('Mira')
  expect(screen.getByRole('button', { name: 'Bot tables' })).toHaveAttribute('aria-pressed', 'true')
  const navigation = within(screen.getByRole('navigation', { name: 'Main navigation' }))
  expect(navigation.getByRole('link', { name: 'Play Poker' })).toHaveAttribute('aria-current', 'page')
  expect(screen.queryByRole('link', { name: 'Lobby' })).not.toBeInTheDocument()
})

test('table browsing stays available when the current seat lookup fails', async () => {
  let unavailable = true
  setup(undefined, '/play', {
    currentSeat: () => unavailable ? respond({}, 503) : respond({ table_id: null }),
  })
  expect(await screen.findByRole('alert')).toHaveTextContent('We could not check your current seat.')
  expect(await screen.findByRole('link', { name: 'Blue Hour' })).toBeVisible()
  unavailable = false
  fireEvent.click(screen.getByRole('button', { name: 'Retry seat check' }))
  expect(await screen.findByRole('link', { name: 'Blue Hour' })).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
