import { NextResponse } from 'next/server'
import { handleApiError } from '@/lib/admin/api-error'
import { requireIngresoAdmin } from '@/lib/solicitudes/admin'
import { enviarEnlaceCorreccion } from '@/lib/solicitudes/email'
import { solicitudDesdeOtroOrigen } from '@/lib/solicitudes/edit-request'
import { abrirCorreccionIngreso, cancelarCorreccionIngreso, emitirEnlaceCorreccion, registrarCorreoCorreccion, resolverReporteIngreso } from '@/lib/solicitudes/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request, { params }: { params: { id: string } }) {
  const headers = { 'Cache-Control': 'private, no-store' }
  try {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(params.id) || solicitudDesdeOtroOrigen(request) ||
      !request.headers.get('content-type')?.startsWith('application/json')) {
      return NextResponse.json({ error: 'Solicitud no válida.' }, { status: 400, headers })
    }
    const admin = await requireIngresoAdmin()
    const actor = admin.email!
    const body = await request.json()
    if (body?.accion === 'abrir' && typeof body.motivo === 'string') {
      const version = await abrirCorreccionIngreso(params.id, body.motivo, actor)
      return NextResponse.json(version, { status: 201, headers })
    }
    if (body?.accion === 'enviar') {
      const invite = await emitirEnlaceCorreccion(params.id)
      let emailEnviado = false
      try {
        await enviarEnlaceCorreccion(invite)
        emailEnviado = true
      } catch {
        // Provider errors may contain the message body and its private link.
        console.error('[solicitud-correccion] No se pudo enviar el enlace.')
      }
      await registrarCorreoCorreccion(params.id, invite.hash, emailEnviado)
      return NextResponse.json({ emailEnviado }, { headers })
    }
    if (body?.accion === 'cancelar') {
      await cancelarCorreccionIngreso(params.id, actor)
      return NextResponse.json({ ok: true }, { headers })
    }
    if (body?.accion === 'resolver-reporte' && typeof body.creadoEn === 'string' && (body.origen === 'verificado' || body.origen === 'sinVerificar')) {
      await resolverReporteIngreso(params.id, body.origen, body.creadoEn, actor)
      return NextResponse.json({ ok: true }, { headers })
    }
    return NextResponse.json({ error: 'Acción de corrección no válida.' }, { status: 400, headers })
  } catch (error) {
    return handleApiError(error)
  }
}
