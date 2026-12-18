import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { useProfile } from '../profile/context'
import { changeSeat, gameUpdatesUrl, getGame, rebuySeat, submitGameAction, resumeGamePlay } from './api'
import { GameHints } from './GameHints'
import { actionLabel, chips, STREET_NAMES, useGameActions } from './gameActions'
import { readHintsPreference, saveHintsPreference } from './hintsPreference'
import type { ActivePokerGame, CashOutResponse, GameActionEvent, GamePlayer, GameState, HandResultSummary } from './types'
import { useCashOut } from './useCashOut'
import '../profile/cosmetics.css'
import './game.css'

const SUITS: Record<string, { symbol: string; name: string; red: boolean }> = {
  s: { symbol: '♠', name: 'spades', red: false },
  h: { symbol: '♥', name: 'hearts', red: true },
  d: { symbol: '♦', name: 'diamonds', red: true },
  c: { symbol: '♣', name: 'clubs', red: false },
}

const RANKS: Record<string, string> = { T: '10' }

function PlayingCard({ code, hidden = false }: { code?: string; hidden?: boolean }) {
  if (hidden || !code) return <span className="game-card face-down" aria-label="Hidden card" />
  const suit = SUITS[code[1]]
  if (!suit) throw new Error('The game returned an invalid card.')
  const rank = RANKS[code[0]] ?? code[0]
  return (
    <span className={`game-card${suit.red ? ' red-suit' : ''}`} aria-label={`${rank} of ${suit.name}`}>
      <span>{rank}</span>
      <span aria-hidden="true">{suit.symbol}</span>
    </span>
  )
}

function PlayerSeat({ player, viewerId, handNumber, action }: {
  player: GamePlayer
  viewerId: number
  handNumber?: number
  action?: GameActionEvent
}) {
  const privateView = player.user_id === viewerId
  const name = `${player.username}${privateView ? ' (You)' : ''}`
  const previousAction = action && handNumber !== action.hand_number
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null)
  const avatar = player.avatar_url !== failedAvatar ? player.avatar_url : null
  return (
    <article aria-label={name} className={`game-player${player.is_turn ? ' active-turn' : ''}${player.folded ? ' folded' : ''}`}>
      <div className="player-identity">
        <span className="player-avatar" aria-hidden="true">
          {avatar ? <img src={avatar} alt="" onError={() => setFailedAvatar(avatar)} />
            : player.username.slice(0, 1).toUpperCase()}
        </span>
        <strong title={name}>{name}</strong>
        {player.is_dealer && <span className="dealer-chip" role="img" aria-label="Dealer" title="Dealer">D</span>}
      </div>
      <div className="player-status">
        {player.is_bot && <span className="player-tag bot-tag">Bot</span>}
        {player.is_turn && <span className="player-tag acting-tag">Acting</span>}
        {player.folded && <span className="player-tag">Folded</span>}
        {player.all_in && <span className="player-tag all-in-tag">All-in</span>}
        {player.is_bot && player.stack === 0 && handNumber === undefined && <span className="player-tag">Out of chips</span>}
      </div>
      <div className="player-stack">
        <span>{chips(player.stack)} chips</span>
        {player.round_bet > 0 && <span className="player-contribution">Bet {chips(player.round_bet)}</span>}
      </div>
      {handNumber !== undefined && !privateView && (
        <div className="player-cards" aria-label={`${player.username}'s cards`}>
          {(player.hole_cards ?? [undefined, undefined]).map((card, index) => (
            <PlayingCard key={`${player.user_id}-${index}`} code={card} hidden={!card} />
          ))}
        </div>
      )}
      {(handNumber !== undefined || action) && <div className="seat-action-slot">
        {action && <span key={action.id} className="seat-action">
          {previousAction && <small>Hand {action.hand_number}</small>}
          {actionLabel(action)}
        </span>}
      </div>}
    </article>
  )
}

function PlayerFromSeat(player: GameState['seated_players'][number]): GamePlayer {
  return {
    ...player,
    is_bot: player.is_bot,
    round_bet: 0,
    folded: false,
    all_in: false,
    is_dealer: false,
    is_turn: false,
    hole_cards: null,
    hand: null,
    waiting: false,
  }
}

function PokerTableView({ state, game, seatActions, result }: {
  state: GameState
  game: ActivePokerGame | null
  seatActions: ReadonlyMap<number, GameActionEvent>
  result: HandResultSummary | null
}) {
  const players = game?.players ?? state.seated_players.map(PlayerFromSeat)
  const viewerId = state.viewer_id
  const viewerPosition = players.findIndex(player => player.user_id === viewerId)
  const aroundTable = [...players.slice(viewerPosition + 1), ...players.slice(0, viewerPosition + 1)]
  const split = aroundTable.length === 1 ? 0 : Math.ceil(aroundTable.length / 2)
  const actor = game?.players.find(player => player.user_id === game.turn_user_id)
  const waitingPlayers = game?.waiting_players.filter(player => player.stack > 0) ?? []
  const renderSeat = (player: GamePlayer) => (
    <PlayerSeat key={player.user_id} player={player} viewerId={viewerId} handNumber={game?.number}
      action={seatActions.get(player.user_id)} />
  )
  return (
    <section className="poker-table panel" aria-label="Poker table">
      <div className="table-rim">
        <div className={`table-felt${players.length > 4 ? ' many-seats' : ''}`}>
          <div className="table-player-row">
            {aroundTable.slice(0, split).map(renderSeat)}
          </div>
          <div className="board-center">
            <span className="board-caption">{game ? `Hand ${game.number} · ${STREET_NAMES[game.street]}` : 'Waiting for players'}</span>
            {game && <p className="table-turn" role="status">
              {actor ? (!actor.is_bot && actor.user_id === viewerId ? 'YOUR TURN' : `${actor.username} to act`) : 'Finishing the hand'}
            </p>}
            <div className="community-cards" aria-label="Community cards">
              {Array.from({ length: 5 }, (_, index) => (
                <PlayingCard key={index} code={game?.board[index]} hidden={!game?.board[index]} />
              ))}
            </div>
            {game ? (
              <div className="pot-display" role="group" aria-label={`Current pot ${chips(game.pot)} chips`}>
                <span>Pot</span>
                <strong>{chips(game.pot)}</strong>
                <span>chips</span>
              </div>
            ) : (
              <p className="table-waiting-copy">Hands start automatically when two funded players are ready to play.</p>
            )}
          </div>
          <div className="table-player-row lower-row">
            {aroundTable.slice(split).map(renderSeat)}
          </div>
        </div>
      </div>
      {waitingPlayers.length > 0 ? (
        <p className="waiting-player-note">Waiting for next hand: {waitingPlayers.map(player => player.username).join(', ')}</p>
      ) : null}
      {result && <TableResult key={result.number} hand={result} viewerId={viewerId} />}
    </section>
  )
}

function MyHandPanel({ game, viewerId }: { game: ActivePokerGame | null; viewerId: number }) {
  const viewer = game?.viewer
  const player = game?.players.find(candidate => candidate.user_id === viewerId)

  return (
    <section className="my-hand-panel" aria-label="Your poker hand">
      <div>
        <h2>Your hand</h2>
      </div>
      {!game ? (
        <p className="muted">Your private cards will appear when the next hand is dealt.</p>
      ) : !viewer?.hole_cards ? (
        <p className="muted">You joined during this hand. Your private cards will be dealt next hand.</p>
      ) : (
        <>
          <div className="my-hole-cards" aria-label="Your private cards">
            {viewer.hole_cards.map((card, index) => (
              <PlayingCard key={`${card}-${index}`} code={card} />
            ))}
          </div>
          <div className="my-hand-strength" aria-live="polite">
            <span>{game.board.length >= 5 ? 'Your final hand' : 'Best hand so far'}</span>
            <strong>{viewer.hand ?? 'Not ranked yet'}</strong>
            <p>
              {player?.folded
                ? 'You folded this hand; your cards stay private to you.'
                : game.board.length < 3
                  ? 'Your hand can be ranked after the flop is dealt.'
                  : game.board.length < 5
                    ? 'This may improve as more community cards are dealt.'
                    : 'This is your best five-card hand at showdown.'}
            </p>
          </div>
        </>
      )}
    </section>
  )
}

function Winners({ hand, viewerId }: { hand: HandResultSummary; viewerId: number }) {
  return (
    <ul className="last-winners">
      {hand.winners.map(winner => (
        <li key={winner.user_id}>
          <strong>{winner.user_id === viewerId ? 'You' : winner.username}</strong>
          {' won '}<strong className="payout">{chips(winner.amount)} chips</strong>
          {winner.hand && <span className="muted"> · {winner.hand}</span>}
        </li>
      ))}
    </ul>
  )
}

function CompletedHandCards({ hand, viewerId, showBoard = false }: {
  hand: HandResultSummary
  viewerId: number
  showBoard?: boolean
}) {
  const winners = new Set(hand.winners.map(winner => winner.user_id))
  const revealed = (hand.showdown ?? [])
    .filter(player => winners.has(player.user_id) || (!showBoard && player.user_id !== viewerId))
    .sort((left, right) => Number(winners.has(right.user_id)) - Number(winners.has(left.user_id)))
  const river = hand.board[4]
  const riverCard = river && (
    <div className="completed-river" role="group" aria-label="River card">
      <span>River</span>
      <PlayingCard code={river} />
    </div>
  )

  if (!revealed.length && !(showBoard ? hand.board.length : river)) return null

  return (
    <div className={`showdown-cards${showBoard ? ' small-cards' : ''}`}>
      {revealed.map(player => {
        const isViewer = player.user_id === viewerId
        const isWinner = winners.has(player.user_id)
        return (
          <div className="showdown-player" key={player.user_id}>
            <strong>
              {isViewer ? 'You' : player.username}
              {isWinner && <span className="showdown-winner"> · Winner</span>}
            </strong>
            <div className={`showdown-pair${!showBoard && !isViewer ? ' tossed-cards' : ''}`}
              role="group" aria-label={isViewer ? 'Your showdown cards' : `${player.username}'s showdown cards`}>
              {player.hole_cards.map(card => <PlayingCard key={card} code={card} />)}
            </div>
          </div>
        )
      })}
      {showBoard && hand.board.length > 0 ? (
        <div className="completed-board" role="group" aria-label="Completed hand board">
          {hand.board.slice(0, 4).map(card => <PlayingCard key={card} code={card} />)}
          {riverCard}
        </div>
      ) : riverCard}
    </div>
  )
}

function TableResult({ hand, viewerId }: { hand: HandResultSummary; viewerId: number }) {
  return (
    <div className="table-result-overlay" role="status" aria-label={`Hand ${hand.number} result on the table`}>
      <CompletedHandCards hand={hand} viewerId={viewerId} />
      <div className="table-result-summary">
        <p className="eyebrow">{hand.showdown?.length ? 'Showdown' : 'Hand complete'} · Hand {hand.number}</p>
        <Winners hand={hand} viewerId={viewerId} />
      </div>
    </div>
  )
}

function HandResult({ hand, viewerId }: { hand: HandResultSummary; viewerId: number }) {
  return (
    <section className="panel hand-result" aria-labelledby="last-hand-result">
      <div>
        <h2 id="last-hand-result">Hand #{hand.number} result</h2>
        <Winners hand={hand} viewerId={viewerId} />
      </div>
      <CompletedHandCards hand={hand} viewerId={viewerId} showBoard />
    </section>
  )
}

function HandHistory({ history }: { history: GameActionEvent[] }) {
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    if (scroll.current && follow.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [history])

  const groups = new Map<number, GameActionEvent[]>()
  for (const action of history) {
    const group = groups.get(action.hand_number)
    if (group) group.push(action)
    else groups.set(action.hand_number, [action])
  }
  return (
    <aside className="panel game-history" aria-labelledby="hand-history">
      <div className="panel-heading">
        <h2 id="hand-history">Hand history</h2>
        <Link to="/tutorial">Rules</Link>
      </div>
      {history.length ? (
        <div className="hand-history-scroll" tabIndex={0} role="region" aria-label="Recorded actions"
          ref={scroll} onScroll={event => {
            const list = event.currentTarget
            follow.current = list.scrollHeight - list.scrollTop - list.clientHeight < 12
          }}>
          {Array.from(groups).map(([number, actions]) => (
            <section key={number} className="history-hand" aria-label={`Actions for hand ${number}`}>
              <h3>Hand #{number}</h3>
              <ol className="action-history">
                {actions.map(action => (
                  <li key={action.id}>
                    <span>
                      <strong className={action.is_bot ? 'history-bot' : undefined}>{action.username}</strong>
                      <small>{STREET_NAMES[action.street]}</small>
                    </span>
                    <span>{actionLabel(action)}</span>
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>
      ) : <p className="muted">Actions will appear when play starts.</p>}
    </aside>
  )
}

function GameControls({ state, onAction, pending, secondsLeft, showHints }: {
  state: GameState
  onAction: (action: 'fold' | 'check' | 'call' | 'raise' | 'all_in', raiseTo?: number) => void
  pending: boolean
  secondsLeft: number | null
  showHints: boolean
}) {
  const game = state.game
  const legal = game?.viewer.legal_actions
  const [raiseSelection, setRaiseSelection] = useState<{ key: string; value: number } | null>(null)

  if (!game || !legal) return null
  const raiseKey = `${game.id}:${game.street}:${game.turn_started_at}:${game.current_bet}:${legal.min_raise_to}:${legal.max_raise_to}`
  const raiseTo = raiseSelection?.key === raiseKey ? raiseSelection.value : legal.min_raise_to
  const chooseRaise = (value: number) => setRaiseSelection({ key: raiseKey, value })
  const potAfterCall = game.pot + legal.amount_to_call
  const potRaise = Math.min(legal.max_raise_to, Math.max(legal.min_raise_to, game.current_bet + potAfterCall))
  const halfPotRaise = Math.min(legal.max_raise_to, Math.max(legal.min_raise_to, game.current_bet + Math.ceil(potAfterCall / 2)))
  const isTurn = game.turn_user_id === game.viewer.user_id
  const me = game.players.find(player => player.user_id === game.viewer.user_id)
  const actor = game.players.find(player => player.user_id === game.turn_user_id)
  const raiseLabel = game.current_bet === 0 ? 'Bet' : 'Raise to'
  const multiples = game.current_bet > 0 ? [2, 3].map(multiplier => ({
    multiplier, target: game.current_bet * multiplier,
  })).filter(({ target }) => target >= legal.min_raise_to && target <= legal.max_raise_to) : []
  const presets = [
    { label: 'Min', target: legal.min_raise_to },
    { label: 'Half Pot', target: halfPotRaise },
    { label: 'Pot', target: potRaise },
    { label: 'Max', target: legal.max_raise_to },
  ]
  const canAct = legal.fold || legal.check || legal.call || legal.raise || legal.all_in

  return (
    <section className="game-controls" aria-label="Betting controls">
      <div className="controls-heading">
        <div>
          <h2>{!me ? 'Waiting for next hand' : me.folded ? 'You folded this hand' : me.all_in ? 'You are all-in' : isTurn ? 'Choose an action' : 'Waiting for your turn'}</h2>
        </div>
        {secondsLeft !== null && <div className="turn-clock" role="timer" aria-label="Time remaining">
          <strong>{secondsLeft} sec</strong>
        </div>}
      </div>
      <p className="field-hint">Current bet: {chips(game.current_bet)} chips</p>
      {secondsLeft === 0 && <p className="timer-message" role="status">
        {actor?.is_bot ? `Waiting for ${actor.username}’s action.` : 'Turn expired; checking or folding automatically.'}
      </p>}
      {isTurn && canAct ? (
        <>
          <div className="action-buttons">
            {legal.fold && <button className="button" disabled={pending} onClick={() => onAction('fold')}>Fold</button>}
            {legal.check && <button className="button primary" disabled={pending} onClick={() => onAction('check')}>Check</button>}
            {legal.call && <button className="button primary" disabled={pending} onClick={() => onAction('call')}>Call {chips(Math.min(legal.amount_to_call, me?.stack ?? legal.amount_to_call))}</button>}
            {legal.all_in && <button className="button all-in-button" disabled={pending} onClick={() => onAction('all_in')}>All-in</button>}
          </div>
          {legal.raise && (
            <div className="raise-controls">
              <label htmlFor="raise-to">{raiseLabel} <strong>{chips(raiseTo)}</strong> chips</label>
              <input
                id="raise-to"
                type="range"
                min={legal.min_raise_to}
                max={legal.max_raise_to}
                step="1"
                value={Math.min(legal.max_raise_to, Math.max(legal.min_raise_to, raiseTo))}
                disabled={pending}
                onChange={event => chooseRaise(Number(event.target.value))}
              />
              <div className="raise-presets" role="group" aria-label="Raise sizing shortcuts">
                {presets.map(({ label, target }) => (
                  <button type="button" key={label} className="button" disabled={pending}
                    aria-pressed={raiseTo === target} onClick={() => chooseRaise(target)}>
                    <span>{label}</span><small>{chips(target)}</small>
                  </button>
                ))}
              </div>
              {multiples.length > 0 && <div className="raise-multiples" role="group" aria-label="Multiples of the current bet">
                <small>Current bet</small>
                {multiples.map(({ multiplier, target }) => (
                  <button type="button" key={multiplier} className="button" disabled={pending}
                    aria-label={`${multiplier} times the current bet, ${chips(target)} chips`}
                    aria-pressed={raiseTo === target} onClick={() => chooseRaise(target)}>
                    {multiplier}× · {chips(target)}
                  </button>
                ))}
              </div>}
              <button className="button primary full-width" disabled={pending} onClick={() => onAction('raise', raiseTo)}>{raiseLabel} {chips(raiseTo)}</button>
            </div>
          )}
          {showHints && me && !me.folded && !me.all_in && <GameHints legal={legal} stack={me.stack} />}
        </>
      ) : (
        <p className="notice">
          {!me
            ? 'You joined during this hand and will be dealt into the next one.'
            : me.folded
              ? 'You folded this hand and can wait for the next deal.'
              : me.all_in
                ? 'The hand will continue without further action from you.'
                : `Waiting for ${actor?.username ?? 'another player'} to act.`}
        </p>
      )}
    </section>
  )
}

export function GamePage() {
  const { id = '' } = useParams()
  const finishCashOut = useCashOut()
  const { profile, walletBalance, refresh: refreshProfile, syncWallet } = useProfile()
  const [state, setState] = useState<GameState | null>(null)
  const [tableResult, setTableResult] = useState<HandResultSummary | null>(null)
  const [cashOutAfterResult, setCashOutAfterResult] = useState<CashOutResponse | null>(null)
  const lastSeenHand = useRef<number | null>(null)
  const hasLoadedGameState = useRef(false)
  const cashOutPending = useRef(false)
  const [error, setError] = useState('')
  const [leaveError, setLeaveError] = useState('')
  const [rebuyError, setRebuyError] = useState('')
  const [pending, setPending] = useState(false)
  const [requestAttempt, setRequestAttempt] = useState(0)
  const [loadedAttempt, setLoadedAttempt] = useState(-1)
  const latestAttempt = useRef(0)
  const inFlight = useRef(true)
  const [clock, setClock] = useState<{ deadline: string; seconds: number } | null>(null)
  const [liveConnected, setLiveConnected] = useState(false)
  const [showHints, setShowHints] = useState(readHintsPreference)
  const { cursor, history, seatActions, addPage } = useGameActions()
  const hasGameAccess = state !== null

  const showSnapshot = useCallback((value: GameState) => {
    const completed = value.last_hand?.number ?? 0
    const previous = lastSeenHand.current
    if (previous !== null && completed < previous) return
    if (value.last_hand && previous !== null && completed > previous) {
      setTableResult(value.last_hand)
      setRebuyError('')
      refreshProfile()
    }
    lastSeenHand.current = completed
    hasLoadedGameState.current = true
    setState(value)
  }, [refreshProfile])

  const handleCashOut = useCallback((value: CashOutResponse) => {
    if (cashOutPending.current) return
    const result = value.last_hand
    if (
      hasLoadedGameState.current && result
      && result.number > (lastSeenHand.current ?? 0)
    ) {
      cashOutPending.current = true
      lastSeenHand.current = result.number
      setTableResult(result)
      setState(current => current ? { ...current, last_hand: result } : current)
      setCashOutAfterResult(value)
      return
    }
    finishCashOut(value)
  }, [finishCashOut])

  useEffect(() => {
    if (!tableResult) return
    const timer = window.setTimeout(() => setTableResult(null), 2800)
    return () => window.clearTimeout(timer)
  }, [tableResult])

  useEffect(() => {
    if (!cashOutAfterResult) return
    const timer = window.setTimeout(() => finishCashOut(cashOutAfterResult), 2800)
    return () => window.clearTimeout(timer)
  }, [cashOutAfterResult, finishCashOut])

  const requestRefresh = useCallback(() => {
    // Finish the current read before catching up on more signals.
    latestAttempt.current += 1
    if (!inFlight.current) {
      inFlight.current = true
      setRequestAttempt(latestAttempt.current)
    }
  }, [])

  useEffect(() => {
    let active = true
    getGame(id, cursor.current)
      .then(value => {
        if (active) {
          if ('cash_out' in value) {
            handleCashOut(value)
            return
          }
          showSnapshot(value)
          setError('')
          if (value.action_feed) {
            addPage(value.action_feed)
            if (value.action_feed.has_more) requestRefresh()
          }
          if (value.game?.turn_deadline) {
            setClock({
              deadline: value.game.turn_deadline,
              seconds: Math.max(0, Math.ceil((Date.parse(value.game.turn_deadline) - Date.now()) / 1000)),
            })
          }
        }
      })
      .catch(reason => {
        if (active) {
          if (reason instanceof ApiError && reason.status < 500) {
            setState(current => current?.viewer_seat.leave_after_hand ? current : null)
          }
          setError(reason instanceof Error ? reason.message : 'The poker table could not be loaded.')
        }
      })
      .finally(() => {
        if (!active) return
        setLoadedAttempt(requestAttempt)
        if (latestAttempt.current === requestAttempt) inFlight.current = false
        else setRequestAttempt(latestAttempt.current)
      })
    return () => { active = false }
  }, [id, requestAttempt, cursor, addPage, requestRefresh, handleCashOut, showSnapshot])

  useEffect(() => {
    if (!hasGameAccess || typeof WebSocket === 'undefined') return

    let active = true
    let reconnectTimer = 0
    let reconnectDelay = 1000
    let socket: WebSocket
    const connect = () => {
      if (!active) return
      socket = new WebSocket(gameUpdatesUrl(id))
      socket.onopen = () => {
        reconnectDelay = 1000
        if (active) setLiveConnected(true)
      }
      socket.onmessage = () => { if (active) requestRefresh() }
      socket.onclose = event => {
        if (!active) return
        setLiveConnected(false)
        if (event.code === 4403) {
          requestRefresh()
        }
        reconnectTimer = window.setTimeout(connect, reconnectDelay)
        reconnectDelay = Math.min(reconnectDelay * 2, 15000)
      }
      socket.onerror = () => socket.close()
    }

    connect()
    window.addEventListener('focus', requestRefresh)
    return () => {
      active = false
      window.clearTimeout(reconnectTimer)
      window.removeEventListener('focus', requestRefresh)
      socket.close()
    }
  }, [id, hasGameAccess, requestRefresh])

  const leavingAfterHand = state?.viewer_seat.leave_after_hand
  useEffect(() => {
    if (!hasGameAccess || liveConnected) return
    const timer = window.setInterval(requestRefresh, 3000)
    return () => window.clearInterval(timer)
  }, [hasGameAccess, liveConnected, requestRefresh])

  const deadline = state?.game?.turn_deadline
  useEffect(() => {
    if (!deadline) return
    const expiresAt = Date.parse(deadline)
    const interval = window.setInterval(() => {
      setClock({ deadline, seconds: Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)) })
    }, 1000)
    // Recover state if the WebSocket notification is delayed or missed.
    const refreshAfterDeadline = window.setTimeout(
      requestRefresh, Math.max(0, expiresAt - Date.now()) + 2000,
    )
    return () => {
      window.clearInterval(interval)
      window.clearTimeout(refreshAfterDeadline)
    }
  }, [deadline, requestRefresh])

  const loading = loadedAttempt !== requestAttempt
  const secondsLeft = deadline
    ? clock?.deadline === deadline
      ? clock.seconds
      : 30
    : null

  const refresh = () => {
    setError('')
    requestRefresh()
  }

  const act = async (action: 'fold' | 'check' | 'call' | 'raise' | 'all_in', raiseTo?: number) => {
    if (!state || pending) return
    setPending(true)
    setError('')
    try {
      const game = state.game
      const turn = game?.turn_started_at ? { hand_id: game.id, turn_started_at: game.turn_started_at } : undefined
      const value = await submitGameAction(id, action, state.csrf_token, raiseTo, turn)
      if ('cash_out' in value) {
        handleCashOut(value)
        return
      }
      showSnapshot(value)
      if (cursor.current !== null) requestRefresh()
      if (value.game?.turn_deadline) {
        setClock({
          deadline: value.game.turn_deadline,
          seconds: Math.max(0, Math.ceil((Date.parse(value.game.turn_deadline) - Date.now()) / 1000)),
        })
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Your action could not be saved.')
      requestRefresh()
    } finally {
      setPending(false)
    }
  }

  const resume = async () => {
    if (!state || pending) return
    setPending(true)
    setError('')
    try {
      const value = await resumeGamePlay(id, state.csrf_token)
      if ('cash_out' in value) handleCashOut(value)
      else {
        showSnapshot(value)
        if (cursor.current !== null) requestRefresh()
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not resume play.')
    } finally {
      setPending(false)
    }
  }

  const buyBackIn = async () => {
    if (!state || pending || !state.viewer_seat.rebuy) return
    const { id: seatId, rebuy } = state.viewer_seat
    setPending(true)
    setRebuyError('')
    try {
      const value = await rebuySeat(id, state.csrf_token, seatId, rebuy.last_hand_number)
      if (syncWallet) syncWallet(value.viewer_id ?? state.viewer_id, value.chip_balance)
      else refreshProfile()
      const fundedSeat = value.seat
      if (fundedSeat) {
        setState(current => current?.viewer_seat.id === fundedSeat.id &&
          current.viewer_seat.rebuy?.last_hand_number === rebuy.last_hand_number ? {
            ...current, viewer_seat: { ...current.viewer_seat, stack: fundedSeat.stack, rebuy: null },
          } : current)
      }
    } catch (reason) {
      setRebuyError(reason instanceof Error ? reason.message : 'Could not buy back in.')
    } finally {
      requestRefresh()
      setPending(false)
    }
  }

  const leave = async () => {
    if (!state || pending) return
    const { id: seatId, can_leave: canLeave } = state.viewer_seat
    setPending(true)
    setLeaveError('')
    try {
      const value = await changeSeat(state.table.id, 'DELETE', state.csrf_token, {
        seat_id: seatId, after_hand: !canLeave,
      })
      if (value.cash_out) {
        finishCashOut({
          cash_out: value.cash_out, chip_balance: value.chip_balance, viewer_id: value.viewer_id,
        })
      } else {
        if (value.leave_after_hand) {
          setState(current => current && {
            ...current, viewer_seat: { ...current.viewer_seat, leave_after_hand: true },
          })
        }
        requestRefresh()
      }
    } catch (reason) {
      setLeaveError(reason instanceof Error ? reason.message : 'We could not leave the table.')
      requestRefresh()
    } finally {
      setPending(false)
    }
  }

  const sittingOut = state?.seated_players.filter(seat => seat.is_sitting_out) ?? []
  const viewerSittingOut = sittingOut.some(seat => seat.user_id === state?.viewer_id)
  const rebuy = state?.viewer_seat.rebuy

  return (
    <div className="game-page" data-felt={profile?.cosmetics?.felt ?? undefined}
      data-card-color={profile?.cosmetics?.cards ?? undefined}>
      <Link className="back-link" to={`/tables/${id}`}>← Back to table details</Link>
      {loading && !state ? <p role="status">Loading poker table…</p> : error && !state ? (
        <section className="panel game-error" role="alert">
          <h1>Table unavailable</h1>
          <p>{error}</p>
          <p>
            You need to sign in with a registered account and have a seat at this table.
            Return to table details and select Join &amp; Play.
          </p>
          <div className="game-error-links">
            <Link className="button primary" to="/login">Sign in</Link>
            <Link className="button" to={`/tables/${id}`}>Table details</Link>
          </div>
        </section>
      ) : state ? (
        <>
          <header className="game-header">
            <div>
              <span className="eyebrow">RIVR · TEXAS HOLD’EM</span>
              <h1>{state.table.name}</h1>
              <p className="muted">{state.table.small_blind} / {state.table.big_blind} blinds · {state.table.player_count}/{state.table.max_players} players</p>
              {state.table.bot_count > 0 && <span className="badge">{state.table.bot_difficulty} bots</span>}
            </div>
            <div className="game-header-actions">
              <button type="button" className="button" aria-label="Hints" aria-pressed={showHints} onClick={() => {
                setShowHints(!showHints)
                saveHintsPreference(!showHints)
              }}>Hints: {showHints ? 'On' : 'Off'}</button>
              <button className="button" disabled={pending || loading} onClick={refresh}>Refresh table</button>
              <span className={`live-status${liveConnected ? ' connected' : ''}`} aria-live="polite">
                {liveConnected ? 'Live updates on' : 'Reconnecting to live updates…'}
              </span>
            </div>
          </header>
          <section className="panel game-leave" aria-label="Leave the table">
            <div>
              <strong>{state.table.legacy_practice ? 'Legacy practice stack' : 'Table stack'} · {chips(state.viewer_seat.stack)} chips</strong>
              {walletBalance !== undefined && <p>Wallet · {chips(walletBalance)} chips</p>}
              {state.table.buy_in !== undefined && <p>Table buy-in · {chips(state.table.buy_in)} chips</p>}
              <p className="muted">
                {state.table.legacy_practice
                  ? 'This table is retiring. Its legacy practice chips are discarded when you leave.'
                  : 'Your remaining table chips return to your wallet when you leave.'}
              </p>
              {leavingAfterHand && (
                <p role="status">{state.viewer_seat.can_leave
                  ? 'Your chips are still at the table. Select Leave Table to cash out now.'
                  : 'You’ll leave when this hand ends. Play your hand as usual.'}</p>
              )}
              {leaveError && <p role="alert" className="field-error">{leaveError}</p>}
            </div>
            <button type="button" className="button" disabled={pending || (!!leavingAfterHand && !state.viewer_seat.can_leave)}
              onClick={() => void leave()}>
              {state.viewer_seat.can_leave ? 'Leave Table' : leavingAfterHand ? 'Leaving After Hand' : 'Leave After Hand'}
            </button>
          </section>
          {error && <p className="notice error-notice" role="alert">{error}</p>}
          {viewerSittingOut && <section className="panel" aria-label="Your seat status">
            <p role="status">You missed a turn and are sitting out. Your chips are still at this table.</p>
            <button type="button" className="button primary" disabled={pending} onClick={() => void resume()}>
              {pending ? 'Resuming...' : 'Resume play'}
            </button>
          </section>}
          {sittingOut.length > 0 && <p className="field-hint">
            Sitting out: {sittingOut.map(seat => seat.username).join(', ')}
          </p>}
          <div className="game-layout">
            <div className="game-main-column">
              <PokerTableView state={state} game={state.game} seatActions={seatActions} result={tableResult} />
              {state.last_hand && <HandResult hand={state.last_hand} viewerId={state.viewer_id} />}
            </div>
            <div className="game-side-column">
              <div className={`panel player-station${state.game || rebuy ? ' has-controls' : ''}`}>
                <MyHandPanel game={state.game} viewerId={state.viewer_id} />
                {rebuy ? (
                  <section className="game-controls" aria-label="Betting controls">
                    <div className="controls-heading"><h2>Out of chips</h2></div>
                    <p className="field-hint">Buy-in · {chips(rebuy.buy_in)} chips from your wallet</p>
                    {rebuyError && <p className="field-error" role="alert">{rebuyError}</p>}
                    <button type="button" className="button primary full-width" disabled={pending || loading}
                      onClick={() => void buyBackIn()}>Buy Back In</button>
                  </section>
                ) : state.game && (
                  <GameControls
                    state={state}
                    pending={pending}
                    secondsLeft={secondsLeft}
                    showHints={showHints}
                    onAction={(action, amount) => void act(action, amount)}
                  />
                )}
              </div>
              <HandHistory history={history} />
            </div>
          </div>
        </>
      ) : null}
    </div>
  )
}
