'use client'

import Link from 'next/link'
import { useEffect, useState, type FormEvent } from 'react'
import { SolicitudApiError, solicitudApiRequest } from '@/lib/solicitudes/api-client'
import { esReportePrioritario, TIPOS_REPORTE_INGRESO, type TipoReporteIngreso } from '@/lib/solicitudes/reportes'

const campo = 'mt-1 block w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-900 focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-100'
const boton = 'rounded-full bg-primary-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-primary-700 disabled:opacity-50'
type Result = { resultado: 'verificacion' | 'revision' | 'correccion'; id?: string }

export default function AvisarErrorIngreso({ id }: { id: string }) {
  const [token, setToken] = useState<string>()
  const [incidente, setIncidente] = useState(false)
  const [correo, setCorreo] = useState('')
  const [tipo, setTipo] = useState<TipoReporteIngreso>('archivo')
  const [motivo, setMotivo] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [resultado, setResultado] = useState<Result['resultado']>()
  const [error, setError] = useState('')
  const [linkInvalido, setLinkInvalido] = useState(false)

  useEffect(() => {
    const fragment = window.location.hash.slice(1)
    if (fragment) window.history.replaceState(window.history.state, '', window.location.pathname)
    setToken(fragment)
  }, [])

  function cambiarModo(esIncidente: boolean) {
    setIncidente(esIncidente)
    setTipo(esIncidente ? 'privacidad' : 'archivo')
    setCorreo('')
    setMotivo('')
    setResultado(undefined)
    setError('')
    setLinkInvalido(false)
  }

  async function enviar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (enviando) return
    const accion = incidente ? 'incidente' : token ? 'reportar' : 'verificar'
    setEnviando(true)
    setError('')
    try {
      const result = await solicitudApiRequest<Result>(`/api/solicitudes/ingreso/${encodeURIComponent(id)}/reportar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(accion === 'verificar' ? { accion, correo } : { accion, tipo, motivo, ...(incidente ? { correo } : { token }) }),
      }, 'No se pudo registrar el aviso.')
      if (result.resultado === 'correccion') {
        if (!result.id || !/^[A-Za-z0-9_-]{1,80}$/.test(result.id)) throw new Error('No pudimos confirmar el acceso. Contactá a ACAV.')
        window.location.assign(`/socios/asociate/correccion/${encodeURIComponent(result.id)}`)
        return
      }
      if (result.resultado !== 'verificacion' && result.resultado !== 'revision') throw new Error('No pudimos confirmar el aviso. Contactá a ACAV.')
      setResultado(result.resultado)
      setToken('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo registrar el aviso.')
      setLinkInvalido(cause instanceof SolicitudApiError && cause.code === 'REPORT_LINK_INVALID')
    } finally {
      setEnviando(false)
    }
  }

  if (token === undefined) return <p role="status">Cargando…</p>
  const completarAviso = incidente || !!token
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8">
      {resultado ? (
        <div role="status" className="rounded-xl bg-primary-50 p-4 text-sm leading-6 text-primary-900">
          {resultado === 'verificacion'
            ? 'Si el correo coincide con el registrado, vas a recibir un enlace de verificación válido por 30 minutos. Revisá también el correo no deseado.'
            : incidente
              ? 'Si el trámite está disponible, ACAV recibirá el aviso. El aviso no cambia los datos, las invitaciones ni las firmas.'
              : 'Tu aviso quedó en revisión para ACAV. El trámite y las firmas no se modificaron.'}
        </div>
      ) : (
        <form onSubmit={(event) => void enviar(event)} className="space-y-4">
          <p className="text-sm leading-6 text-slate-700">
            {incidente ? 'Usá esta opción si no tenés acceso al correo registrado o si se compartieron datos con quien no correspondía. ACAV revisará el aviso antes de tomar medidas.'
              : token ? 'Contanos qué está mal. Si todavía no firmó ningún aval, podés reabrir vos el trámite. Si ya hay firmas o el caso es de privacidad o acceso, lo revisará ACAV.'
                : 'Ingresá el correo que registraste en la solicitud. Te enviaremos un enlace para continuar, sin crear una cuenta.'}
          </p>
          {(!token || incidente) && (
            <label className="block text-sm font-semibold text-slate-700">
              {incidente ? 'Correo donde ACAV puede contactarte' : 'Correo registrado'}
              <input className={campo} type="email" autoComplete="email" required maxLength={160} value={correo} onChange={(event) => setCorreo(event.target.value)} />
            </label>
          )}
          {completarAviso && <>
            <label className="block text-sm font-semibold text-slate-700">
              Tipo de error
              <select className={campo} value={tipo} onChange={(event) => setTipo(event.target.value as TipoReporteIngreso)}>
                {(Object.keys(TIPOS_REPORTE_INGRESO) as TipoReporteIngreso[]).filter((key) => !incidente || esReportePrioritario(key)).map((key) => (
                  <option key={key} value={key}>{TIPOS_REPORTE_INGRESO[key]}</option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-semibold text-slate-700">
              ¿Qué pasó? <span className="font-normal text-slate-500">No incluyas DNI, contraseñas, enlaces privados ni archivos.</span>
              <textarea className={campo} minLength={5} maxLength={700} required rows={4} value={motivo} onChange={(event) => setMotivo(event.target.value)} />
            </label>
          </>}
          {!!token && !incidente && !esReportePrioritario(tipo) ? <p className="rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900">Si se reabre el trámite, se anulan las invitaciones pendientes. Vas a tener que firmar y enviar la versión corregida.</p> : null}
          <button type="submit" className={boton} disabled={enviando || linkInvalido}>
            {enviando ? 'Enviando…' : incidente ? 'Enviar aviso a ACAV' : token ? 'Confirmar aviso' : 'Enviarme enlace de verificación'}
          </button>
        </form>
      )}
      {error ? <p role="alert" className="mt-3 text-sm text-rose-700">{error}</p> : null}
      <div className="mt-5 flex flex-wrap gap-4 text-sm font-semibold text-primary-700">
        {incidente || linkInvalido ? (
          <button type="button" className="underline" disabled={enviando} onClick={() => { setToken(''); cambiarModo(false) }}>Usar el correo registrado</button>
        ) : null}
        {!incidente && resultado !== 'revision' ? (
          <button type="button" className="underline" disabled={enviando} onClick={() => cambiarModo(true)}>Reportar un problema de privacidad o acceso</button>
        ) : null}
        <Link className="underline" href="/contacto">Contactar a ACAV</Link>
      </div>
    </section>
  )
}
