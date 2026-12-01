import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { DisclaimerDialog } from '../disclaimer/Disclaimer'
import { useProfile } from '../profile/context'
import { changeSeat, getSeat } from './api'

export function useTableJoin({ replace = false } = {}) {
  const navigate = useNavigate()
  const { accountId, refresh: refreshProfile, syncWallet } = useProfile()
  const [joiningTableId, setJoiningTableId] = useState<number | null>(null)
  const [joinError, setJoinError] = useState<{
    tableId: number
    message: string
    otherTableId?: number
  } | null>(null)
  const [consent, setConsent] = useState<{ tableId: number; token: string } | null>(null)
  const joining = useRef(false)
  const mounted = useRef(false)
  const consentRequest = useRef<typeof consent>(null)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  function requireConsent(tableId: number, token: string) {
    const request = { tableId, token }
    consentRequest.current = request
    setConsent(request)
  }

  function closeConsent() {
    consentRequest.current = null
    setConsent(null)
  }

  async function join(tableId: number) {
    if (joining.current || consentRequest.current) return
    joining.current = true
    setJoiningTableId(tableId)
    setJoinError(null)
    let token = ''
    let openingGame = false
    try {
      let status = await getSeat(tableId)
      if (!mounted.current) return
      if (!status.seat) {
        if (status.other_table_id !== null) {
          setJoinError({
            tableId,
            message: 'You already have a seat at another table.',
            otherTableId: status.other_table_id,
          })
          return
        }
        token = status.csrf_token
        if (!status.disclaimer_accepted) {
          requireConsent(tableId, token)
          return
        }
        status = await changeSeat(tableId, 'POST', token)
      }
      const viewerId = status.viewer_id ?? accountId
      if (syncWallet && viewerId != null) syncWallet(viewerId, status.chip_balance)
      else refreshProfile()
      if (mounted.current) {
        void navigate(`/tables/${tableId}/play`, { replace })
        openingGame = true
      }
    } catch (reason) {
      if (!mounted.current) return
      if (token && reason instanceof ApiError && reason.body.code === 'disclaimer_required') {
        requireConsent(tableId, token)
      } else {
        setJoinError({
          tableId,
          message: reason instanceof Error ? reason.message : 'We could not join this table.',
        })
      }
    } finally {
      joining.current = false
      if (mounted.current && !openingGame) setJoiningTableId(null)
    }
  }

  const disclaimer = consent && (
    <DisclaimerDialog
      csrfToken={consent.token}
      onClose={closeConsent}
      onAccepted={session => {
        if (!mounted.current || consentRequest.current !== consent) return
        closeConsent()
        if (session.state === 'registered' && session.disclaimer_accepted) void join(consent.tableId)
        else setJoinError({ tableId: consent.tableId, message: 'Sign in again to join this table.' })
      }}
    />
  )

  return { join, joiningTableId, joinError, disclaimer }
}
