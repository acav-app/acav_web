import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireIngresoAdmin } from '@/lib/solicitudes/admin'
import SolicitudIngresoWizard from '@/app/socios/asociate/solicitud-ingreso-wizard'

export default async function EditarSolicitudPage({ params }: { params: { id: string } }) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(params.id)) notFound()
  await requireIngresoAdmin()
  return (
    <section className="mx-auto max-w-5xl">
      <Link href="/admin/solicitudes" className="text-sm font-semibold text-primary-700 hover:underline">Volver a solicitudes</Link>
      <h1 className="mb-6 mt-3 text-3xl font-bold text-slate-900">Editar solicitud</h1>
      <SolicitudIngresoWizard solicitudId={params.id} admin />
    </section>
  )
}
