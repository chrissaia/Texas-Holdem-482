import { useEffect, useState } from 'react'
import { ApiError, request } from '../../api/client'

type AdStats = {
  id: number; title: string; active: boolean;
  unique_viewers: number; completed_views: number; chips_awarded: number
}

export function AdAnalytics() {
  const [ads, setAds] = useState<AdStats[] | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    request<{ ads: AdStats[] }>('/api/profile/ads/manage/stats/', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setAds(result.ads) })
      .catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof ApiError && cause.status === 403
          ? 'Ad analytics requires an authorized staff account.' : 'Could not load ad analytics.')
      })
    return () => controller.abort()
  }, [attempt])

  function refresh() {
    setAds(null)
    setError('')
    setAttempt(value => value + 1)
  }

  return <section className="panel" aria-labelledby="ad-analytics-heading">
    <header className="ad-manager-heading">
      <div>
        <h2 id="ad-analytics-heading">Ad analytics</h2>
        <p className="field-hint">All-time reward claims and chips earned per ad.</p>
      </div>
      <button className="button" disabled={!ads && !error} onClick={refresh}>Refresh stats</button>
    </header>
    {error ? <p role="alert" className="notice error-notice">{error}</p>
      : !ads ? <p role="status">Loading ad analytics…</p>
        : !ads.length ? <p className="field-hint">No ads yet.</p>
          : <div className="ad-stats-scroll">
            <table className="ad-stats-table" aria-label="All-time ad reward statistics">
              <thead><tr>
                <th scope="col">Ad</th>
                <th scope="col">Status</th>
                <th scope="col">Unique viewers</th>
                <th scope="col">Reward claims</th>
                <th scope="col">Chips awarded</th>
              </tr></thead>
              <tbody>{ads.map(ad => <tr key={ad.id}>
                <th scope="row">{ad.title}</th>
                <td>{ad.active ? 'Active' : 'Inactive'}</td>
                <td>{ad.unique_viewers.toLocaleString()}</td>
                <td>{ad.completed_views.toLocaleString()}</td>
                <td>{ad.chips_awarded.toLocaleString()}</td>
              </tr>)}</tbody>
            </table>
          </div>}
  </section>
}
