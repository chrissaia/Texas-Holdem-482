/**
 * Module: tables/CreateTablePage.tsx.
 * Render the tables screen, including user actions, loading states and request feedback.
 */
import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { FormField } from '../../components/FormField'
import check from '../../assets/figma/circle-check.svg'
import { createTable } from './api'
import type {
  CreationContext,
  FieldErrors,
  PokerTable,
  TableInput,
} from './types'
import {
  DEFAULT_TABLE,
  MAX_CHIPS,
  SEAT_OPTIONS,
  validateTable,
} from './validation'

export type ContextState = {
  context: CreationContext | null
  loading: boolean
  error: string
  refresh: () => void
}
/** Format a chip amount for display in the table interface. */
const format = (n: number) =>
  Number.isFinite(n) ? n.toLocaleString('en-US') : '-'

/** Render the create table page interface and its current state. */
export function CreateTablePage({
  context,
  loading,
  error,
  refresh,
}: ContextState) {
  const [input, setInput] = useState<TableInput>({ ...DEFAULT_TABLE })
  const [privateTable, setPrivateTable] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(false)
  const [created, setCreated] = useState<PokerTable | null>(null)
  const submitting = useRef(false)
  const form = useRef<HTMLFormElement>(null)
  const status = useRef<HTMLDivElement>(null)

  /** Update the chosen form field and clear feedback from the previous submission. */
  function update<K extends keyof TableInput>(field: K, value: TableInput[K]) {
    setInput((current) => ({
      ...current,
      [field]: value,
      ...(field === 'small_blind' ? { big_blind: Number(value) * 2 } : {}),
    }))
    setErrors({})
    setMessage('')
  }

  /** Validate the form and submit its values while preventing duplicate requests. */
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (submitting.current || created || !context?.host) return
    const nextErrors = validateTable(input)
    setErrors(nextErrors)
    setMessage('')
    if (Object.keys(nextErrors).length) {
      // Wait for React to attach aria-invalid, then move keyboard focus to the first error.
      requestAnimationFrame(/* Handle the requestAnimationFrame callback using the current operation's state. */ () =>
        form.current
          ?.querySelector<HTMLElement>('[aria-invalid="true"]')
          ?.focus(),
      )
      return
    }
    submitting.current = true
    setPending(true)
    try {
      const table = await createTable(
        { ...input, name: input.name.trim() },
        context.csrf_token,
        privateTable,
      )
      setCreated(table)
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 400) {
        setErrors(cause.body as FieldErrors)
        setMessage('Please check the highlighted settings and try again.')
      } else if (cause instanceof ApiError && cause.status === 403) {
        setMessage(
          'Your session could not be verified. Refresh your session or sign in again.',
        )
      } else {
        setMessage(
          cause instanceof Error
            ? cause.message
            : 'Unable to create the table. Try again.',
        )
      }
    } finally {
      submitting.current = false
      setPending(false)
      requestAnimationFrame(/* Handle the requestAnimationFrame callback using the current operation's state. */ () => status.current?.focus())
    }
  }

  /** Restore the initial form values and clear the completed submission. */
  function reset() {
    setInput({ ...DEFAULT_TABLE })
    setErrors({})
    setMessage('')
    setCreated(null)
    setPrivateTable(false)
    form.current?.querySelector('input')?.focus()
  }

  return (
    <>
      <div className="page-intro">
        <h1>Your table. Your rules.</h1>
        <p>Set up a poker night in seconds. All stakes use virtual chips.</p>
      </div>
      {loading && (
        <p role="status" className="notice">
          Checking your session…
        </p>
      )}
      {error && (
        <div className="notice error-notice" role="alert">
          {error}{' '}
          <button type="button" className="text-button" onClick={refresh}>
            Try again
          </button>
        </div>
      )}
      {!loading && !error && !context?.host && (
        <div className="notice">
          Sign in with a registered account to create a table.{' '}
          <Link to="/login">Sign in</Link>
        </div>
      )}
      <form ref={form} onSubmit={submit} noValidate>
        <div className="table-configuration">
          <div className="configuration-fields">
            <section className="panel" aria-labelledby="details-title">
              <h2 id="details-title">Table details</h2>
              <fieldset className="fields" disabled={pending || !!created}>
                <FormField
                  label="Table name"
                  id="table-name"
                  value={input.name}
                  placeholder="The usual crew"
                  maxLength={80}
                  required
                  errors={errors.name}
                  onChange={/* Return the derived value for the enclosing operation. */ (e) => update('name', e.target.value)}
                />
                <div className="form-field">
                  <label htmlFor="game-type">Game type</label>
                  <select id="game-type" value="holdem" disabled>
                    <option value="holdem">Texas Hold’em</option>
                  </select>
                </div>
                <div className="form-field">
                  <span className="field-label" id="privacy-label">
                    Privacy
                  </span>
                  <label>
                    <input type="checkbox" checked={privateTable} onChange={e => setPrivateTable(e.target.checked)} />
                    Private table — invite friends only
                  </label>
                  <p className="field-hint divider">
                    {privateTable ? 'Hidden from the public lobby. Invite friends after creating your table.' : 'Visible in the public lobby.'}
                  </p>
                </div>
                <fieldset className="seat-field">
                  <legend>Table size</legend>
                  <div className="seat-options">
                    {SEAT_OPTIONS.map(/* Convert this item into the value or UI element expected by the collection. */ (n) => (
                      <label className="seat-option" key={n}>
                        <input
                          type="radio"
                          name="capacity"
                          value={n}
                          checked={input.max_players === n}
                          onChange={/* Return the derived value for the enclosing operation. */ () => update('max_players', n)}
                        />
                        <span>{n} seats</span>
                      </label>
                    ))}
                  </div>
                  {errors.max_players && (
                    <p className="field-error">
                      {errors.max_players.join(' ')}
                    </p>
                  )}
                </fieldset>
                <div className="field-grid">
                  {(
                    [
                      ['buy_in', 'Starting buy-in'],
                      ['minimum_balance', 'Minimum balance'],
                      ['small_blind', 'Small blind'],
                      ['big_blind', 'Big blind'],
                    ] as const
                  ).map(/* Convert this item into the value or UI element expected by the collection. */ ([field, label]) => (
                    <FormField
                      key={field}
                      label={label}
                      id={field}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={
                        field === 'small_blind'
                          ? Math.floor(MAX_CHIPS / 2)
                          : MAX_CHIPS
                      }
                      readOnly={field === 'big_blind'}
                      hint={field === 'big_blind' ? 'Calculated automatically: twice the small blind.' : undefined}
                      step={1}
                      required
                      value={Number.isNaN(input[field]) ? '' : input[field]}
                      errors={errors[field]}
                      onChange={/* Return the derived value for the enclosing operation. */ (e) => update(field, e.target.valueAsNumber)}
                    />
                  ))}
                </div>
              </fieldset>
            </section>
            <section
              className="panel practice-panel"
              aria-labelledby="practice-title"
            >
              <h2 id="practice-title">Practice opponents</h2>
              <div className="option-row">
                <div className="form-field">
                  <label htmlFor="bot-count">Number of bots</label>
                  <select
                    id="bot-count"
                    value={input.bot_count}
                    disabled={pending || !!created}
                    onChange={event => update('bot_count', Number(event.target.value))}
                  >
                    {Array.from({ length: input.max_players }, (_, index) => index).map(count => (
                      <option key={count} value={count}>
                        {count === 0 ? 'No bots' : `${count} ${count === 1 ? 'bot' : 'bots'}`}
                      </option>
                    ))}
                  </select>
                  {errors.bot_count && <p className="field-error">{errors.bot_count.join(' ')}</p>}
                </div>
                <div className="form-field">
                  <label htmlFor="bot-difficulty">Bot difficulty</label>
                  <select
                    id="bot-difficulty"
                    value={input.bot_difficulty}
                    disabled={pending || !!created || input.bot_count === 0}
                    onChange={event => {
                      const difficulty = event.target.value
                      if (difficulty === 'easy' || difficulty === 'medium' || difficulty === 'hard') {
                        update('bot_difficulty', difficulty)
                      }
                    }}
                  >
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </select>
                  {errors.bot_difficulty && <p className="field-error">{errors.bot_difficulty.join(' ')}</p>}
                </div>
              </div>
              <p className="field-hint divider">
                Bot tables use practice chips that never affect your wallet and
                do not award XP or achievements. At least one seat stays open
                for a human player.
              </p>
            </section>
          </div>
          <aside className="configuration-summary">
            <section className="panel" aria-labelledby="public-title">
              <h2 id="public-title">{privateTable ? "Invite your crew" : "Open to everyone"}</h2>
              <p className="muted">
                {privateTable ? "Only you and invited friends can access this table." : "Other players can find this table in the public lobby."}
              </p>
              <dl className="summary-list">
                <div>
                  <dt>Visibility</dt>
                  <dd>{privateTable ? "Private" : "Public"}</dd>
                </div>
                <div>
                  <dt>Invitations</dt>
                  <dd>{privateTable ? "Host invites accepted friends" : "No invite needed"}</dd>
                </div>
                <div>
                  <dt>Players on creation</dt>
                  <dd>{input.bot_count} / {input.max_players}</dd>
                </div>
              </dl>
            </section>
            <section
              className="panel ready-panel"
              aria-labelledby="ready-title"
            >
              <h2 id="ready-title">Ready to host</h2>
              <h3>{input.name.trim() || 'Your new table'}</h3>
              <p className="muted">
                {privateTable ? "Private" : "Public"} · {input.max_players} seats · Texas Hold’em
                <br />
                {format(input.small_blind)} / {format(input.big_blind)} blinds ·
                {input.bot_count === 0
                  ? ' No bots'
                  : ` ${input.bot_count} ${input.bot_count === 1 ? 'bot' : 'bots'} · ${input.bot_difficulty}`}
              </p>
              <dl className="summary-list">
                <div>
                  <dt>Starting buy-in</dt>
                  <dd>{format(input.buy_in)}</dd>
                </div>
                <div>
                  <dt>Minimum balance</dt>
                  <dd>{format(input.minimum_balance)}</dd>
                </div>
              </dl>
              <div className="notice success-notice">
                <img src={check} alt="" />
                <div>
                  <strong>Virtual chips. Real company.</strong>
                  <p>
                    {input.bot_count > 0
                      ? 'Practice chips stay at the table and cannot be converted into wallet chips.'
                      : 'Table chips stay reserved at the table until you leave.'}
                  </p>
                </div>
              </div>
              <div ref={status} tabIndex={-1} className="submission-status">
                {message && (
                  <div className="error-notice notice" role="alert">
                    {message}
                    <button
                      type="button"
                      className="text-button"
                      onClick={refresh}
                    >
                      Refresh session
                    </button>
                  </div>
                )}
                {created && (
                  <div className="notice success-notice" role="status">
                    <div>
                      <strong>Table created!</strong>
                      <p>{created.name} is saved and ready for players.</p>
                      <Link to={`/tables/${created.id}`}>
                        View your table →
                      </Link>
                      <Link className="created-lobby-link" to="/lobby">
                        See it in the lobby →
                      </Link>
                    </div>
                  </div>
                )}
              </div>
              {created ? (
                <button
                  className="button primary full-width"
                  type="button"
                  onClick={reset}
                >
                  Create another table
                </button>
              ) : (
                <button
                  className="button primary full-width"
                  type="submit"
                  disabled={pending || loading || !context?.host}
                >
                  {pending ? 'Creating table…' : 'Create Table →'}
                </button>
              )}
              <Link
                className={`button quiet full-width ${pending ? 'disabled-link' : ''}`}
                aria-disabled={pending}
                to="/"
                onClick={/* Return the derived value for the enclosing operation. */ (e) => {
                  if (pending) e.preventDefault()
                }}
              >
                Cancel
              </Link>
            </section>
          </aside>
        </div>
      </form>
    </>
  )
}
