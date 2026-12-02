import { NextResponse } from 'next/server'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { callNexodeskPortal, PORTAL_TOKEN } from '@/lib/nexodesk/portal'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

function clientIp(request: Request) {
  return request.headers.get('x-forwarded-for')?.split(',')[0].trim() || request.headers.get('x-real-ip')?.trim() || 'unknown'
}

/** Public customer satisfaction rating from the support portal link. */
export async function POST(request: Request) {
  const limit = checkRateLimit(`soporte:rate:${clientIp(request)}`, RATE_LIMITS.invitationRedeem)
  if (!limit.success) return rateLimitResponse(limit)
  const origin = request.headers.get('origin')
  if (!origin || (origin !== new URL(request.url).origin && origin !== process.env.NEXT_PUBLIC_SITE_URL)) {
    return NextResponse.json({ error: 'Solicitud no permitida.' }, { status: 403, headers })
  }
  const body = await request.json().catch(() => null) as { token?: unknown; score?: unknown; comment?: unknown } | null
  const token = typeof body?.token === 'string' ? body.token : ''
  const score = typeof body?.score === 'number' ? body.score : 0
  const comment = typeof body?.comment === 'string' ? body.comment.trim().slice(0, 1000) : ''
  if (!PORTAL_TOKEN.test(token) || !Number.isInteger(score) || score < 1 || score > 5) {
    return NextResponse.json({ error: 'Calificación no válida.' }, { status: 400, headers })
  }
  try {
    const result = await callNexodeskPortal<{ ok: boolean }>({ action: 'rate', token, score, ...(comment ? { comment } : {}) })
    if (!result.ok) {
      const status = result.status === 404 || result.status === 409 ? result.status : 503
      const error = status === 404 ? 'El enlace expiró o no es válido.' : status === 409 ? 'Este ticket ya fue calificado.' : 'No pudimos guardar tu calificación. Intenta más tarde.'
      return NextResponse.json({ error }, { status, headers })
    }
    return NextResponse.json({ ok: true }, { headers })
  } catch (error) {
    console.error('[soporte] rating failed:', error instanceof Error ? error.name : 'UnknownError')
    return NextResponse.json({ error: 'No pudimos guardar tu calificación. Intenta más tarde.' }, { status: 503, headers })
  }
}
