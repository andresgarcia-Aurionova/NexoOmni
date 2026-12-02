'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

type Action = 'wipe_data' | 'delete_account' | 'delete_contact'
type RequestItem = {
  id: string
  action: Action
  target_contact_id: string | null
  reason: string
  status: 'pending' | 'approved' | 'rejected' | 'revoked' | 'consumed'
  expires_at: string | null
}

function approvalExpired(expiresAt: string | null) {
  return !expiresAt || new Date(expiresAt).getTime() <= Date.now()
}

async function fetchRequests(accountId: string): Promise<RequestItem[]> {
  const response = await fetch(`/api/platform/accounts/${accountId}/destructive-requests`, { cache: 'no-store' })
  if (!response.ok) throw new Error(`Load failed: ${response.status}`)
  const body = await response.json() as { requests: RequestItem[] }
  return body.requests
}

export function DestructiveRequestsPanel({ accountId }: { accountId: string }) {
  const t = useTranslations('DestructiveRequests')
  const [requests, setRequests] = useState<RequestItem[] | null>(null)
  const [action, setAction] = useState<Action>('wipe_data')
  const [reason, setReason] = useState('')
  const [contactId, setContactId] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [authCleanupFailed, setAuthCleanupFailed] = useState(false)

  const load = useCallback(async () => {
    try {
      setRequests(await fetchRequests(accountId))
      setFailed(false)
      return true
    } catch (error) {
      console.error('[PlatformDestructiveRequests] load failed:', error)
      setRequests(null)
      setFailed(true)
      return false
    }
  }, [accountId])
  useEffect(() => {
    let active = true
    void fetchRequests(accountId).then((items) => {
      if (active) { setRequests(items); setFailed(false) }
    }, (error) => {
      console.error('[PlatformDestructiveRequests] load failed:', error)
      if (active) { setRequests(null); setFailed(true) }
    })
    return () => { active = false }
  }, [accountId])

  async function submit() {
    setBusy(true)
    try {
      const response = await fetch(`/api/platform/accounts/${accountId}/destructive-requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'delete_contact' ? { action, reason, target_contact_id: contactId.trim() } : { action, reason }),
      })
      if (!response.ok) throw new Error(`Request failed: ${response.status}`)
      setReason('')
      setContactId('')
      if (await load()) toast.success(t('saved'))
      else toast.error(t('refreshError'))
    } catch (error) {
      console.error('[PlatformDestructiveRequests] request failed:', error)
      toast.error(t('error'))
    } finally {
      setBusy(false)
    }
  }

  async function execute(item: RequestItem) {
    if (approvalExpired(item.expires_at)) {
      toast.error(t('approvalExpired'))
      await load()
      return
    }
    if (!window.confirm(t('confirmExecute', { action: t(`actions.${item.action}`) }))) return
    const approval = encodeURIComponent(item.id)
    const base = `/api/platform/accounts/${accountId}`
    const url = item.action === 'wipe_data' ? `${base}/wipe-data?approval=${approval}`
      : item.action === 'delete_account' ? `${base}?approval=${approval}`
        : `${base}/contacts/${encodeURIComponent(item.target_contact_id ?? '')}?approval=${approval}`
    setBusy(true)
    try {
      const response = await fetch(url, { method: item.action === 'wipe_data' ? 'POST' : 'DELETE' })
      if (!response.ok) {
        const body = await response.json() as { code?: string }
        if (body.code === 'AUTH_CLEANUP_FAILED') {
          setAuthCleanupFailed(true)
          return
        }
        throw new Error(`Execution failed: ${response.status}`)
      }
      toast.success(t('executed'))
      if (item.action === 'delete_account') window.location.reload()
      else if (!(await load())) toast.error(t('refreshError'))
    } catch (error) {
      console.error('[PlatformDestructiveRequests] execution failed:', error)
      toast.error(t('executionUncertain'))
      await load()
    } finally {
      setBusy(false)
    }
  }

  if (authCleanupFailed) return <p role="alert" className="text-sm text-destructive">{t('authCleanupFailed')}</p>

  return (
    <div className="space-y-3 rounded-md border p-3 text-sm">
      <p className="font-semibold">{t('operatorTitle')}</p>
      <p className="text-muted-foreground">{t('operatorHelp')}</p>
      <Label>{t('operation')}</Label>
      <Select value={action} onValueChange={(value) => {
        if (value === 'wipe_data' || value === 'delete_account' || value === 'delete_contact') setAction(value)
      }}>
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="wipe_data">{t('actions.wipe_data')}</SelectItem>
          <SelectItem value="delete_contact">{t('actions.delete_contact')}</SelectItem>
          <SelectItem value="delete_account">{t('actions.delete_account')}</SelectItem>
        </SelectContent>
      </Select>
      <p>{t(`details.${action}`)}</p>
      {action === 'delete_contact' && <>
        <Label htmlFor="destructive-contact-id">{t('contactId')}</Label>
        <Input id="destructive-contact-id" value={contactId} onChange={(event) => setContactId(event.target.value)} />
      </>}
      <Label htmlFor="destructive-reason">{t('reason')}</Label>
      <Input id="destructive-reason" maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
      <Button size="sm" disabled={busy || reason.trim().length < 3 || (action === 'delete_contact' && !contactId.trim())} onClick={() => void submit()}>{t('request')}</Button>
      {failed ? <p role="alert">{t('error')} <Button variant="link" onClick={() => void load()}>{t('retry')}</Button></p> : !requests ? <p>{t('loading')}</p> : requests.length === 0 ? <p>{t('empty')}</p> : requests.map((item) => (
        <div key={item.id} className="space-y-1 rounded border p-2">
          <p>{t(`actions.${item.action}`)} · {t(`status.${item.status}`)}</p>
          <p>{t('reason')}: {item.reason}</p>
          {item.target_contact_id && <p>{t('contactId')}: {item.target_contact_id}</p>}
          {item.expires_at && <p>{t('expires')}: {new Date(item.expires_at).toLocaleString()}</p>}
          {item.status === 'approved' && <Button variant="destructive" size="sm" disabled={busy} onClick={() => void execute(item)}>{t('execute')}</Button>}
        </div>
      ))}
    </div>
  )
}
