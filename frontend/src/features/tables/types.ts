/**
 * Module: tables/types.ts.
 * Shared request and response contracts for tables; no runtime behavior.
 */
export type Host = { id: number; username: string }
export type CreationContext = {
  can_manage_ads?: boolean
  is_admin?: boolean
  host: Host | null
  csrf_token: string
  profile_summary?: { avatar_url: string | null; chip_balance: number } | null
}
export type TableInput = {
  name: string
  max_players: number
  buy_in: number
  minimum_balance: number
  small_blind: number
  big_blind: number
  bot_count: number
  bot_difficulty: 'easy' | 'medium' | 'hard'
}
export type PokerTable = TableInput & {
  id: number
  host: Host
  is_public: boolean
  player_count: number
  legacy_practice?: boolean
  status: 'waiting' | 'playing' | 'closed'
  created_at: string
  last_activity_at: string
}
export type FieldErrors = Partial<Record<keyof TableInput, string[]>>

export type TableList = {
  count: number
  next: string | null
  previous: string | null
  page: number
  page_size: number
  total_pages: number
  total_tables: number
  total_players: number
  results: PokerTable[]
}

export type GamePlayer = {
  user_id: number
  username: string
  avatar_url?: string | null
  is_bot: boolean
  stack: number
  round_bet: number
  folded: boolean
  all_in: boolean
  is_dealer: boolean
  is_turn: boolean
  hole_cards: string[] | null
  hand: string | null
  waiting: boolean
}

export type GameLegalActions = {
  fold: boolean
  check: boolean
  call: boolean
  raise: boolean
  all_in: boolean
  amount_to_call: number
  min_raise_to: number
  max_raise_to: number
}

export type ActivePokerGame = {
  id: number
  number: number
  street: 'preflop' | 'flop' | 'turn' | 'river' | 'complete'
  board: string[]
  pot: number
  current_bet: number
  min_raise: number
  dealer_user_id: number
  turn_user_id: number | null
  turn_started_at: string | null
  turn_deadline: string | null
  players: GamePlayer[]
  waiting_players: { user_id: number; username: string; is_bot: boolean; stack: number; waiting: true }[]
  viewer: {
    user_id: number
    hole_cards: string[] | null
    hand: string | null
    legal_actions: GameLegalActions
  }
  actions: { username: string; kind: string; amount: number; street: string }[]
}

export type CashOutReceipt = {
  seat_id: number
  chips: number
  is_practice: boolean
}

export type CashOutResponse = {
  cash_out: CashOutReceipt
  chip_balance: number
  viewer_id?: number
  last_hand?: HandResultSummary | null
}

export type CashOutResult = CashOutResponse & { viewer_id: number }

export type GameActionEvent = {
  id: number
  hand_number: number
  user_id: number
  username: string
  is_bot: boolean
  kind: 'small_blind' | 'big_blind' | 'fold' | 'check' | 'call' | 'bet' |
    'raise' | 'all_in' | 'timeout_check' | 'timeout_fold'
  amount: number
  street: ActivePokerGame['street']
  bet_to: number | null
}

export type GameActionFeed = {
  events: GameActionEvent[]
  cursor: number
  has_more: boolean
}

export type HandResultSummary = {
  number: number
  pot: number
  winners: { user_id: number; username: string; amount: number; hand: string | null }[]
  board: string[]
  showdown?: { user_id: number; username: string; hole_cards: string[] }[]
}

export type GameState = {
  viewer_id: number
  viewer_seat: {
    id: number
    stack: number
    can_leave: boolean
    leave_after_hand: boolean
    rebuy?: { buy_in: number; last_hand_number: number | null } | null
  }
  table: {
    id: number
    name: string
    is_public: boolean
    status: PokerTable['status']
    bot_count: number
    bot_difficulty: PokerTable['bot_difficulty']
    buy_in?: number
    legacy_practice?: boolean
    max_players: number
    player_count: number
    small_blind: number
    big_blind: number
  }
  game: ActivePokerGame | null
  action_feed?: GameActionFeed
  last_hand: HandResultSummary | null
  seated_players: { user_id: number; username: string; avatar_url?: string | null; is_bot: boolean; stack: number; is_sitting_out: boolean }[]
  csrf_token: string
}
