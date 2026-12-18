/** Hosted and invited private tables, kept separate from public lobby results (S27). */
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { request } from '../../api/client'
import { useProfile } from '../profile/context'
import { TABLE_LIST_POLL_MS } from './api'
import { LobbyTableList } from './LobbyTableList'
import type { PokerTable } from './types'
import { useTableJoin } from './useTableJoin'

/** Fetch private entries only after registered identity has been established. */
export function PrivateTablesPage() {
  const { registered, loading } = useProfile()
  const joining = useTableJoin()
  const [tables, setTables] = useState<PokerTable[] | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!registered || loading) return
    let active = true
    let timer: number | undefined
    const load = async () => {
      try {
        const { results } = await request<{ results: PokerTable[] }>('/api/tables/private/')
        if (!active) return
        setTables(results)
        setError('')
      } catch {
        if (active) setError('We could not load your private tables.')
      } finally {
        if (active) timer = window.setTimeout(load, TABLE_LIST_POLL_MS)
      }
    }
    void load()
    return () => { active = false; window.clearTimeout(timer) }
  }, [registered, loading, attempt])
  return (
    <section className="panel lobby-browser" aria-labelledby="private-games-title">
      <div className="lobby-private-heading">
        <div>
          <h2 id="private-games-title">Private tables</h2>
          <p className="muted">Tables you host or have been invited to.</p>
        </div>
        {registered && <button className="text-button" type="button" disabled={!error && !tables}
          onClick={() => { setError(''); setTables(null); setAttempt(n => n + 1) }}>Refresh private tables</button>}
      </div>
      {loading ? <p role="status">Checking your account…</p>
        : !registered ? <p><Link to="/login">Sign in</Link> to see your private tables and invitations.</p>
        : error ? <p role="alert">{error}</p>
        : !tables ? <p role="status">Loading private tables…</p>
        : tables.length ? <LobbyTableList tables={tables} label="Private games" joining={joining} />
        : <p role="status">No private tables or invitations yet.</p>}
      {joining.disclaimer}
    </section>
  )
}
