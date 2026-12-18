/**
 * Module: tables/api.ts.
 * Typed HTTP operations for tables, using the shared same-origin API client.
 */
import { request } from '../../api/client'
import type {
  CreationContext,
  CashOutReceipt,
  CashOutResponse,
  GameState,
  PokerTable,
  TableInput,
  TableList,
} from './types'

export const TABLE_LIST_POLL_MS = 10_000

/** Fetch host identity, profile summary and the table form's CSRF token. */
export const getCreationContext = () =>
  request<CreationContext>('/api/tables/creation-context/')
/** Fetch saved public-table settings by table ID. */
export const getTable = (id: string) =>
  request<PokerTable>(`/api/tables/${id}/`)
/** Post validated table settings with the authenticated form's CSRF token. */
export const createTable = ({ name, ...input }: TableInput, csrfToken: string, privateTable = false) =>
  request<PokerTable>(privateTable ? '/api/tables/private/' : '/api/tables/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrfToken },
    body: JSON.stringify(name.trim() ? { ...input, name: name.trim() } : input),
  })

/** Fetch public tables using the encoded lobby query parameters. */
export const listTables = (query: string) =>
  request<TableList>(`/api/tables/?${query}`)

export type SeatStatus = {
  table_id: number
  table_status: PokerTable['status']
  player_count: number
  chip_balance: number
  viewer_id?: number
  disclaimer_accepted: boolean
  seat: { id: number; buy_in: number; stack: number } | null
  can_leave: boolean
  leave_after_hand: boolean
  cash_out: CashOutReceipt | null
  other_table_id: number | null
  csrf_token: string
}

export const getCurrentSeat = () =>
  request<{ table_id: number | null }>('/api/tables/current-seat/')
export const getSeat = (id: number) => request<SeatStatus>(`/api/tables/${id}/seat/`)
export const changeSeat = (
  id: number, method: 'POST' | 'DELETE', token: string,
  leave?: { seat_id: number; after_hand?: boolean },
) =>
  request<SeatStatus>(`/api/tables/${id}/seat/`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': token },
    body: JSON.stringify(leave ?? {}),
  })

export const rebuySeat = (id: string, token: string, seatId: number, lastHandNumber: number | null) =>
  request<SeatStatus>(`/api/tables/${id}/seat/rebuy/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': token },
    body: JSON.stringify({ seat_id: seatId, last_hand_number: lastHandNumber }),
  })

export const getGame = (id: string, afterActionId: number | null = null) =>
  request<GameState | CashOutResponse>(`/api/tables/${id}/game/${afterActionId === null ? '' : `?after_action_id=${afterActionId}`}`)

export const gameUpdatesUrl = (id: string) => {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.host}/ws/tables/${id}/game/`
}

export const submitGameAction = (
  id: string,
  action: 'fold' | 'check' | 'call' | 'raise' | 'all_in',
  token: string,
  raiseTo?: number,
  turn?: { hand_id: number; turn_started_at: string },
) =>
  request<GameState | CashOutResponse>(`/api/tables/${id}/game/action/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': token },
    body: JSON.stringify({
      action,
      ...(action === 'raise' && raiseTo !== undefined ? { raise_to: raiseTo } : {}),
      ...turn,
    }),
  })

export const resumeGamePlay = (id: string, token: string) =>
  request<GameState | CashOutResponse>(`/api/tables/${id}/game/resume/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': token },
    body: JSON.stringify({}),
  })
