import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { FormField } from '../../components/FormField'
import { createTable } from './api'
import type { CreationContext, FieldErrors, PokerTable, TableInput } from './types'
import { useTableJoin } from './useTableJoin'
import { DEFAULT_TABLE, MAX_CHIPS, SEAT_OPTIONS, validateTable } from './validation'
import './table-setup.css'

export type ContextState = {
  context: CreationContext | null
  loading: boolean
  error: string
  refresh: () => void
}

type TableDraft = Omit<TableInput, 'big_blind' | 'minimum_balance'>
const defaultDraft: TableDraft = {
  name: DEFAULT_TABLE.name,
  max_players: DEFAULT_TABLE.max_players,
  buy_in: DEFAULT_TABLE.buy_in,
  small_blind: DEFAULT_TABLE.small_blind,
  bot_count: DEFAULT_TABLE.bot_count,
  bot_difficulty: DEFAULT_TABLE.bot_difficulty,
}

export function CreateTablePage({ context, loading, error, refresh }: ContextState) {
  const [input, setInput] = useState(defaultDraft)
  const [minimumBalance, setMinimumBalance] = useState<number | null>(null)
  const [privateTable, setPrivateTable] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [sessionRejected, setSessionRejected] = useState(false)
  const [pending, setPending] = useState(false)
  const [created, setCreated] = useState<PokerTable | null>(null)
  const { join, joiningTableId, joinError, disclaimer } = useTableJoin({ replace: true })
  const submitting = useRef(false)
  const form = useRef<HTMLFormElement>(null)
  const advanced = useRef<HTMLDetailsElement>(null)
  const status = useRef<HTMLDivElement>(null)
  const bigBlind = input.small_blind * 2

  function clearErrors() {
    setErrors({})
    setMessage('')
    setSessionRejected(false)
  }

  function update<K extends keyof TableDraft>(field: K, value: TableDraft[K]) {
    setInput(current => ({
      ...current,
      [field]: value,
      ...(field === 'max_players' ? { bot_count: Math.min(current.bot_count, Number(value) - 1) } : {}),
    }))
    clearErrors()
  }

  function showFieldErrors(nextErrors: FieldErrors) {
    setErrors(nextErrors)
    if (advanced.current && (nextErrors.name || nextErrors.minimum_balance || nextErrors.bot_difficulty)) {
      advanced.current.open = true
    }
    requestAnimationFrame(() => {
      (form.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? status.current)?.focus()
    })
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (submitting.current || created || loading || !context?.host) return

    const settings = {
      ...input,
      minimum_balance: minimumBalance ?? input.buy_in,
      big_blind: bigBlind,
    }
    const nextErrors = validateTable(settings)
    clearErrors()
    if (Object.keys(nextErrors).length) {
      showFieldErrors(nextErrors)
      return
    }

    submitting.current = true
    setPending(true)
    try {
      const table = await createTable(settings, context.csrf_token, privateTable)
      setCreated(table)
      void join(table.id)
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 400) {
        showFieldErrors(cause.body as FieldErrors)
        setMessage('Please check the highlighted settings and try again.')
      } else if (cause instanceof ApiError && cause.status === 403) {
        setSessionRejected(true)
        setMessage('Your session could not be verified. Refresh your session or sign in again.')
      } else {
        setMessage(cause instanceof Error ? cause.message : 'Unable to create the table. Try again.')
      }
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  const suggestedName = context?.host ? `${context.host.username.slice(0, 72).trim()}'s Table` : 'Poker Table'

  return (
    <div className="table-create-page">
      <header className="page-intro">
        <h1>Create Table</h1>
        <p>Set your stakes and choose who you’ll play.</p>
      </header>
      {loading && <p role="status" className="notice">Checking your session…</p>}
      {error && <div className="notice error-notice" role="alert">
        {error}{' '}<button type="button" className="text-button" onClick={refresh}>Try again</button>
      </div>}
      {!loading && !error && !context?.host && <div className="notice">
        <Link to="/login">Sign in</Link> with a registered account to create a table.
      </div>}

      {created ? (
        <section className="panel created-table" aria-labelledby="created-title">
          <h2 id="created-title">{created.name} is ready</h2>
          {joiningTableId !== null && <p role="status">Taking your seat…</p>}
          {joinError?.tableId === created.id && <p role="alert" className="notice error-notice">
            {joinError.message}{' '}
            {joinError.otherTableId && <Link to={`/tables/${joinError.otherTableId}/play`}>Return to your game</Link>}
          </p>}
          <div className="setup-actions">
            <button type="button" className="button primary" disabled={joiningTableId !== null || !!disclaimer}
              onClick={() => void join(created.id)}>Join &amp; Play</button>
            <Link className="button" to={`/tables/${created.id}`}>Table details</Link>
            <Link className="button quiet" to={created.is_public ? '/play' : '/tables/private'}>
              {created.is_public ? 'Back to Play Poker' : 'My Tables'}
            </Link>
          </div>
        </section>
      ) : (
        <form ref={form} className="panel table-setup" onSubmit={submit} noValidate>
          <fieldset className="setup-fields" disabled={pending}>
            <fieldset className="visibility-picker">
              <legend>Visibility</legend>
              <div className="visibility-options">
                {[false, true].map(value => (
                  <label key={String(value)}>
                    <input type="radio" name="visibility" checked={privateTable === value}
                      onChange={() => setPrivateTable(value)} />
                    <span>{value ? 'Private' : 'Public'}</span>
                  </label>
                ))}
              </div>
              {privateTable && <p className="field-hint">Only you and invited friends can join.</p>}
            </fieldset>

            <div className="setup-grid">
              <div className="form-field">
                <label htmlFor="opponents">Opponents</label>
                <select id="opponents" value={input.bot_count} aria-invalid={!!errors.bot_count}
                  aria-describedby={errors.bot_count ? 'opponents-error' : undefined}
                  onChange={event => update('bot_count', Number(event.target.value))}>
                  {Array.from({ length: input.max_players }, (_, count) => (
                    <option key={count} value={count}>
                      {count === 0 ? 'People only (no bots)' : `${count} ${count === 1 ? 'bot' : 'bots'}`}
                    </option>
                  ))}
                </select>
                {errors.bot_count && <p className="field-error" id="opponents-error">{errors.bot_count.join(' ')}</p>}
              </div>

              <div className="form-field">
                <label htmlFor="table-size">Table size</label>
                <select id="table-size" value={input.max_players} aria-invalid={!!errors.max_players}
                  aria-describedby={errors.max_players ? 'table-size-error' : undefined}
                  onChange={event => update('max_players', Number(event.target.value))}>
                  {SEAT_OPTIONS.map(size => <option key={size} value={size}>{size} seats</option>)}
                </select>
                {errors.max_players && <p className="field-error" id="table-size-error">{errors.max_players.join(' ')}</p>}
              </div>

              <div className="setup-blinds">
                <FormField label="Small blind" id="small-blind" type="number" inputMode="numeric"
                  min={1} max={Math.floor(MAX_CHIPS / 2)} step={1} required
                  value={Number.isNaN(input.small_blind) ? '' : input.small_blind}
                  errors={errors.small_blind ?? errors.big_blind}
                  onChange={event => update('small_blind', event.target.valueAsNumber)} />
                <div className="form-field">
                  <label htmlFor="big-blind">Big blind</label>
                  <output id="big-blind" htmlFor="small-blind">{Number.isFinite(bigBlind) ? bigBlind : '—'}</output>
                </div>
              </div>

              <FormField label={input.bot_count ? 'Buy-in (practice chips)' : 'Buy-in (chips)'} id="buy-in"
                type="number" inputMode="numeric" min={1} max={MAX_CHIPS} step={1} required
                value={Number.isNaN(input.buy_in) ? '' : input.buy_in} errors={errors.buy_in}
                onChange={event => update('buy_in', event.target.valueAsNumber)} />
            </div>
            {input.bot_count > 0 && <p className="field-hint">Bot games use practice chips and don’t affect your wallet or earn XP.</p>}

            <details ref={advanced} className="setup-advanced">
              <summary>Advanced settings</summary>
              <div className="setup-grid">
                <FormField label="Table name (optional)" id="table-name" value={input.name}
                  placeholder={suggestedName} maxLength={80} errors={errors.name}
                  onChange={event => update('name', event.target.value)} />
                <FormField label="Minimum balance (optional)" id="minimum-balance" type="number"
                  inputMode="numeric" min={1} max={MAX_CHIPS} step={1}
                  value={minimumBalance ?? ''} errors={errors.minimum_balance}
                  placeholder={Number.isFinite(input.buy_in) ? String(input.buy_in) : undefined}
                  hint="Defaults to the buy-in."
                  onChange={event => {
                    setMinimumBalance(event.target.value === '' ? null : event.target.valueAsNumber)
                    clearErrors()
                  }} />
                {(input.bot_count > 0 || errors.bot_difficulty) && <div className="form-field">
                  <label htmlFor="bot-difficulty">Bot difficulty</label>
                  <select id="bot-difficulty" value={input.bot_difficulty} aria-invalid={!!errors.bot_difficulty}
                    aria-describedby={errors.bot_difficulty ? 'bot-difficulty-error' : undefined}
                    onChange={event => update('bot_difficulty', event.target.value as TableDraft['bot_difficulty'])}>
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </select>
                  {errors.bot_difficulty && <p className="field-error" id="bot-difficulty-error">{errors.bot_difficulty.join(' ')}</p>}
                </div>}
              </div>
            </details>
          </fieldset>

          {message && <div ref={status} tabIndex={-1} className="notice error-notice" role="alert">
            {message}{' '}{sessionRejected && <button type="button" className="text-button" onClick={refresh}>Refresh session</button>}
          </div>}
          <div className="setup-actions">
            <button className="button primary" type="submit" disabled={pending || loading || !context?.host}>
              {pending ? 'Creating table…' : 'Create & Play'}
            </button>
            <Link className="button quiet" aria-disabled={pending} to="/" onClick={event => {
              if (pending) event.preventDefault()
            }}>Cancel</Link>
          </div>
        </form>
      )}
      {disclaimer}
    </div>
  )
}
