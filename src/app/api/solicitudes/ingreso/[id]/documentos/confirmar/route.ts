import { NextResponse } from 'next/server'

import { confirmarDocumentoIngreso, esDocumentoIngreso } from '@/lib/solicitudes/service'
import { accesoEdicion } from '@/lib/solicitudes/edit-request'
import { DraftAccessError } from '@/lib/solicitudes/draft-errors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: { id: string } }

export async function POST(request: Request, { params }: Params) {
  try {
    const body = (await request.json()) as { slot?: string; nombre?: string; key?: string; editRevision?: number }
    if (!body.slot || !esDocumentoIngreso(body.slot) || !body.nombre || !body.key) {
      return NextResponse.json({ error: 'No se pudo confirmar el archivo.' }, { status: 400 })
    }
    const result = await confirmarDocumentoIngreso({
      id: params.id,
      ...await accesoEdicion(request, params.id),
      slot: body.slot,
      nombre: body.nombre,
      key: body.key,
      editRevision: body.editRevision,
    })
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof DraftAccessError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    return NextResponse.json({ error: error instanceof Error ? error.message : 'No se pudo confirmar el archivo.' }, { status: 400 })
  }
}
