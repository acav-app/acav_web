import { NextResponse } from 'next/server'
import { allowRequest, clientKey } from '@/lib/admin/rate-limit'
import { setDraftCookie } from '@/lib/solicitudes/draft-cookie'
import { draftApiError } from '@/lib/solicitudes/draft-api-error'
import { solicitudDesdeOtroOrigen } from '@/lib/solicitudes/edit-request'
import { canjearEnlaceCorreccion } from '@/lib/solicitudes/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: { id: string } }) {
  const headers = { 'Cache-Control': 'private, no-store' }
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(params.id) || solicitudDesdeOtroOrigen(request) ||
    !request.headers.get('content-type')?.startsWith('application/json')) {
    return NextResponse.json({ error: 'El enlace no es válido.' }, { status: 400, headers })
  }
  if (!allowRequest(`ingreso-access:${clientKey(request)}`)) {
    return NextResponse.json({ error: 'Demasiados intentos. Esperá un momento y volvé a intentar.' }, { status: 429, headers })
  }
  try {
    const body = await request.json()
    const { session, maxAge } = await canjearEnlaceCorreccion(params.id, typeof body?.token === 'string' ? body.token : '')
    const response = NextResponse.json({ ok: true }, { headers })
    setDraftCookie(response, params.id, session, maxAge)
    return response
  } catch (error) {
    return draftApiError(error)
  }
}
