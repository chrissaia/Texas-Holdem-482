import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useProfile } from '../profile/context'
import type { CashOutResult } from './types'

/** Update the existing profile cache and carry the confirmed receipt to the lobby. */
export function useCashOut() {
  const [result, setResult] = useState<CashOutResult | null>(null)
  const handled = useRef(false)
  const navigate = useNavigate()
  const { profile, refresh, update } = useProfile()

  useEffect(() => {
    if (!result || handled.current) return
    handled.current = true
    if (profile?.id === result.viewer_id) update({ ...profile, chip_balance: result.chip_balance })
    refresh()
    void navigate('/lobby', { replace: true, state: { cashOut: result } })
  }, [result, navigate, profile, refresh, update])

  return setResult
}
