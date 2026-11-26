import 'server-only'

import { draftTokenFromRequest } from './draft-cookie'
import { DraftAccessError } from './draft-errors'

export function solicitudDesdeOtroOrigen(request: Request) {
  const site = request.headers.get('sec-fetch-site')
  const origin = request.headers.get('origin')
  return (site !== null && site !== 'same-origin') || (origin !== null && origin !== new URL(request.url).origin)
}

export async function accesoEdicion(request: Request, id: string) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new DraftAccessError('No se encontró la solicitud.', 'DRAFT_NOT_FOUND', 404)
  const admin = new URL(request.url).searchParams.get('administrar') === '1'
  if (!admin) return { admin, token: draftTokenFromRequest(request, id) }
  const { requireIngresoAdmin } = await import('./admin')
  try {
    if (request.method !== 'GET' && solicitudDesdeOtroOrigen(request)) throw new Error('Cross-origin request')
    await requireIngresoAdmin()
  } catch {
    throw new DraftAccessError('Necesitás una sesión administrativa válida para editar.', 'DRAFT_ACCESS_DENIED', 403)
  }
  return { admin, token: '' }
}
