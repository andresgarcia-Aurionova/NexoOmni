'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { FULL_TENANT_ACCESS_READY } from '@/lib/platform/full-support-readiness'

type RequestStatus = 'pending' | 'approved' | 'rejected' | 'revoked'
type SupportRequest = {
  id: string
  operator_user_id: string
  operator: { full_name: string | null; email: string | null } | null
  reason: string
  status: RequestStatus
  expires_at: string | null
}

function validFutureTime(time: number) {
  return Number.isFinite(time) && time > Date.now()
}

export function SupportRequestsPanel({ scope = 'summary' }: { scope?: 'summary' | 'full' }) {
  const t = useTranslations('SupportWorkflow')
  const isFull = scope === 'full'
  const endpoint = isFull ? '/api/account/full-support-requests' : '/api/account/support-requests'
  const [requests, setRequests] = useState<SupportRequest[] | null>(null)
  const [expiration, setExpiration] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    try {
      const response = await fetch(endpoint, { cache: 'no-store' })
      if (!response.ok) throw new Error(`Requests load failed: ${response.status}`)
      const body = await response.json() as { requests: SupportRequest[] }
      setRequests(body.requests)
      setFailed(false)
      return true
    } catch (error) {
      console.error('[SupportRequestsPanel] load failed:', error)
      setRequests(null)
      setFailed(true)
      return false
    }
  }, [endpoint])
  useEffect(() => { void load() }, [load])

  async function decide(id: string, action: 'approve' | 'reject' | 'revoke') {
    const time = new Date(expiration[id] ?? '').getTime()
    if (action === 'approve' && !validFutureTime(time)) {
      toast.error(t('invalidExpiration'))
      return
    }
    if (!window.confirm(t(action === 'approve' ? (isFull ? 'confirmApproveFull' : 'confirmApprove') : action === 'reject' ? 'confirmReject' : 'confirmRevoke'))) return
    setBusy(id)
    try {
      const response = await fetch(`${endpoint}/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'approve' ? { action, expires_at: new Date(time).toISOString() } : { action }),
      })
      if (!response.ok) throw new Error(`Decision failed: ${response.status}`)
      if (await load()) toast.success(t('saved'))
      else toast.error(t('refreshError'))
    } catch (error) {
      console.error('[SupportRequestsPanel] decision failed:', error)
      toast.error(t('error'))
    } finally {
      setBusy(null)
    }
  }

  if (isFull && !FULL_TENANT_ACCESS_READY && !failed && (!requests || requests.length === 0)) return null

  return (
    <Card>
      <CardHeader><CardTitle>{t(isFull ? 'fullCustomerTitle' : 'customerTitle')}</CardTitle><p className="text-sm text-muted-foreground">{t(isFull ? (FULL_TENANT_ACCESS_READY ? 'fullCustomerHelp' : 'fullCustomerDisabled') : 'customerHelp')}</p></CardHeader>
      <CardContent className="space-y-3">
        {failed ? <p role="alert">{t('error')} <Button variant="link" onClick={() => void load()}>{t('retry')}</Button></p> : !requests ? <p>{t('loading')}</p> : requests.length === 0 ? <p>{t('empty')}</p> : requests.map((item) => (
          <div key={item.id} className="space-y-2 rounded-md border p-3 text-sm">
            <p>{t('operator')}: {item.operator?.full_name || item.operator?.email || item.operator_user_id}{item.operator?.full_name && item.operator.email ? ` (${item.operator.email})` : ''}</p>
            <p>{t('reason')}: {item.reason}</p>
            <p>{t('state')}: {t(`status.${item.status}`)}</p>
            {item.expires_at && <p>{t('expires')}: {new Date(item.expires_at).toLocaleString()}</p>}
            {item.status === 'pending' && (!isFull || FULL_TENANT_ACCESS_READY) && <>
              <Label htmlFor={`expiration-${item.id}`}>{t('expirationInput')}</Label>
              <Input id={`expiration-${item.id}`} type="datetime-local" value={expiration[item.id] ?? ''} onChange={(event) => setExpiration((current) => ({ ...current, [item.id]: event.target.value }))} />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={busy !== null} onClick={() => void decide(item.id, 'approve')}>{t('approve')}</Button>
                <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void decide(item.id, 'reject')}>{t('reject')}</Button>
              </div>
            </>}
            {item.status === 'approved' && <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void decide(item.id, 'revoke')}>{t('revoke')}</Button>}
          </div>
        ))}
      </CardContent>
    </Card>
  )
}
