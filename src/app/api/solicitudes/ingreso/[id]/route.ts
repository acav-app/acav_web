import { NextResponse } from 'next/server'

import { guardarDatosBorrador, obtenerBorradorIngreso } from '@/lib/solicitudes/service'
import { draftApiError } from '@/lib/solicitudes/draft-api-error'
import { accesoEdicion } from '@/lib/solicitudes/edit-request'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: { id: string } }

export async function GET(request: Request, { params }: Params) {
  try {
    const access = await accesoEdicion(request, params.id)
    const result = await obtenerBorradorIngreso(params.id, access.token, access.admin)
    const documentos = Object.fromEntries(Object.entries(result.documentos).map(([slot, documento]) => {
      if (!documento) return [slot, undefined]
      const { key: _key, ...metadata } = documento
      return [slot, metadata]
    }))
    return NextResponse.json({ ...result, documentos }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return draftApiError(error)
  }
}

export async function PUT(request: Request, { params }: Params) {
  try {
    const access = await accesoEdicion(request, params.id)
    const body = await request.json()
    const hasEnvelope = body && typeof body === 'object' && 'datos' in body
    const result = await guardarDatosBorrador(params.id, access.token, hasEnvelope ? body.datos : body, hasEnvelope ? body.editRevision : undefined, access.admin)
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    return draftApiError(error)
  }
}
