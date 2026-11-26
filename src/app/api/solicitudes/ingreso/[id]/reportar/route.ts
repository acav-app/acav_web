import { NextResponse } from 'next/server'
import { allowRequest, clientKey } from '@/lib/admin/rate-limit'
import { DraftAccessError } from '@/lib/solicitudes/draft-errors'
import { setDraftCookie } from '@/lib/solicitudes/draft-cookie'
import { solicitudDesdeOtroOrigen } from '@/lib/solicitudes/edit-request'
import { enviarVerificacionReporteIngreso } from '@/lib/solicitudes/email'
import { esTipoReporteIngreso } from '@/lib/solicitudes/reportes'
import { emitirVerificacionReporteIngreso, reportarErrorVerificadoIngreso, reportarIncidenteIngreso } from '@/lib/solicitudes/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
const correoValido = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())

export async function POST(request: Request, { params }: { params: { id: string } }) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(params.id) || solicitudDesdeOtroOrigen(request) ||
    !request.headers.get('content-type')?.startsWith('application/json')) {
    return NextResponse.json({ error: 'Solicitud no válida.' }, { status: 400, headers })
  }
  try {
    if (Number(request.headers.get('content-length') ?? 0) > 8_000) {
      return NextResponse.json({ error: 'El aviso supera el tamaño permitido.' }, { status: 413, headers })
    }
    const body = await request.text()
    if (body.length > 8_000) return NextResponse.json({ error: 'El aviso supera el tamaño permitido.' }, { status: 413, headers })
    const input = JSON.parse(body)
    const accion = input?.accion
    if (accion !== 'verificar' && accion !== 'reportar' && accion !== 'incidente') {
      return NextResponse.json({ error: 'Acción no válida.' }, { status: 400, headers })
    }
    if (!allowRequest(`reporte-ingreso:${accion}:${clientKey(request)}`)) {
      return NextResponse.json({ error: 'Demasiados intentos. Esperá un momento y volvé a intentar.' }, { status: 429, headers })
    }

    if (accion === 'verificar') {
      if (!correoValido(input.correo)) return NextResponse.json({ error: 'Ingresá un correo válido.' }, { status: 400, headers })
      const verification = await emitirVerificacionReporteIngreso(params.id, input.correo)
      if (verification) {
        try {
          await enviarVerificacionReporteIngreso(verification)
        } catch {
          console.error('[verificacion-aviso-ingreso] No se pudo enviar el correo de verificación.')
        }
      }
      // Never reveal whether the ID or email exists.
      return NextResponse.json({ resultado: 'verificacion' }, { status: 202, headers })
    }

    const motivo = typeof input.motivo === 'string' ? input.motivo.trim() : ''
    const tipo = input.tipo as unknown
    if (motivo.length < 5 || motivo.length > 700 || !esTipoReporteIngreso(tipo)) {
      return NextResponse.json({ error: 'Elegí un tipo de error y describilo en 5 a 700 caracteres.' }, { status: 400, headers })
    }
    if (accion === 'incidente') {
      if ((tipo !== 'privacidad' && tipo !== 'acceso') || !correoValido(input.correo)) {
        return NextResponse.json({ error: 'Indicá el problema y un correo para que ACAV pueda contactarte.' }, { status: 400, headers })
      }
      await reportarIncidenteIngreso(params.id, tipo, input.correo.trim(), motivo)
      return NextResponse.json({ resultado: 'revision' }, { status: 202, headers })
    }

    const report = await reportarErrorVerificadoIngreso(params.id, typeof input.token === 'string' ? input.token : '', tipo, motivo)
    if (report.resultado === 'correccion') {
      const response = NextResponse.json({ resultado: report.resultado, id: report.id }, { headers })
      setDraftCookie(response, report.id, report.session, report.maxAge)
      return response
    }
    return NextResponse.json({ resultado: report.resultado }, { status: 202, headers })
  } catch (error) {
    if (error instanceof DraftAccessError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers })
    if (error instanceof SyntaxError) return NextResponse.json({ error: 'El aviso no es válido.' }, { status: 400, headers })
    console.error('[reportar-error-ingreso] No se pudo procesar el aviso.')
    return NextResponse.json({ error: 'No pudimos procesar el aviso en este momento. Reintentá en unos instantes o contactá a ACAV.' }, { status: 503, headers })
  }
}
