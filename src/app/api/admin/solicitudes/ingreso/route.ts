import { NextResponse } from 'next/server'

import { handleApiError } from '@/lib/admin/api-error'
import { requireIngresoAdmin } from '@/lib/solicitudes/admin'
import { listarSolicitudesIngreso } from '@/lib/solicitudes/service'
import { BANDEJA_INGRESO } from '@/lib/solicitudes/bandeja'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    await requireIngresoAdmin()
    const category = new URL(request.url).searchParams.get('estado')
    const filtro = BANDEJA_INGRESO.find(({ id }) => id === category)?.id ?? BANDEJA_INGRESO[0].id
    return NextResponse.json(await listarSolicitudesIngreso(filtro), { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return handleApiError(error)
  }
}
