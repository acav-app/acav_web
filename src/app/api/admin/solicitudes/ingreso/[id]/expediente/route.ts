import { NextResponse } from 'next/server'

import { handleApiError } from '@/lib/admin/api-error'
import { requireIngresoAdmin } from '@/lib/solicitudes/admin'
import { generarExpedientePdf } from '@/lib/solicitudes/pdf'
import { obtenerSolicitudIngreso, urlExpedienteIngreso } from '@/lib/solicitudes/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Params = { params: { id: string } }

export async function GET(request: Request, { params }: Params) {
  try {
    await requireIngresoAdmin()
    const solicitud = await obtenerSolicitudIngreso(params.id)
    if (!solicitud) {
      return NextResponse.json({ error: 'No se encontró la solicitud.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    }
    if (new URL(request.url).searchParams.get('original') === '1') {
      const url = await urlExpedienteIngreso(solicitud.id)
      return NextResponse.redirect(url, { status: 302, headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } })
    }
    const pdf = await generarExpedientePdf(solicitud)
    const filename = `${solicitud.numero.replace(/[^A-Za-z0-9_-]/g, '_')}${solicitud.version && solicitud.version > 1 ? `-v${solicitud.version}` : ''}-expediente.pdf`
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'private, no-store, max-age=0',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    return handleApiError(error)
  }
}
