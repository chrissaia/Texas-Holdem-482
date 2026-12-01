import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useProfile } from '../profile/context'
import type { CashOutResult } from './types'

/** Update the existing profile cache and carry the confirmed receipt to the lobby. */
export function useCashOut() {
  const [result, setResult] = useState<CashOutResult | null>(null)
  const handled = useRef(false)
  const navigate = useNavigate()
  const { refresh, syncWallet } = useProfile()

  useEffect(() => {
    if (!result || handled.current) return
    handled.current = true
    if (syncWallet) syncWallet(result.viewer_id, result.chip_balance)
    else refresh()
    void navigate('/lobby', { replace: true, state: { cashOut: result } })
  }, [result, navigate, refresh, syncWallet])

  return setResult
}
