import { NextResponse } from 'next/server'

import { esDocumentoIngreso, quitarDocumentoBorrador, urlDocumentoBorrador } from '@/lib/solicitudes/service'
import { accesoEdicion } from '@/lib/solicitudes/edit-request'
import { DraftAccessError } from '@/lib/solicitudes/draft-errors'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: { id: string; slot: string } }

export async function GET(request: Request, { params }: Params) {
  try {
    if (!esDocumentoIngreso(params.slot)) return NextResponse.json({ error: 'Documento no encontrado.' }, { status: 404 })
    const inline = new URL(request.url).searchParams.get('preview') === '1'
    const { token, admin } = await accesoEdicion(request, params.id)
    const url = await urlDocumentoBorrador(params.id, token, params.slot, inline, admin)
    return NextResponse.json({ url }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'No se pudo abrir el archivo.' }, { status: 401 })
  }
}

export async function DELETE(request: Request, { params }: Params) {
  try {
    if (!esDocumentoIngreso(params.slot)) return NextResponse.json({ error: 'Documento no encontrado.' }, { status: 404 })
    const { token, admin } = await accesoEdicion(request, params.id)
    const body = await request.json()
    const result = await quitarDocumentoBorrador(params.id, token, params.slot, body?.editRevision, admin)
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof DraftAccessError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    return NextResponse.json({ error: error instanceof Error ? error.message : 'No se pudo quitar el archivo.' }, { status: 400 })
  }
}
