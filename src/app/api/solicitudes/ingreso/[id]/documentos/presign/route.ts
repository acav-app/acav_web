import { NextResponse } from 'next/server'

import { iniciarSubidaDocumento, esDocumentoIngreso } from '@/lib/solicitudes/service'
import { accesoEdicion } from '@/lib/solicitudes/edit-request'
import { DraftAccessError } from '@/lib/solicitudes/draft-errors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: { id: string } }

export async function POST(request: Request, { params }: Params) {
  try {
    const body = (await request.json()) as { slot?: string; contentType?: string; size?: number; editRevision?: number }
    if (!body.slot || !esDocumentoIngreso(body.slot) || !body.contentType || typeof body.size !== 'number') {
      return NextResponse.json({ error: 'Datos del archivo incompletos.' }, { status: 400 })
    }
    const result = await iniciarSubidaDocumento({
      id: params.id,
      ...await accesoEdicion(request, params.id),
      slot: body.slot,
      contentType: body.contentType,
      size: body.size,
      editRevision: body.editRevision,
    })
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof DraftAccessError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    return NextResponse.json({ error: error instanceof Error ? error.message : 'No se pudo iniciar la carga.' }, { status: 400 })
  }
}
