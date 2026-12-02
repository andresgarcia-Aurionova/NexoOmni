import { headers } from 'next/headers'
import { BookOpen, CheckCircle2, Clock3, Search, UserRound } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { callNexodeskPortal, PORTAL_TOKEN, type PortalArticle, type PortalView } from '@/lib/nexodesk/portal'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import { SupportRating } from './support-rating'

export const dynamic = 'force-dynamic'

const STATUS_TONE: Record<string, string> = {
  new: 'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-100',
  open: 'bg-indigo-100 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-100',
  pending: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100',
  solved: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100',
}

const dateTime = (value: string) => new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Mexico_City',
}).format(new Date(value))

function Unavailable({ title, detail }: { title: string; detail: string }) {
  return (
    <Card className="mx-auto max-w-lg">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{detail}</CardDescription>
      </CardHeader>
    </Card>
  )
}

function Articles({ articles, query }: { articles: PortalArticle[]; query: string }) {
  if (!articles.length) {
    return <p className="text-sm text-muted-foreground">{query ? 'No encontramos artículos con esa búsqueda.' : 'Aún no hay artículos publicados.'}</p>
  }
  return (
    <div className="space-y-2">
      {articles.map((article) => (
        <details key={article.id} className="group rounded-xl border bg-background p-4 open:shadow-sm">
          <summary className="cursor-pointer list-none font-medium marker:hidden">
            {article.title}
            {article.summary ? <span className="mt-1 block text-sm font-normal text-muted-foreground">{article.summary}</span> : null}
          </summary>
          <p className="mt-3 whitespace-pre-line text-sm leading-relaxed">{article.body}</p>
        </details>
      ))}
    </div>
  )
}

export default async function SupportPortalPage({ params, searchParams }: {
  params: Promise<{ token: string }>
  searchParams: Promise<{ q?: string | string[] }>
}) {
  const { token } = await params
  const raw = (await searchParams).q
  const query = (Array.isArray(raw) ? raw[0] : raw ?? '').trim().slice(0, 100)
  if (!PORTAL_TOKEN.test(token)) return <Unavailable title="Enlace no válido" detail="Revisa que el enlace esté completo o solicita uno nuevo a nuestro equipo de soporte." />
  const requestHeaders = await headers()
  const ip = requestHeaders.get('x-forwarded-for')?.split(',')[0].trim() || requestHeaders.get('x-real-ip')?.trim() || 'unknown'
  if (!checkRateLimit(`soporte:view:${ip}`, RATE_LIMITS.invitationPeek).success) {
    return <Unavailable title="Demasiadas consultas" detail="Espera un minuto y vuelve a intentarlo." />
  }

  let view: Awaited<ReturnType<typeof callNexodeskPortal<PortalView>>>
  let searched: PortalArticle[] | null = null
  try {
    view = await callNexodeskPortal<PortalView>({ action: 'view', token })
    if (view.ok && query) {
      const result = await callNexodeskPortal<{ articles: PortalArticle[] }>({ action: 'search', token, query })
      searched = result.ok ? result.data.articles : []
    }
  } catch {
    return <Unavailable title="Servicio no disponible" detail="No pudimos consultar tu solicitud en este momento. Intenta de nuevo en unos minutos." />
  }
  if (!view.ok) {
    return view.status === 404
      ? <Unavailable title="Enlace expirado" detail="Este enlace ya no está vigente. Escríbenos por el mismo canal y te enviaremos uno nuevo." />
      : <Unavailable title="Servicio no disponible" detail="No pudimos consultar tu solicitud en este momento. Intenta de nuevo en unos minutos." />
  }

  const { ticket, company } = view.data
  const articles = searched ?? view.data.articles
  return (
    <main className="mx-auto max-w-3xl space-y-6">
      <header className="space-y-1">
        <p className="text-sm font-medium text-muted-foreground">{company ? `Soporte de ${company}` : 'Centro de soporte'}</p>
        <h1 className="text-2xl font-semibold tracking-tight">Seguimiento de tu solicitud</h1>
      </header>

      <Card>
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm text-muted-foreground">{ticket.code}</span>
            <Badge className={STATUS_TONE[ticket.status] ?? ''} variant="secondary">{ticket.statusLabel}</Badge>
          </div>
          <CardTitle className="text-xl">{ticket.title}</CardTitle>
          <CardDescription className="flex flex-wrap gap-x-5 gap-y-1">
            <span className="inline-flex items-center gap-1.5"><Clock3 className="size-4" aria-hidden />Registrada el {dateTime(ticket.createdAt)}</span>
            {ticket.assignee ? <span className="inline-flex items-center gap-1.5"><UserRound className="size-4" aria-hidden />Te atiende {ticket.assignee}</span> : null}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {ticket.resolution ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-900 dark:bg-emerald-950/40">
              <p className="mb-1 inline-flex items-center gap-2 text-sm font-semibold text-emerald-900 dark:text-emerald-100">
                <CheckCircle2 className="size-4" aria-hidden />Solución
              </p>
              <p className="whitespace-pre-line text-sm leading-relaxed">{ticket.resolution}</p>
            </div>
          ) : null}
          {ticket.timeline.length ? (
            <ol className="relative space-y-4 border-l pl-5">
              {ticket.timeline.map((item, index) => (
                <li key={`${item.at}-${index}`} className="relative">
                  <span className="absolute -left-[1.6rem] top-1.5 size-2.5 rounded-full bg-primary" aria-hidden />
                  <p className="text-sm">{item.label}</p>
                  <p className="text-xs text-muted-foreground">{dateTime(item.at)}</p>
                </li>
              ))}
            </ol>
          ) : null}
        </CardContent>
      </Card>

      {ticket.canRate || ticket.rating ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">¿Cómo te atendimos?</CardTitle>
            <CardDescription>Califica la atención que recibiste en esta solicitud.</CardDescription>
          </CardHeader>
          <CardContent><SupportRating token={token} initial={ticket.rating} /></CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="inline-flex items-center gap-2 text-lg"><BookOpen className="size-5" aria-hidden />Respuestas a preguntas frecuentes</CardTitle>
          <CardDescription>Encuentra soluciones al instante en nuestra base de conocimiento.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form className="flex gap-2" role="search">
            <Input name="q" defaultValue={query} maxLength={100} placeholder="Ej. restablecer contraseña" aria-label="Buscar en la base de conocimiento" />
            <Button type="submit" variant="secondary"><Search className="mr-2 size-4" aria-hidden />Buscar</Button>
          </form>
          <Articles articles={articles} query={query} />
        </CardContent>
      </Card>
    </main>
  )
}
