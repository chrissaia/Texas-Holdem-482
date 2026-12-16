import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { ProfileContext } from '../profile/context'
import type { ProfileState } from '../profile/context'
import { GamePage } from './GamePage'
import { HINTS_STORAGE_KEY } from './hintsPreference'
import type { GameActionEvent } from './types'

const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status })

const sockets: MockWebSocket[] = []

class MockWebSocket {
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  readonly url: string

  constructor(url: string) {
    this.url = url
    sockets.push(this)
    queueMicrotask(() => this.onopen?.(new Event('open')))
  }

  close() {
    this.onclose?.(new CloseEvent('close'))
  }

  send() {}

  notify() {
    this.onmessage?.(new MessageEvent('message', { data: '{"type":"game.updated"}' }))
  }
}

const state = {
  viewer_id: 10,
  viewer_seat: { id: 31, stack: 95, can_leave: false, leave_after_hand: false },
  table: {
    id: 1,
    name: 'Riverside table',
    is_public: true,
    status: 'playing',
    bot_count: 1,
    bot_difficulty: 'medium',
    max_players: 6,
    player_count: 2,
    small_blind: 5,
    big_blind: 10,
  },
  game: {
    id: 4,
    number: 4,
    street: 'preflop',
    board: [],
    pot: 15,
    current_bet: 10,
    min_raise: 10,
    dealer_user_id: 10,
    turn_user_id: 10,
    turn_started_at: null,
    turn_deadline: null,
    players: [
      {
        user_id: 10,
        username: 'Player One',
        is_bot: false,
        stack: 95,
        round_bet: 5,
        folded: false,
        all_in: false,
        is_dealer: true,
        is_turn: true,
        hole_cards: ['As', 'Kh'],
        hand: null,
        waiting: false,
      },
      {
        user_id: 20,
        username: 'Bot Charlie',
        is_bot: true,
        stack: 90,
        round_bet: 10,
        folded: false,
        all_in: false,
        is_dealer: false,
        is_turn: false,
        hole_cards: null,
        hand: null,
        waiting: false,
      },
    ],
    waiting_players: [],
    viewer: {
      user_id: 10,
      hole_cards: ['As', 'Kh'],
      hand: null,
      legal_actions: {
        fold: true,
        check: false,
        call: true,
        raise: true,
        all_in: true,
        amount_to_call: 5,
        min_raise_to: 20,
        max_raise_to: 100,
      },
    },
    actions: [],
  },
  last_hand: null,
  seated_players: [
    { user_id: 10, username: 'Player One', is_bot: false, stack: 95, is_sitting_out: false },
    { user_id: 20, username: 'Bot Charlie', is_bot: true, stack: 90, is_sitting_out: false },
  ],
  csrf_token: 'game-csrf-token',
}

afterEach(() => {
  vi.useRealTimers()
  localStorage.removeItem(HINTS_STORAGE_KEY)
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  sockets.length = 0
})

function renderGame(profile: Partial<ProfileState> = {}) {
  return render(
    <ProfileContext.Provider value={{
      registered: true, profile: null, loading: false, token: '', error: '',
      refresh: vi.fn(), update: vi.fn(), ...profile,
    }}>
      <MemoryRouter initialEntries={['/tables/1/play']}>
        <Routes>
          <Route path="/tables/:id/play" element={<GamePage />} />
          <Route path="/tables/:id" element={<h1>Details</h1>} />
          <Route path="/play" element={<h1>Play Poker</h1>} />
        </Routes>
      </MemoryRouter>
    </ProfileContext.Provider>,
  )
}

test('Buy Back In uses the offered buy-in and immediately updates the wallet and stack', async () => {
  const offer = { buy_in: 100, last_hand_number: 4 }
  const busted = {
    ...state, game: null, table: { ...state.table, bot_count: 0 },
    viewer_seat: { ...state.viewer_seat, stack: 0, rebuy: offer },
    last_hand: { number: 4, pot: 200, board: [], winners: [] },
  }
  const updated = { ...busted, viewer_seat: { ...busted.viewer_seat, stack: 100, rebuy: null } }
  const fetch = vi.fn()
    .mockResolvedValueOnce(response(busted))
    .mockResolvedValueOnce(response({ seat: { id: 31, buy_in: 100, stack: 100 }, viewer_id: 10, chip_balance: 500 }))
    .mockResolvedValueOnce(response(updated))
  const syncWallet = vi.fn()
  vi.stubGlobal('fetch', fetch)
  renderGame({ syncWallet, walletBalance: 600 })

  const controls = within(await screen.findByRole('region', { name: 'Betting controls' }))
  expect(controls.getByText('Buy-in · 100 chips from your wallet')).toBeVisible()
  fireEvent.click(controls.getByRole('button', { name: 'Buy Back In' }))

  expect(await screen.findByText('Table stack · 100 chips')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Buy Back In' })).not.toBeInTheDocument()
  expect(syncWallet).toHaveBeenCalledWith(10, 500)
  expect(fetch.mock.calls[1]).toEqual(['/api/tables/1/seat/rebuy/', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ seat_id: 31, last_hand_number: 4 }),
    headers: expect.objectContaining({ 'X-CSRFToken': 'game-csrf-token' }),
  })])
})

test('Buy Back In displays a buy-in rejection under the betting controls', async () => {
  const busted = {
    ...state, game: null, table: { ...state.table, bot_count: 0 },
    viewer_seat: {
      ...state.viewer_seat, stack: 0,
      rebuy: { buy_in: 100, last_hand_number: null },
    },
  }
  vi.stubGlobal('fetch', vi.fn((path: string) => Promise.resolve(path.endsWith('/seat/rebuy/')
    ? response({ detail: 'You need at least 200 chips to join this table.' }, 409)
    : response(busted))))
  renderGame()
  fireEvent.click(await screen.findByRole('button', { name: 'Buy Back In' }))
  const controls = within(screen.getByRole('region', { name: 'Betting controls' }))
  expect(await controls.findByRole('alert')).toHaveTextContent('You need at least 200 chips')
  expect(screen.getByText('Table stack · 0 chips')).toBeVisible()
})

test('settled hands update the stack and refresh the wallet once despite repeated or stale snapshots', async () => {
  const settled = {
    ...state, game: null,
    viewer_seat: { ...state.viewer_seat, stack: 230 },
    last_hand: { number: 4, pot: 150, board: [], winners: [] },
  }
  const fetch = vi.fn()
    .mockResolvedValueOnce(response(state))
    .mockResolvedValueOnce(response(settled))
    .mockResolvedValueOnce(response(settled))
    .mockResolvedValueOnce(response(state))
  const refresh = vi.fn()
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('WebSocket', MockWebSocket)
  renderGame({ refresh })
  await screen.findByText('Live updates on')

  await act(async () => sockets[0].notify())
  expect(await screen.findByText('Table stack · 230 chips')).toBeVisible()
  await act(async () => sockets[0].notify())
  await act(async () => sockets[0].notify())
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(screen.getByText('Table stack · 230 chips')).toBeVisible()
  expect(refresh).toHaveBeenCalledTimes(1)
})

test('Leave After Hand queues a request and lets the player finish their turn', async () => {
  vi.stubGlobal('WebSocket', MockWebSocket)
  let queued = false
  const fetch = vi.fn((_path: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      queued = true
      return Promise.resolve(response({ leave_after_hand: true, cash_out: null, chip_balance: 900 }))
    }
    if (init?.method === 'POST') {
      return Promise.resolve(response({
        cash_out: { seat_id: 31, chips: 95, is_practice: false }, chip_balance: 995, viewer_id: 10,
        last_hand: {
          number: 4, pot: 120,
          winners: [{ user_id: 20, username: 'Bot Charlie', amount: 120, hand: null }],
          board: ['2s', '3h', '4d', '7c', '8h'],
        },
      }))
    }
    return Promise.resolve(response({
      ...state, viewer_seat: { ...state.viewer_seat, leave_after_hand: queued },
    }))
  })
  vi.stubGlobal('fetch', fetch)
  renderGame()
  await screen.findByText('Live updates on')
  const leaveButton = await screen.findByRole('button', { name: 'Leave After Hand' })
  vi.useFakeTimers()

  await act(async () => {
    fireEvent.click(leaveButton)
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(screen.getByText(/Play your hand as usual/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Leaving After Hand' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Call 5' })).toBeEnabled()
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toEqual([
    ['/api/tables/1/seat/', expect.objectContaining({
      method: 'DELETE', body: JSON.stringify({ seat_id: 31, after_hand: true }),
      headers: expect.objectContaining({ 'X-CSRFToken': 'game-csrf-token' }),
    })],
  ])

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Fold' }))
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(screen.getByRole('region', { name: 'Hand #4 result' })).toHaveTextContent('Bot Charlie won 120 chips')
  expect(screen.queryByRole('heading', { name: 'Play Poker' })).not.toBeInTheDocument()
  await act(async () => { await vi.advanceTimersByTimeAsync(2800) })
  expect(screen.getByRole('heading', { name: 'Play Poker' })).toBeVisible()
})

test('reloading the game can recover a completed cash-out without writing again', async () => {
  const fetch = vi.fn().mockResolvedValue(response({
    cash_out: { seat_id: 31, chips: 1400, is_practice: false }, chip_balance: 2900, viewer_id: 10,
  }))
  vi.stubGlobal('fetch', fetch)
  renderGame()
  expect(await screen.findByRole('heading', { name: 'Play Poker' })).toBeVisible()
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/tables/1/game/', { credentials: 'same-origin' })
})

test('closing or navigating away from the game does not request a cash-out', async () => {
  const fetch = vi.fn().mockResolvedValue(response(state))
  vi.stubGlobal('fetch', fetch)
  renderGame()
  const details = await screen.findByRole('link', { name: /Back to table details/ })
  fireEvent(window, new Event('beforeunload'))
  fireEvent.click(details)
  expect(await screen.findByRole('heading', { name: 'Details' })).toBeVisible()
  expect(fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false)
})

test('shows the active game, identifies the viewer, and hides opponent cards', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(state)))
  renderGame()

  expect(await screen.findByRole('heading', { name: 'Riverside table' })).toBeVisible()
  expect(screen.getByText('Player One (You)')).toBeVisible()
  expect(screen.getByText('Bot Charlie')).toBeVisible()
  expect(within(screen.getByRole('article', { name: 'Bot Charlie' })).getByText('Bot')).toBeVisible()
  expect(screen.getByText('YOUR TURN')).toBeVisible()
  expect(screen.getByRole('img', { name: 'Dealer' })).toBeVisible()
  expect(screen.getByRole('group', { name: 'Current pot 15 chips' })).toBeVisible()
  expect(screen.getAllByLabelText('Hidden card').length).toBeGreaterThan(0)
  expect(screen.getByRole('region', { name: 'Your poker hand' })).toHaveTextContent('Not ranked yet')
  expect(screen.getByLabelText('Your private cards')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Call 5' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'All-in' })).toBeEnabled()
  const station = screen.getByRole('region', { name: 'Your poker hand' }).closest('.player-station')
  expect(station).toContainElement(screen.getByRole('region', { name: 'Betting controls' }))
})

test('only the viewer gets YOUR TURN and opponents are identified by name', async () => {
  const players = [
    { ...state.game.players[0], is_turn: false, folded: true },
    { ...state.game.players[1], username: 'Riley', is_bot: false, is_turn: true },
    { ...state.game.players[1], user_id: 30, username: 'Allie', all_in: true },
  ]
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
    ...state, game: { ...state.game, players, turn_user_id: 20 },
  })))
  renderGame()

  expect(await screen.findByText('Riley to act')).toBeVisible()
  expect(screen.queryByText('YOUR TURN')).not.toBeInTheDocument()
  expect(screen.getByRole('article', { name: 'Riley' })).toHaveClass('active-turn')
  expect(within(screen.getByRole('article', { name: 'Player One (You)' })).getByText('Folded')).toBeVisible()
  expect(within(screen.getByRole('article', { name: 'Allie' })).getByText('All-in')).toBeVisible()
})

test('catches up every recorded action across a redeal and holds each seat label for two seconds', async () => {
  const baseAction: GameActionEvent = {
    id: 101, hand_number: 4, user_id: 10, username: 'Player One', is_bot: false,
    kind: 'raise', amount: 100, street: 'preflop', bet_to: 150,
  }
  const call: GameActionEvent = {
    ...baseAction, id: 102, user_id: 20, username: 'Bot Charlie', is_bot: true,
    kind: 'call', amount: 50, bet_to: null,
  }
  const fold: GameActionEvent = { ...baseAction, id: 103, kind: 'fold', amount: 0, bet_to: null, street: 'flop' }
  const nextHand = {
    ...state,
    game: { ...state.game, number: 5 },
    last_hand: {
      number: 4, pot: 200,
      winners: [{ user_id: 20, username: 'Bot Charlie', amount: 200, hand: null }],
      board: [],
    },
  }
  let finishPage!: (response: Response) => void
  const fetch = vi.fn()
    .mockResolvedValueOnce(response({ ...state, action_feed: { events: [], cursor: 100, has_more: false } }))
    .mockImplementationOnce(() => new Promise(resolve => { finishPage = resolve }))
    .mockResolvedValueOnce(response({ ...nextHand, action_feed: { events: [fold], cursor: 103, has_more: false } }))
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('WebSocket', MockWebSocket)
  renderGame()
  await screen.findByText('Live updates on')
  vi.useFakeTimers()

  await act(async () => { sockets[0].notify() })
  await act(async () => { sockets[0].notify() })
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([
    '/api/tables/1/game/', '/api/tables/1/game/?after_action_id=100',
  ])
  await act(async () => {
    finishPage(response({ ...nextHand, action_feed: { events: [baseAction, call], cursor: 102, has_more: true } }))
  })
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([
    '/api/tables/1/game/', '/api/tables/1/game/?after_action_id=100', '/api/tables/1/game/?after_action_id=102',
  ])
  const player = within(screen.getByRole('article', { name: 'Player One (You)' }))
  const bot = within(screen.getByRole('article', { name: 'Bot Charlie' }))
  expect(player.getByText('Raise to 150')).toBeVisible()
  expect(player.queryByText('Raise to 100')).not.toBeInTheDocument()
  expect(bot.getByText('Call 50')).toBeVisible()
  expect(screen.getByRole('region', { name: 'Hand #4 result' })).toHaveTextContent('Bot Charlie won 200 chips')
  const list = within(screen.getByRole('region', { name: 'Actions for hand 4' }))
  expect(list.getAllByRole('listitem').map(item => item.lastElementChild?.textContent)).toEqual([
    'Raise to 150', 'Call 50', 'Fold',
  ])

  await act(async () => { await vi.advanceTimersByTimeAsync(1999) })
  expect(player.getByText('Raise to 150')).toBeVisible()
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(player.getByText('Fold')).toBeVisible()
  expect(bot.queryByText('Call 50')).not.toBeInTheDocument()
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(player.queryByText('Fold')).not.toBeInTheDocument()
  expect(list.getByText('Fold')).toBeVisible()
})

test('keeps the raise presets and offers only legal current-bet multiples', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(state)))
  const first = renderGame()
  const sizing = within(await screen.findByRole('group', { name: 'Raise sizing shortcuts' }))
  for (const name of [/^Min/, /^Half Pot/, /^Pot/, /^Max/]) {
    expect(sizing.getByRole('button', { name })).toBeEnabled()
  }
  fireEvent.click(screen.getByRole('button', { name: '3 times the current bet, 30 chips' }))
  expect(screen.getByRole('button', { name: 'Raise to 30' })).toBeEnabled()
  first.unmount()

  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
    ...state,
    game: { ...state.game, viewer: { ...state.game.viewer, legal_actions: {
      ...state.game.viewer.legal_actions, max_raise_to: 25,
    } } },
  })))
  renderGame()
  expect(await screen.findByRole('button', { name: '2 times the current bet, 20 chips' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: /3 times the current bet/ })).not.toBeInTheDocument()
})

test('shows the server-evaluated best hand after the flop', async () => {
  const flopState = {
    ...state,
    game: {
      ...state.game,
      street: 'flop',
      board: ['2d', '3c', '4h'],
      viewer: { ...state.game.viewer, hand: 'One Pair - Aces' },
    },
  }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(flopState)))
  renderGame()

  expect(await screen.findByText('One Pair - Aces')).toBeVisible()
  expect(screen.getByText('This may improve as more community cards are dealt.')).toBeVisible()
})

test('explains that a player who joins mid-hand receives cards next hand', async () => {
  const waitingState = {
    ...state,
    game: {
      ...state.game,
      players: state.game.players.filter(player => player.user_id !== state.viewer_id),
      waiting_players: [{ user_id: state.viewer_id, username: 'Player One', stack: 95, waiting: true as const }],
      viewer: { ...state.game.viewer, hole_cards: null, hand: null },
    },
  }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(waitingState)))
  renderGame()

  expect(await screen.findByText(/You joined during this hand/)).toBeVisible()
})

test('sends an action with its server turn and private CSRF token', async () => {
  const turn = '2026-11-22T12:00:00.123456Z'
  const fetch = vi.fn()
    .mockResolvedValueOnce(response({ ...state, game: { ...state.game, turn_started_at: turn } }))
    .mockResolvedValueOnce(response({ ...state, game: { ...state.game, turn_user_id: 20 } }))
  vi.stubGlobal('fetch', fetch)
  renderGame()

  fireEvent.click(await screen.findByRole('button', { name: 'Call 5' }))

  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  expect(fetch.mock.calls[1][0]).toBe('/api/tables/1/game/action/')
  expect(fetch.mock.calls[1][1]).toMatchObject({
    method: 'POST',
    headers: { 'X-CSRFToken': 'game-csrf-token' },
    body: JSON.stringify({ action: 'call', hand_id: 4, turn_started_at: turn }),
  })
})

test('refreshes the private game state when another player changes the game', async () => {
  const updatedState = {
    ...state,
    game: { ...state.game, pot: 25, turn_user_id: 20 },
  }
  const fetch = vi.fn()
    .mockResolvedValueOnce(response(state))
    .mockResolvedValueOnce(response(updatedState))
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('WebSocket', MockWebSocket)
  renderGame()

  expect(await screen.findByText('Live updates on')).toBeVisible()
  expect(sockets[0].url).toBe('ws://localhost:3000/ws/tables/1/game/')
  sockets[0].notify()

  expect(await screen.findByText('25')).toBeVisible()
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('failed table access explains that sign-in and a seat are required', async () => {
  vi.stubGlobal('WebSocket', MockWebSocket)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ detail: 'Sign in with an active registered account to play.' }, 403)))
  renderGame()

  expect(await screen.findByRole('heading', { name: 'Table unavailable' })).toBeVisible()
  expect(screen.getByText(/Return to table details and select Join & Play/)).toBeVisible()
  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login')
  expect(screen.getByRole('link', { name: 'Table details' })).toHaveAttribute('href', '/tables/1')
  expect(sockets).toHaveLength(0)
})

test('losing the seat in another tab clears the private game after the socket closes', async () => {
  vi.stubGlobal('WebSocket', MockWebSocket)
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(response(state))
    .mockResolvedValueOnce(response({ detail: 'Join this table before opening the game.' }, 403)))
  renderGame()

  await screen.findByText('Live updates on')
  sockets[0].onclose?.(new CloseEvent('close', { code: 4403 }))
  expect(await screen.findByRole('heading', { name: 'Table unavailable' })).toBeVisible()
  expect(screen.queryByLabelText('Your private cards')).not.toBeInTheDocument()
})

test('hints can be turned off without disabling moves and the choice survives a reload', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response(state)))
  const first = renderGame()
  const toggle = await screen.findByRole('button', { name: 'Hints', pressed: true })
  expect(screen.getByRole('region', { name: 'Action hints' })).toHaveTextContent('Match the bet by adding 5 chips.')
  fireEvent.click(toggle)
  expect(screen.queryByRole('region', { name: 'Action hints' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Call 5' })).toBeEnabled()
  first.unmount()
  renderGame()
  fireEvent.click(await screen.findByRole('button', { name: 'Hints', pressed: false }))
  expect(screen.getByRole('region', { name: 'Action hints' })).toBeVisible()
})

test('live state replaces old hints and hides them when the other player acts', async () => {
  const changed = {
    ...state,
    game: {
      ...state.game,
      viewer: { ...state.game.viewer, legal_actions: {
        ...state.game.viewer.legal_actions,
        check: true, call: false, raise: false, all_in: false, amount_to_call: 0,
      } },
    },
  }
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(response(state))
    .mockResolvedValueOnce(response(changed))
    .mockResolvedValueOnce(response({ ...changed, game: { ...changed.game, turn_user_id: 20 } })))
  vi.stubGlobal('WebSocket', MockWebSocket)
  renderGame()
  expect(await screen.findByText('Live updates on')).toBeVisible()
  expect(screen.getByRole('region', { name: 'Action hints' })).toHaveTextContent('adding 5 chips')
  sockets[0].notify()
  expect(await screen.findByText('Stay in the hand without adding chips.')).toBeVisible()
  expect(screen.getByRole('region', { name: 'Action hints' })).not.toHaveTextContent('Raise.')
  expect(screen.getByRole('region', { name: 'Action hints' })).not.toHaveTextContent('Call.')
  sockets[0].notify()
  await screen.findByRole('heading', { name: 'Waiting for your turn' })
  expect(screen.queryByRole('region', { name: 'Action hints' })).not.toBeInTheDocument()
})

test('a short-stacked call hint explains the actual amount at stake', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response({
    ...state,
    game: { ...state.game, players: [{ ...state.game.players[0], stack: 3 }, state.game.players[1]] },
  })))
  renderGame()
  expect(await screen.findByRole('region', { name: 'Action hints' })).toHaveTextContent('Put in your remaining 3 chips to call all-in.')
})

test('the toggle remains usable when browser storage is blocked', async () => {
  const storage = {
    getItem: () => { throw new Error('Storage blocked') },
    setItem: () => { throw new Error('Storage blocked') },
    removeItem: () => {},
  }
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('fetch', vi.fn(async () => response(state)))
  renderGame()
  fireEvent.click(await screen.findByRole('button', { name: 'Hints', pressed: true }))
  expect(screen.getByRole('button', { name: 'Hints', pressed: false })).toBeVisible()
  expect(screen.queryByRole('region', { name: 'Action hints' })).not.toBeInTheDocument()
})

test('a single legal raise size is explained as one total', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response({
    ...state,
    game: {
      ...state.game,
      viewer: { ...state.game.viewer, legal_actions: {
        ...state.game.viewer.legal_actions, min_raise_to: 20, max_raise_to: 20,
      } },
    },
  })))
  renderGame()
  expect(await screen.findByRole('region', { name: 'Action hints' }))
    .toHaveTextContent('Raise your total bet this round to 20 chips.')
})

test('shows a sitting-out player and resumes only the viewer via CSRF-protected action', async () => {
  const waiting = {
    ...state, game: null,
    seated_players: [
      { ...state.seated_players[0], is_sitting_out: true },
      { ...state.seated_players[1], is_sitting_out: false },
    ],
  }
  const fetch = vi.fn().mockResolvedValueOnce(response(waiting)).mockResolvedValueOnce(response(state))
  vi.stubGlobal('fetch', fetch)
  renderGame()
  expect(await screen.findByRole('region', { name: 'Your seat status' })).toHaveTextContent('Your chips are still at this table')
  expect(screen.getByText('Sitting out: Player One')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Resume play' }))
  expect(await screen.findByRole('button', { name: 'Call 5' })).toBeEnabled()
  expect(screen.queryByRole('region', { name: 'Your seat status' })).not.toBeInTheDocument()
  expect(fetch.mock.calls[1]).toEqual(['/api/tables/1/game/resume/', expect.objectContaining({
    method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', 'X-CSRFToken': 'game-csrf-token' },
  })])
})

test('opponent sit-out appears through live updates without exposing their resume control', async () => {
  const waiting = {
    ...state, game: null,
    seated_players: [
      { ...state.seated_players[0], is_sitting_out: false },
      { ...state.seated_players[1], is_sitting_out: true },
    ],
  }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(state)).mockResolvedValueOnce(response(waiting)))
  vi.stubGlobal('WebSocket', MockWebSocket)
  renderGame()
  await screen.findByText('Live updates on')
  sockets[0].notify()
  expect(await screen.findByText('Sitting out: Bot Charlie')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Resume play' })).not.toBeInTheDocument()
})

test('an expired client countdown only refreshes state while the server owns the timeout', async () => {
  const expired = {
    ...state,
    game: { ...state.game, turn_deadline: new Date(Date.now() - 1000).toISOString() },
  }
  const updated = { ...state, game: null }
  const fetch = vi.fn().mockResolvedValueOnce(response(expired)).mockResolvedValueOnce(response(updated))
  vi.stubGlobal('fetch', fetch)
  renderGame()
  await screen.findByText('Turn expired; checking or folding automatically.')
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2), { timeout: 3000 })
  expect(fetch.mock.calls.every(([path, options]) => path === '/api/tables/1/game/' && !options?.method)).toBe(true)
})

test.each([
  { finish: 'showdown', showdown: true, riverDealt: true },
  { finish: 'river fold', showdown: false, riverDealt: true },
  { finish: 'early fold', showdown: false, riverDealt: false },
])('shows only revealed cards and any river after a $finish', async ({ showdown, riverDealt }) => {
  const updated = {
    ...state,
    game: { ...state.game, number: 5, board: [] },
    last_hand: {
      number: 4, pot: 120, board: riverDealt ? ['2s', '3h', '4d', '5h', '8c'] : [],
      winners: [{ user_id: 20, username: 'Bot Charlie', amount: 120, hand: showdown ? 'A pair' : null }],
      showdown: showdown ? [{ user_id: 20, username: 'Bot Charlie', hole_cards: ['Qs', 'Qh'] }] : [],
    },
  }
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(response(state))
    .mockResolvedValueOnce(response(updated)))
  vi.stubGlobal('WebSocket', MockWebSocket)
  renderGame()
  await screen.findByText('Live updates on')
  sockets[0].notify()

  const table = within(screen.getByRole('region', { name: 'Poker table' }))
  const result = within(await table.findByRole('status', { name: 'Hand 4 result on the table' }))
  expect(result.getByText('120 chips')).toBeVisible()
  expect(result.getByText('Bot Charlie', { selector: '.last-winners strong' })).toBeVisible()
  if (showdown) {
    const reveal = result.getByRole('group', { name: "Bot Charlie's showdown cards" })
    expect(within(reveal).getByLabelText('Q of hearts')).toBeVisible()
  } else {
    expect(result.queryByRole('group', { name: /showdown cards/ })).not.toBeInTheDocument()
  }
  if (riverDealt) {
    expect(within(result.getByRole('group', { name: 'River card' })).getByLabelText('8 of clubs')).toBeVisible()
  } else {
    expect(result.queryByRole('group', { name: 'River card' })).not.toBeInTheDocument()
  }
})

test('keeps each revealed winner and the river in the previous result without replaying it', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
    ...state,
    last_hand: {
      number: 3, pot: 120, board: ['Ah', 'Ad', 'Ks', 'Kc', 'Qc'],
      winners: [
        { user_id: 10, username: 'Player One', amount: 60, hand: 'Two Pair' },
        { user_id: 20, username: 'Bot Charlie', amount: 60, hand: 'Two Pair' },
      ],
      showdown: [
        { user_id: 10, username: 'Player One', hole_cards: ['2d', '3d'] },
        { user_id: 20, username: 'Bot Charlie', hole_cards: ['4s', '5s'] },
        { user_id: 30, username: 'Player Three', hole_cards: ['6d', '7d'] },
      ],
    },
  })))
  renderGame()
  const result = within(await screen.findByRole('region', { name: 'Hand #3 result' }))
  expect(within(result.getByRole('group', { name: 'Your showdown cards' })).getByLabelText('2 of diamonds')).toBeVisible()
  expect(within(result.getByRole('group', { name: "Bot Charlie's showdown cards" })).getByLabelText('4 of spades')).toBeVisible()
  expect(result.queryByRole('group', { name: "Player Three's showdown cards" })).not.toBeInTheDocument()
  const board = within(result.getByRole('group', { name: 'Completed hand board' }))
  expect(within(board.getByRole('group', { name: 'River card' })).getByLabelText('Q of clubs')).toBeVisible()
  expect(screen.queryByRole('status', { name: 'Hand 3 result on the table' })).not.toBeInTheDocument()
})
