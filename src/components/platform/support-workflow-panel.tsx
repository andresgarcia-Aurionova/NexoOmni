'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { DestructiveRequestsPanel } from './destructive-requests-panel'
import { FULL_TENANT_ACCESS_READY } from '@/lib/platform/full-support-readiness'

type Lifecycle = 'review' | 'setup' | 'delivered'
type RequestStatus = 'pending' | 'approved' | 'rejected' | 'revoked'
type Workflow = {
  state: Lifecycle
  requests: { id: string; reason: string; status: RequestStatus; expires_at: string | null }[]
}
type SupportRequest = Workflow['requests'][number]

export function SupportWorkflowPanel({ accountId, onChanged }: { accountId: string; onChanged: () => void }) {
  const t = useTranslations('SupportWorkflow')
  const [workflow, setWorkflow] = useState<Workflow | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [fullData, setFullData] = useState<{ accountId: string; requests: SupportRequest[] } | null>(null)
  const [fullReason, setFullReason] = useState('')
  const [fullFailedAccount, setFullFailedAccount] = useState<string | null>(null)
  const fullRequests = fullData?.accountId === accountId ? fullData.requests : null
  const fullFailed = fullFailedAccount === accountId

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/platform/accounts/${accountId}/support-workflow`, { cache: 'no-store' })
      if (!response.ok) throw new Error(`Workflow load failed: ${response.status}`)
      setWorkflow(await response.json() as Workflow)
      setFailed(false)
      return true
    } catch (error) {
      console.error('[SupportWorkflowPanel] load failed:', error)
      setWorkflow(null)
      setFailed(true)
      return false
    }
  }, [accountId])

  useEffect(() => { void load() }, [load])

  const loadFull = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(`/api/platform/accounts/${accountId}/full-support-requests`, { cache: 'no-store', signal })
      if (!response.ok) throw new Error(`Full requests load failed: ${response.status}`)
      const body = await response.json() as { requests: SupportRequest[] }
      if (signal?.aborted) return false
      setFullData({ accountId, requests: body.requests })
      setFullFailedAccount(null)
      return true
    } catch (error) {
      if (signal?.aborted) return false
      console.error('[SupportWorkflowPanel] full requests load failed:', error)
      setFullFailedAccount(accountId)
      return false
    }
  }, [accountId])

  useEffect(() => {
    const controller = new AbortController()
    // loadFull updates state only after the network request settles.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (FULL_TENANT_ACCESS_READY && workflow?.state === 'delivered') void loadFull(controller.signal)
    return () => controller.abort()
  }, [loadFull, workflow?.state])

  async function requestFullAccess() {
    setBusy(true)
    try {
      const response = await fetch(`/api/platform/accounts/${accountId}/full-support-requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: fullReason }),
      })
      if (!response.ok) throw new Error(`Full request failed: ${response.status}`)
      setFullReason('')
      if (await loadFull()) toast.success(t('saved'))
      else toast.error(t('refreshError'))
    } catch (error) {
      console.error('[SupportWorkflowPanel] full request failed:', error)
      toast.error(t('error'))
    } finally {
      setBusy(false)
    }
  }

  async function submit(action: 'setup' | 'delivered' | 'request') {
    if (action !== 'request' && !window.confirm(t(action === 'setup' ? 'confirmSetup' : 'confirmDelivery'))) return
    setBusy(true)
    try {
      const response = await fetch(`/api/platform/accounts/${accountId}/support-workflow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'request' ? { action, reason } : { action }),
      })
      if (!response.ok) {
        const body = await response.json() as { error?: string }
        if (body.error === 'IDENTITY_OPERATION_PENDING') {
          toast.error(t('identityPending'))
          return
        }
      }
      if (!response.ok) throw new Error(`Workflow action failed: ${response.status}`)
      setReason('')
      onChanged()
      if (await load()) toast.success(t('saved'))
      else toast.error(t('refreshError'))
    } catch (error) {
      console.error('[SupportWorkflowPanel] action failed:', error)
      toast.error(t('error'))
    } finally {
      setBusy(false)
    }
  }

  if (failed) return <p role="alert" className="text-sm text-destructive">{t('error')} <Button variant="link" onClick={() => void load()}>{t('retry')}</Button></p>
  if (!workflow) return <p className="text-sm text-muted-foreground">{t('loading')}</p>

  return (
    <div className="space-y-3 rounded-md border p-3 text-sm">
      <p className="font-medium">{t('state')}: {t(`lifecycle.${workflow.state}`)}</p>
      <p className="text-muted-foreground">{t(FULL_TENANT_ACCESS_READY ? 'operatorHelpWithFull' : 'operatorHelp')}</p>
      {workflow.state === 'review' && <Button size="sm" variant="outline" disabled={busy} onClick={() => void submit('setup')}>{t('enableSetup')}</Button>}
      {workflow.state !== 'delivered' && <Button size="sm" variant="outline" disabled={busy} onClick={() => void submit('delivered')}>{t('deliver')}</Button>}
      {workflow.state === 'delivered' && (
        <div className="space-y-2">
          <Label htmlFor="support-request-reason">{t('reason')}</Label>
          <Input id="support-request-reason" maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
          <Button size="sm" disabled={busy || reason.trim().length < 3 || workflow.requests.some((item) => item.status === 'pending')} onClick={() => void submit('request')}>{t('requestAccess')}</Button>
        </div>
      )}
      {workflow.requests.map((item) => (
        <div key={item.id} className="rounded border p-2">
          <p>{item.reason} · {t(`status.${item.status}`)}</p>
          {item.expires_at && <p className="text-muted-foreground">{t('expires')}: {new Date(item.expires_at).toLocaleString()}</p>}
        </div>
      ))}
      {FULL_TENANT_ACCESS_READY && workflow.state === 'delivered' && (
        <div className="space-y-2 border-t pt-3">
          <p className="font-medium">{t('fullOperatorTitle')}</p>
          <p className="text-muted-foreground">{t('fullOperatorHelp')}</p>
          {fullFailed ? <p role="alert">{t('error')} <Button variant="link" onClick={() => void loadFull()}>{t('retry')}</Button></p> : !fullRequests ? <p>{t('loading')}</p> : <>
            <Label htmlFor="full-support-reason">{t('reason')}</Label>
            <Input id="full-support-reason" maxLength={300} value={fullReason} onChange={(event) => setFullReason(event.target.value)} />
            <Button size="sm" disabled={busy || fullReason.trim().length < 3 || fullRequests.some((item) => item.status === 'pending')} onClick={() => void requestFullAccess()}>{t('fullRequestAccess')}</Button>
            {fullRequests.map((item) => (
              <div key={item.id} className="rounded border p-2">
                <p>{item.reason} · {t(`status.${item.status}`)}</p>
                {item.expires_at && <p className="text-muted-foreground">{t('expires')}: {new Date(item.expires_at).toLocaleString()}</p>}
              </div>
            ))}
          </>}
        </div>
      )}
      {workflow.state === 'delivered' && <DestructiveRequestsPanel accountId={accountId} />}
    </div>
  )
}
