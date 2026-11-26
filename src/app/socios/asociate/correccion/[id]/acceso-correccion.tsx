'use client'

import { useEffect, useState } from 'react'
import { solicitudApiRequest } from '@/lib/solicitudes/api-client'
import { urlEdicionIngreso } from '@/lib/solicitudes/draft-client'
import SolicitudIngresoWizard from '../../solicitud-ingreso-wizard'

export default function AccesoCorreccion({ id }: { id: string }) {
  const [token, setToken] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => { setToken(window.location.hash.slice(1)) }, [])

  async function canjear() {
    setBusy(true)
    setError('')
    try {
      const result = await solicitudApiRequest<{ ok: boolean }>(urlEdicionIngreso(id, '/acceso'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
      }, 'No se pudo abrir la corrección.')
      if (!result.ok) throw new Error('No se pudo confirmar la apertura de la corrección.')
      window.history.replaceState(window.history.state, '', window.location.pathname)
      setToken('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo abrir la corrección.')
    } finally {
      setBusy(false)
    }
  }

  if (token === undefined) return <p role="status">Cargando acceso privado…</p>
  if (!token) return <SolicitudIngresoWizard solicitudId={id} />
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6">
      <p className="mb-4 text-sm text-slate-700">Abrí el trámite en este navegador. No necesitás crear una cuenta.</p>
      <button type="button" disabled={busy} onClick={() => void canjear()} className="rounded-full bg-primary-600 px-5 py-2 text-sm font-bold text-white disabled:opacity-50">
        {busy ? 'Abriendo…' : 'Abrir corrección'}
      </button>
      {error ? <>
        <p className="mt-4 text-sm text-red-700" role="alert">{error}</p>
        <button type="button" className="mt-3 text-sm font-semibold text-primary-700 underline" onClick={() => setToken('')}>Continuar si ya abriste el trámite en este navegador</button>
      </> : null}
    </section>
  )
}
