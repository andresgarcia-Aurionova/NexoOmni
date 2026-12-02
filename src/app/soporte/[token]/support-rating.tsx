'use client'

import { useState } from 'react'
import { CheckCircle2, Loader2, Star } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

const LABELS = ['', 'Muy insatisfecho', 'Insatisfecho', 'Regular', 'Satisfecho', 'Muy satisfecho']

export function SupportRating({ token, initial }: { token: string; initial: number | null }) {
  const [score, setScore] = useState(0)
  const [hover, setHover] = useState(0)
  const [comment, setComment] = useState('')
  const [saved, setSaved] = useState<number | null>(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (saved) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100">
        <CheckCircle2 className="size-5 shrink-0" aria-hidden />
        <span>Gracias por tu calificación: {saved} de 5. Tu opinión nos ayuda a mejorar.</span>
      </div>
    )
  }

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      const response = await fetch('/api/soporte/rate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, score, comment: comment.trim() || undefined }),
      })
      const body = await response.json().catch(() => null) as { error?: string } | null
      if (!response.ok) throw new Error(body?.error ?? 'No pudimos guardar tu calificación.')
      setSaved(score)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No pudimos guardar tu calificación.')
    } finally {
      setBusy(false)
    }
  }

  const shown = hover || score
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1" role="radiogroup" aria-label="Calificación de 1 a 5">
        {[1, 2, 3, 4, 5].map((value) => (
          <button key={value} type="button" role="radio" aria-checked={score === value} aria-label={`${value} de 5: ${LABELS[value]}`}
            className="rounded-md p-1 transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onMouseEnter={() => setHover(value)} onMouseLeave={() => setHover(0)} onClick={() => setScore(value)}>
            <Star className={`size-8 ${value <= shown ? 'fill-amber-400 text-amber-400' : 'text-muted-foreground/40'}`} aria-hidden />
          </button>
        ))}
        <span className="ml-3 text-sm text-muted-foreground">{shown ? LABELS[shown] : 'Elige de 1 a 5 estrellas'}</span>
      </div>
      <Textarea value={comment} onChange={(event) => setComment(event.target.value)} maxLength={1000} rows={3}
        placeholder="¿Algo que quieras contarnos? (opcional)" />
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
      <Button onClick={submit} disabled={!score || busy}>
        {busy ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
        Enviar calificación
      </Button>
    </div>
  )
}
