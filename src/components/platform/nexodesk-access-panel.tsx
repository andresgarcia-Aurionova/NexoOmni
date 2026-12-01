'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const accessSchema = z.object({ enabled: z.boolean(), version: z.number().int().min(0) })
type Access = z.infer<typeof accessSchema>

export function NexodeskAccessPanel({ accounts }: { accounts: { id: string; name: string }[] }) {
  const t = useTranslations('Nexodesk')
  const [accountId, setAccountId] = useState('')
  const [access, setAccess] = useState<Access | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!accountId) return
    const controller = new AbortController()
    void fetch(`/api/platform/accounts/${accountId}/nexodesk`, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('access_load_failed')
        return accessSchema.parse(await response.json())
      })
      .then((value) => { if (!controller.signal.aborted) { setAccess(value); setError('') } })
      .catch(() => { if (!controller.signal.aborted) { setAccess(null); setError(t('loadError')) } })
    return () => controller.abort()
  }, [accountId, revision, t])

  async function toggle() {
    if (!access || !accountId) return
    if (!window.confirm(t(access.enabled ? 'confirmDisable' : 'confirmEnable'))) return
    setSaving(true)
    try {
      const response = await fetch(`/api/platform/accounts/${accountId}/nexodesk`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !access.enabled, version: access.version }),
      })
      if (!response.ok) throw new Error(response.status === 409 ? t('conflict') : t('saveError'))
      setAccess(accessSchema.parse(await response.json()))
      toast.success(t('saved'))
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : t('saveError'))
      setAccess(null)
      setRevision((value) => value + 1)
    } finally { setSaving(false) }
  }

  return <Card>
    <CardHeader><CardTitle>{t('title')}</CardTitle><CardDescription>{t('help')}</CardDescription></CardHeader>
    <CardContent className="space-y-4">
      <Select value={accountId} disabled={saving} onValueChange={(id) => { setAccountId(id ?? ''); setAccess(null); setError('') }}>
        <SelectTrigger aria-label={t('account')}><SelectValue placeholder={t('account')} /></SelectTrigger>
        <SelectContent>{accounts.map((account) => <SelectItem key={account.id} value={account.id}>{account.name}</SelectItem>)}</SelectContent>
      </Select>
      {error ? <div role="alert" className="text-sm text-destructive">{error} <Button variant="outline" onClick={() => setRevision((value) => value + 1)}>{t('retry')}</Button></div> : null}
      {accountId && !access && !error ? <p role="status">{t('loading')}</p> : null}
      {access ? <div className="flex items-center justify-between gap-4">
        <p className="text-sm">{t(access.enabled ? 'enabled' : 'disabled')}</p>
        <Button type="button" variant={access.enabled ? 'outline' : 'default'} disabled={saving} onClick={() => void toggle()}>
          {t(saving ? 'saving' : access.enabled ? 'disable' : 'enable')}
        </Button>
      </div> : null}
    </CardContent>
  </Card>
}
