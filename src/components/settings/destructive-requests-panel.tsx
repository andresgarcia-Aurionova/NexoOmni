'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

type DestructiveRequest = {
  id: string
  action: 'wipe_data' | 'delete_account' | 'delete_contact'
  target_contact_id: string | null
  operator_user_id: string
  operator: { full_name: string | null; email: string | null } | null
  contact: { name: string | null; phone: string; deleted_at: string | null } | null
  target_contact_snapshot: { name: string | null; phone: string; deleted_at: string } | null
  reason: string
  status: 'pending' | 'approved' | 'rejected' | 'revoked' | 'consumed'
  expires_at: string | null
}

function validFutureTime(time: number) {
  return Number.isFinite(time) && time > Date.now()
}

function contactMatches(item: DestructiveRequest) {
  const saved = item.target_contact_snapshot
  const current = item.contact
  return Boolean(saved && current?.deleted_at &&
    saved.name === current.name && saved.phone === current.phone &&
    Date.parse(saved.deleted_at) === Date.parse(current.deleted_at))
}

async function fetchRequests(): Promise<DestructiveRequest[]> {
  const response = await fetch('/api/account/destructive-requests', { cache: 'no-store' })
  if (!response.ok) throw new Error(`Load failed: ${response.status}`)
  const body = await response.json() as { requests: DestructiveRequest[] }
  return body.requests
}

export function DestructiveRequestsPanel() {
  const t = useTranslations('DestructiveRequests')
  const [requests, setRequests] = useState<DestructiveRequest[] | null>(null)
  const [expiration, setExpiration] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    try {
      setRequests(await fetchRequests())
      setFailed(false)
      return true
    } catch (error) {
      console.error('[DestructiveRequestsPanel] load failed:', error)
      setRequests(null)
      setFailed(true)
      return false
    }
  }, [])
  useEffect(() => {
    let active = true
    void fetchRequests().then((items) => {
      if (active) { setRequests(items); setFailed(false) }
    }, (error) => {
      console.error('[DestructiveRequestsPanel] load failed:', error)
      if (active) { setRequests(null); setFailed(true) }
    })
    return () => { active = false }
  }, [])

  async function decide(item: DestructiveRequest, action: 'approve' | 'reject' | 'revoke') {
    const time = new Date(expiration[item.id] ?? '').getTime()
    if (action === 'approve' && !validFutureTime(time)) {
      toast.error(t('invalidExpiration'))
      return
    }
    if (!window.confirm(t(action === 'approve' ? 'confirmApprove' : action === 'reject' ? 'confirmReject' : 'confirmRevoke', {
      action: t(`actions.${item.action}`),
    }))) return
    setBusy(item.id)
    try {
      const response = await fetch(`/api/account/destructive-requests/${item.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'approve' ? { action, expires_at: new Date(time).toISOString() } : { action }),
      })
      if (response.status === 409) {
        toast.error(await load() ? t('decisionConflict') : t('refreshError'))
        return
      }
      if (!response.ok) throw new Error(`Decision failed: ${response.status}`)
      if (await load()) toast.success(t('saved'))
      else toast.error(t('refreshError'))
    } catch (error) {
      console.error('[DestructiveRequestsPanel] decision failed:', error)
      toast.error(t('error'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle>{t('ownerTitle')}</CardTitle><p className="text-sm text-muted-foreground">{t('ownerHelp')}</p></CardHeader>
      <CardContent className="space-y-3">
        {failed ? <p role="alert">{t('error')} <Button variant="link" onClick={() => void load()}>{t('retry')}</Button></p> : !requests ? <p>{t('loading')}</p> : requests.length === 0 ? <p>{t('empty')}</p> : requests.map((item) => (
          <div key={item.id} className="space-y-2 rounded-md border p-3 text-sm">
            <p className="font-semibold">{t(`actions.${item.action}`)}</p>
            <p>{t(`details.${item.action}`)}</p>
            <p>{t('operator')}: {item.operator?.full_name || item.operator?.email || item.operator_user_id}{item.operator?.full_name && item.operator.email ? ` (${item.operator.email})` : ''}</p>
            {!item.operator?.email && <p role="alert">{t('operatorUnavailable')}</p>}
            <p>{t('reason')}: {item.reason}</p>
            {item.target_contact_id && <p>{t('contact')}: {item.target_contact_snapshot ? `${item.target_contact_snapshot.name || item.target_contact_snapshot.phone} (${item.target_contact_snapshot.phone})` : t('contactUnavailable')} · {item.target_contact_id}</p>}
            {item.action === 'delete_contact' && item.status === 'pending' && !contactMatches(item) && <p role="alert">{t('contactChanged')}</p>}
            <p>{t('statusLabel')}: {t(`status.${item.status}`)}</p>
            {item.expires_at && <p>{t('expires')}: {new Date(item.expires_at).toLocaleString()}</p>}
            {item.status === 'pending' && <>
              <Label htmlFor={`destructive-expiration-${item.id}`}>{t('expirationInput')}</Label>
              <Input id={`destructive-expiration-${item.id}`} type="datetime-local" value={expiration[item.id] ?? ''} onChange={(event) => setExpiration((current) => ({ ...current, [item.id]: event.target.value }))} />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={busy !== null || !item.operator?.email || (item.action === 'delete_contact' && !contactMatches(item))} onClick={() => void decide(item, 'approve')}>{t('approve')}</Button>
                <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void decide(item, 'reject')}>{t('reject')}</Button>
              </div>
            </>}
            {item.status === 'approved' && <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void decide(item, 'revoke')}>{t('revoke')}</Button>}
          </div>
        ))}
      </CardContent>
    </Card>
  )
}
