import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useProfile } from '../profile/context'
import type { CashOutResponse, CashOutResult } from './types'

/** Update the existing profile cache and carry the confirmed receipt to the lobby. */
export function useCashOut() {
  const [result, setResult] = useState<CashOutResponse | null>(null)
  const handled = useRef(false)
  const navigate = useNavigate()
  const { accountId, refresh, syncWallet } = useProfile()

  useEffect(() => {
    if (!result || handled.current) return
    // Older backends omit the viewer ID from this authenticated response.
    const viewerId = result.viewer_id ?? accountId
    if (viewerId == null) return
    const cashOut: CashOutResult = { ...result, viewer_id: viewerId }
    handled.current = true
    if (syncWallet) syncWallet(viewerId, cashOut.chip_balance)
    else refresh()
    void navigate('/lobby', { replace: true, state: { cashOut } })
  }, [accountId, result, navigate, refresh, syncWallet])

  return setResult
}
