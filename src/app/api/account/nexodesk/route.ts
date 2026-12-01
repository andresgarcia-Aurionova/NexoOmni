import { getNexodeskAccess } from '@/lib/account/nexodesk'
import { toErrorResponse } from '@/lib/auth/account'

export async function GET() {
  try {
    const { enabled } = await getNexodeskAccess()
    return Response.json({ enabled }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return toErrorResponse(error)
  }
}
