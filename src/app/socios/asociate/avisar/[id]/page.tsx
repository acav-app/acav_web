import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import AvisarErrorIngreso from './avisar-error'

export const metadata: Metadata = {
  title: 'Avisar un error en tu solicitud | ACAV',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

export default function AvisarErrorPage({ params }: { params: { id: string } }) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(params.id)) notFound()
  return (
    <main className="mx-auto max-w-2xl px-4 py-14">
      <h1 className="mb-6 text-3xl font-bold text-slate-900">Detecté un error en mi solicitud</h1>
      <AvisarErrorIngreso id={params.id} />
    </main>
  )
}
