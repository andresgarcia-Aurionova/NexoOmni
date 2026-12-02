'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

type MemberRole = 'admin' | 'supervisor' | 'agent' | 'viewer'

export function OwnerMemberProvision({ onCreated }: { onCreated: () => void }) {
  const t = useTranslations('OwnerMemberProvision')
  const roles = useTranslations('Settings.roles')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<MemberRole>('agent')
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      const response = await fetch('/api/account/members/provision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ full_name: name, email: email.trim(), role }),
      })
      if (response.ok) {
        setName('')
        setEmail('')
        toast.success(t('success'))
        onCreated()
        return
      }
      const body = await response.json() as { code?: string }
      if (body.code === 'ACCOUNT_NOT_DELIVERED') toast.error(t('notDelivered'))
      else if (body.code === 'EMAIL_EXISTS') toast.error(t('emailExists'))
      else if (body.code === 'INVALID_MEMBER') toast.error(t('invalid'))
      else if (body.code === 'PROVISION_REJECTED') toast.error(t('rejected'))
      else {
        setUncertain(true)
        onCreated()
        toast.error(t('uncertain'))
      }
    } catch (error) {
      console.error('[OwnerMemberProvision] request failed:', error)
      setUncertain(true)
      onCreated()
      toast.error(t('uncertain'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle>{t('title')}</CardTitle><p className="text-sm text-muted-foreground">{t('help')}</p></CardHeader>
      <CardContent>
        {uncertain ? <p role="alert" className="text-sm text-destructive">{t('uncertain')}</p> : (
          <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor="owner-member-name">{t('name')}</Label><Input id="owner-member-name" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor="owner-member-email">{t('email')}</Label><Input id="owner-member-email" required type="email" maxLength={320} value={email} onChange={(event) => setEmail(event.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor="owner-member-role">{t('role')}</Label><Select value={role} onValueChange={(value) => {
              if (value === 'admin' || value === 'supervisor' || value === 'agent' || value === 'viewer') setRole(value)
            }}><SelectTrigger id="owner-member-role"><SelectValue /></SelectTrigger><SelectContent>
              {(['admin', 'supervisor', 'agent', 'viewer'] as const).map((value) => <SelectItem key={value} value={value}>{roles(value)}</SelectItem>)}
            </SelectContent></Select></div>
            <div className="flex items-end"><Button type="submit" disabled={busy}>{t('create')}</Button></div>
          </form>
        )}
      </CardContent>
    </Card>
  )
}
