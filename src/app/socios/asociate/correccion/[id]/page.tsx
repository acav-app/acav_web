import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import AccesoCorreccion from './acceso-correccion'

export const metadata: Metadata = {
  title: 'Corrección de solicitud | ACAV',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

export default function CorreccionPage({ params }: { params: { id: string } }) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(params.id)) notFound()
  return (
    <main className="mx-auto max-w-5xl px-4 py-14">
      <h1 className="mb-6 text-3xl font-bold text-slate-900">Corregí tu solicitud de ingreso</h1>
      <AccesoCorreccion id={params.id} />
    </main>
  )
}
