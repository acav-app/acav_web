'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { FiArrowLeft, FiArrowRight, FiCheck, FiCheckCircle, FiLoader, FiSave, FiSend } from 'react-icons/fi'

import { validarCuit, solicitudIngresoSchema } from '@/lib/solicitudes/schema'
import { SolicitudApiError, solicitudApiRequest } from '@/lib/solicitudes/api-client'
import { initializeSolicitudDraft, recuperarEdicionIngreso, urlEdicionIngreso, type DraftCredentials, type InitializedDraft } from '@/lib/solicitudes/draft-client'
import { rutaReportarIngreso } from '@/lib/solicitudes/reportes'
import { esUrlValida, validarFechaNacimiento, validarPerfilSocial, validarTelefonoArgentino } from '@/lib/solicitudes/validation'
import {
  DATOS_INGRESO_VACIOS,
  DOCUMENTOS_INGRESO,
  DOCUMENTOS_OBLIGATORIOS,
  DOCUMENTOS_OPCIONALES,
  ETIQUETAS_DOCUMENTO,
  REDES_SOCIALES_CAMPOS,
  nombreCompleto,
  type DatosIngreso,
  type DocumentoGuardado,
  type DocumentoIngreso,
  type PersonaTitular,
  type RedesSociales,
  type RepresentanteIngreso,
} from '@/lib/solicitudes/types'
import PrivateDocumentInput, { getSavedDocumentUrl } from './private-document-input'
import SignaturePad from './signature-pad'

type DocumentoUI = Omit<DocumentoGuardado, 'key'>
type FieldError = Record<string, string>

const STEPS = ['Agencia', 'Personas', 'Avales', 'Documentación', 'Revisión y firma']
const inputClass = 'w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-primary-500 focus:ring-2 focus:ring-primary-100'
const DRAFT_STORAGE_KEY = 'acav-ingreso-borrador'

function readDraftCredentials() {
  let cached: string | null = null
  try { cached = window.localStorage.getItem(DRAFT_STORAGE_KEY) } catch { /* Storage may be disabled. */ }
  if (!cached) {
    try { cached = window.sessionStorage.getItem(DRAFT_STORAGE_KEY) } catch { /* Storage may be disabled. */ }
  }
  if (cached) persistDraftCredentials(cached)
  return cached
}

function persistDraftCredentials(value: string) {
  try {
    window.localStorage.setItem(DRAFT_STORAGE_KEY, value)
    try { window.sessionStorage.removeItem(DRAFT_STORAGE_KEY) } catch { /* Ignore unavailable session storage. */ }
    return
  } catch {
    try { window.sessionStorage.setItem(DRAFT_STORAGE_KEY, value) } catch { /* The in-memory draft still works for this visit. */ }
  }
}

function clearDraftCredentials() {
  try { window.localStorage.removeItem(DRAFT_STORAGE_KEY) } catch { /* Ignore unavailable local storage. */ }
  try { window.sessionStorage.removeItem(DRAFT_STORAGE_KEY) } catch { /* Ignore unavailable session storage. */ }
}

function Campo({ label, required, error, hint, children }: {
  label: string
  required?: boolean
  error?: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-semibold text-slate-700">
        {label}{required ? <span className="text-accent-500"> *</span> : null}
      </span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-slate-400">{hint}</span> : null}
      {error ? <span className="mt-1 block text-xs font-medium text-red-600" role="alert">{error}</span> : null}
    </label>
  )
}

function TextField({ label, value, onChange, required = true, error, type = 'text', placeholder, hint, inputMode, maxLength, onBlur }: {
  label: string
  value: string
  onChange: (value: string) => void
  required?: boolean
  error?: string
  type?: string
  placeholder?: string
  hint?: string
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode']
  maxLength?: number
  onBlur?: () => void
}) {
  return (
    <Campo label={label} required={required} error={error} hint={hint}>
      <input
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        placeholder={placeholder}
        inputMode={inputMode}
        maxLength={maxLength}
        className={inputClass}
        autoComplete="off"
      />
    </Campo>
  )
}

function fechaIsoAArgentina(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value
}

function fechaArgentinaAIso(value: string) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value)
  if (!match) return ''
  const day = Number(match[1])
  const month = Number(match[2])
  const year = Number(match[3])
  const date = new Date(0)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCFullYear(year, month - 1, day)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return ''
  return `${match[3]}-${match[2]}-${match[1]}`
}

function FechaArgentina({ value, onChange, error, required = true }: { value: string; onChange: (value: string) => void; error?: string; required?: boolean }) {
  const [displayValue, setDisplayValue] = useState(() => fechaIsoAArgentina(value))

  useEffect(() => {
    setDisplayValue(fechaIsoAArgentina(value))
  }, [value])

  return (
    <Campo label="Fecha de nacimiento" required={required} error={error} hint="Día / mes / año.">
      <input
        type="text"
        value={displayValue}
        onChange={(event) => {
          const digits = event.target.value.replace(/\D/g, '').slice(0, 8)
          const formatted = digits.length > 4
            ? `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`
            : digits.length > 2
              ? `${digits.slice(0, 2)}/${digits.slice(2)}`
              : digits
          setDisplayValue(formatted)
          onChange(fechaArgentinaAIso(formatted) || formatted)
        }}
        inputMode="numeric"
        autoComplete="bday"
        maxLength={10}
        placeholder="DD/MM/AAAA"
        aria-invalid={Boolean(error)}
        className={inputClass}
      />
    </Campo>
  )
}

function SelectField({ label, value, onChange, options, required = true, error, hint }: {
  label: string
  value: string
  onChange: (value: string) => void
  options: Array<{ value: string; label: string }>
  required?: boolean
  error?: string
  hint?: string
}) {
  return (
    <Campo label={label} required={required} error={error} hint={hint}>
      <select value={value} onChange={(event) => onChange(event.target.value)} className={inputClass}>
        <option value="">Seleccioná una opción</option>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </Campo>
  )
}

function formatCuit(value: string) {
  const digits = value.replace(/\D/g, '').slice(0, 11)
  if (digits.length <= 2) return digits
  if (digits.length <= 10) return `${digits.slice(0, 2)}-${digits.slice(2)}`
  return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`
}

function emailValid(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim())
}

function validateStep(step: number, data: DatosIngreso, docs: Partial<Record<DocumentoIngreso, DocumentoUI>>) {
  const errors: FieldError = {}
  const required = (path: string, value: string, label: string) => {
    if (!value.trim()) errors[path] = `${label} es obligatorio.`
  }
  if (step === 0) {
    const requiredFields: Array<[keyof DatosIngreso, string, string]> = [
      ['categoria', data.categoria, 'El tipo de asociado'], ['razonSocial', data.razonSocial, 'La razón social'],
      ['designacionComercial', data.designacionComercial, 'La designación comercial'], ['actividadPrincipal', data.actividadPrincipal, 'La actividad principal'],
      ['legajo', data.legajo, 'El legajo'], ['domicilioFisico', data.domicilioFisico, 'El domicilio físico'],
      ['esFranquicia', data.esFranquicia, 'La respuesta de franquicia'],
      ['esSucursal', data.esSucursal, 'La respuesta de sucursal'], ['poseeSucursales', data.poseeSucursales, 'La respuesta de sucursales'],
      ['cuit', data.cuit, 'El CUIT'], ['condicionIva', data.condicionIva, 'La condición ante el IVA'], ['whatsapp', data.whatsapp, 'El WhatsApp'],
      ['email', data.email, 'El email principal'], ['sitioWeb', data.sitioWeb, 'El sitio web'],
    ]
    requiredFields.forEach(([key, value, label]) => required(String(key), value, label))
    if (data.email && !emailValid(data.email)) errors.email = 'Ingresá un email válido.'
    if (data.sitioWeb && !esUrlValida(data.sitioWeb)) errors.sitioWeb = 'Ingresá una URL válida.'
    REDES_SOCIALES_CAMPOS.forEach(({ key, label }) => {
      if (!validarPerfilSocial(data.redesSociales[key])) {
        errors[`redesSociales.${key}`] = `Ingresá un @usuario o una URL válida para ${label}.`
      }
    })
    if (data.whatsapp && !validarTelefonoArgentino(data.whatsapp)) errors.whatsapp = 'Usá un celular argentino de 10 dígitos, con código de área y sin 0 ni 15.'
    if (data.cuit && !validarCuit(data.cuit.replace(/\D/g, ''))) errors.cuit = 'El CUIT no es válido; revisá sus dígitos.'
    if (data.poseeSucursales === 'Sí' && Number(data.cantidadSucursales) < 1) errors.cantidadSucursales = 'Indicá cuántas sucursales tiene.'
    if (data.poseeSucursales === 'No' && Number(data.cantidadSucursales) !== 0) errors.cantidadSucursales = 'Indicá 0 si no posee sucursales.'
  }
  if (step === 1) {
    data.titulares.forEach((person, index) => {
      const prefix = `titulares.${index}`
      const hasData = Object.values(person).some((value) => value.trim())
      if (index === 0 || hasData) {
        required(`${prefix}.apellidos`, person.apellidos, `Los apellidos del titular ${index + 1}`)
        required(`${prefix}.nombres`, person.nombres, `Los nombres del titular ${index + 1}`)
        required(`${prefix}.fechaNacimiento`, person.fechaNacimiento, `La fecha de nacimiento del titular ${index + 1}`)
        required(`${prefix}.dni`, person.dni, `El DNI del titular ${index + 1}`)
        required(`${prefix}.telefono`, person.telefono, `El celular del titular ${index + 1}`)
        required(`${prefix}.email`, person.email, `El email del titular ${index + 1}`)
        required(`${prefix}.ocupacion`, person.ocupacion, `La profesión del titular ${index + 1}`)
      }
      if (person.dni && !/^\d{7,8}$/.test(person.dni.replace(/\D/g, ''))) errors[`${prefix}.dni`] = 'El DNI debe tener 7 u 8 números.'
      if (person.email && !emailValid(person.email)) errors[`${prefix}.email`] = 'Ingresá un email válido.'
      if (person.telefono && !validarTelefonoArgentino(person.telefono)) errors[`${prefix}.telefono`] = 'Ingresá un celular argentino válido, sin 0 ni 15.'
      if (person.fechaNacimiento && !validarFechaNacimiento(person.fechaNacimiento)) errors[`${prefix}.fechaNacimiento`] = 'Ingresá una fecha válida en formato DD/MM/AAAA, anterior a hoy.'
    })
    ;(['delegado', 'subdelegado'] as const).forEach((role) => {
      const person = data[role]
      const prefix = role
      const hasData = Object.values(person).some((value) => value.trim())
      if (hasData) {
        required(`${prefix}.apellidos`, person.apellidos, `Los apellidos del ${role}`)
        required(`${prefix}.nombres`, person.nombres, `Los nombres del ${role}`)
        required(`${prefix}.dni`, person.dni, `El DNI del ${role}`)
        required(`${prefix}.telefono`, person.telefono, `El celular del ${role}`)
        required(`${prefix}.email`, person.email, `El email del ${role}`)
      }
      if (person.dni && !/^\d{7,8}$/.test(person.dni.replace(/\D/g, ''))) errors[`${prefix}.dni`] = 'El DNI debe tener 7 u 8 números.'
      if (person.email && !emailValid(person.email)) errors[`${prefix}.email`] = 'Ingresá un email válido.'
      if (person.telefono && !validarTelefonoArgentino(person.telefono)) errors[`${prefix}.telefono`] = 'Ingresá un celular argentino válido, sin 0 ni 15.'
    })
  }
  if (step === 2) {
    data.avales.forEach((aval, index) => {
      required(`avales.${index}.agencia`, aval.agencia, `La agencia del Aval ${index + 1}`)
      required(`avales.${index}.email`, aval.email, `El email del Aval ${index + 1}`)
      if (aval.email && !emailValid(aval.email)) errors[`avales.${index}.email`] = 'Ingresá un email válido.'
      if (aval.email.toLowerCase() === data.email.toLowerCase() && data.email) errors[`avales.${index}.email`] = 'Debe ser distinto al email del solicitante.'
    })
    if (data.avales[0].email && data.avales[0].email.toLowerCase() === data.avales[1].email.toLowerCase()) {
      errors['avales.1.email'] = 'Cada aval debe tener un email diferente.'
    }
  }
  if (step === 3) {
    DOCUMENTOS_OBLIGATORIOS.forEach((slot) => {
      if (!docs[slot]) errors[`documentos.${slot}`] = `Falta adjuntar ${ETIQUETAS_DOCUMENTO[slot].toLowerCase()}.`
    })
  }
  return errors
}

function Skeleton() {
  return (
    <div className="animate-pulse rounded-[22px] border border-slate-200 bg-white p-6 md:p-8" aria-label="Cargando el formulario">
      <div className="h-3 w-24 rounded bg-slate-200" />
      <div className="mt-4 h-7 w-2/3 rounded bg-slate-200" />
      <div className="mt-8 grid gap-5 sm:grid-cols-2">
        {Array.from({ length: 6 }).map((_, index) => <div key={index}><div className="mb-2 h-3 w-28 rounded bg-slate-200" /><div className="h-12 rounded-xl bg-slate-100" /></div>)}
      </div>
      <div className="mt-8 h-12 rounded-full bg-slate-200" />
    </div>
  )
}

export default function SolicitudIngresoWizard({ solicitudId, admin = false }: { solicitudId?: string; admin?: boolean }) {
  const [draft, setDraft] = useState<DraftCredentials | null>(null)
  const [data, setData] = useState<DatosIngreso>(DATOS_INGRESO_VACIOS)
  const [documents, setDocuments] = useState<Partial<Record<DocumentoIngreso, DocumentoUI>>>({})
  const [step, setStep] = useState(0)
  const [errors, setErrors] = useState<FieldError>({})
  const [signature, setSignature] = useState('')
  const [signerApellidos, setSignerApellidos] = useState('')
  const [signerNombres, setSignerNombres] = useState('')
  const [accepted, setAccepted] = useState(false)
  const [revisionConfirmada, setRevisionConfirmada] = useState(false)
  const [loading, setLoading] = useState(true)
  const [initializationAttempt, setInitializationAttempt] = useState(0)
  const [sending, setSending] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [formError, setFormError] = useState('')
  const [motivo, setMotivo] = useState<string>()
  const [documentBusy, setDocumentBusy] = useState(false)
  const [success, setSuccess] = useState<{ id: string; numero: string; emailEnviado: boolean; emailSolicitanteEnviado: boolean } | null>(null)
  const initPromise = useRef<Promise<InitializedDraft> | null>(null)
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve())
  const initialized = useRef(false)
  const dirtyRevision = useRef(0)
  const savedRevision = useRef(0)
  const inFlightRevision = useRef<number | null>(null)
  const editRevision = useRef(0)
  const dataRef = useRef(data)
  dataRef.current = data

  useEffect(() => { setRevisionConfirmada(false) }, [documents, data.avales, data.email])

  useEffect(() => {
    let active = true
    if (!initPromise.current) {
      initPromise.current = solicitudId
        ? recuperarEdicionIngreso(solicitudId, admin)
        : initializeSolicitudDraft({ read: readDraftCredentials, write: persistDraftCredentials, clear: clearDraftCredentials })
    }
    initPromise.current.then((initializedDraft) => {
      if (active) {
        setDraft(initializedDraft.credentials)
        setData(initializedDraft.data)
        setDocuments(initializedDraft.documents)
        setMotivo(initializedDraft.motivo)
        editRevision.current = initializedDraft.editRevision
        dirtyRevision.current = 0
        savedRevision.current = 0
        initialized.current = true
        setSaved(true)
        setLoading(false)
      }
    }).catch((error: unknown) => {
      if (active) {
        initPromise.current = null
        setFormError(error instanceof Error ? error.message : 'No se pudo iniciar el formulario.')
        setLoading(false)
      }
    })
    return () => { active = false }
  }, [initializationAttempt, solicitudId, admin])

  const saveData = useCallback((payload: DatosIngreso, revision = dirtyRevision.current) => {
    if (!draft) return Promise.resolve()
    if (revision === dirtyRevision.current) {
      setSaveError('')
    }
    const task = saveQueue.current.catch(() => undefined).then(async () => {
      inFlightRevision.current = revision
      try {
        const result = await solicitudApiRequest<{ ok?: boolean; editRevision?: number }>(urlEdicionIngreso(draft.id, '', admin), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ datos: payload, editRevision: editRevision.current }),
          keepalive: true,
        }, 'No se pudo guardar el borrador.')
        if (result.ok !== true || typeof result.editRevision !== 'number') throw new SolicitudApiError('No se pudo confirmar el guardado. Tus cambios siguen en el formulario; volvé a intentar.', 200, 'INVALID_API_RESPONSE')
        editRevision.current = result.editRevision
        savedRevision.current = Math.max(savedRevision.current, revision)
        if (revision === dirtyRevision.current) setSaved(true)
      } finally {
        if (inFlightRevision.current === revision) inFlightRevision.current = null
      }
    })
    saveQueue.current = task
    return task
  }, [draft, admin])

  useEffect(() => {
    if (!draft || !initialized.current || success) return
    const revision = dirtyRevision.current
    const timer = window.setTimeout(() => {
      if (revision <= savedRevision.current) return
      void saveData(data, revision).catch((error: unknown) => {
        if (revision === dirtyRevision.current) {
          setSaved(false)
          setSaveError(error instanceof Error ? error.message : 'No se pudo guardar el borrador.')
        }
      })
    }, 700)
    return () => window.clearTimeout(timer)
  }, [data, draft, saveData, success])

  useEffect(() => {
    if (!draft || success) return
    const savePendingOnExit = () => {
      const revision = dirtyRevision.current
      if (revision <= savedRevision.current || inFlightRevision.current !== null) return
      void fetch(urlEdicionIngreso(draft.id, '', admin), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ datos: dataRef.current, editRevision: editRevision.current }),
        keepalive: true,
      }).catch(() => undefined)
    }
    window.addEventListener('pagehide', savePendingOnExit)
    return () => window.removeEventListener('pagehide', savePendingOnExit)
  }, [draft, success, admin])

  const requiredDocumentCount = useMemo(() => DOCUMENTOS_OBLIGATORIOS.filter((slot) => documents[slot]).length, [documents])
  const optionalDocumentCount = useMemo(() => DOCUMENTOS_OPCIONALES.filter((slot) => documents[slot]).length, [documents])
  const progress = success ? 100 : ((step + 1) / STEPS.length) * 100

  function updateData(updater: (current: DatosIngreso) => DatosIngreso) {
    dirtyRevision.current += 1
    setSaved(false)
    setSaveError('')
    setData(updater)
  }

  function setField<K extends keyof DatosIngreso>(key: K, value: DatosIngreso[K]) {
    updateData((current) => ({ ...current, [key]: value }))
    setErrors((current) => { const next = { ...current }; delete next[String(key)]; return next })
  }

  function setPersona(index: 0 | 1, key: keyof PersonaTitular, value: string) {
    updateData((current) => {
      const titulares = [...current.titulares] as DatosIngreso['titulares']
      titulares[index] = { ...titulares[index], [key]: value }
      return { ...current, titulares }
    })
    setErrors((current) => { const next = { ...current }; delete next[`titulares.${index}.${key}`]; return next })
  }

  function setRepresentante(role: 'delegado' | 'subdelegado', key: keyof RepresentanteIngreso, value: string) {
    updateData((current) => ({ ...current, [role]: { ...current[role], [key]: value } }))
    setErrors((current) => { const next = { ...current }; delete next[`${role}.${key}`]; return next })
  }

  function setRedSocial(key: keyof RedesSociales, value: string) {
    updateData((current) => ({ ...current, redesSociales: { ...current.redesSociales, [key]: value } }))
    setErrors((current) => {
      const next = { ...current }
      delete next[`redesSociales.${key}`]
      return next
    })
  }

  function setAval(index: 0 | 1, key: 'agencia' | 'email', value: string) {
    updateData((current) => {
      const avales = [...current.avales] as DatosIngreso['avales']
      avales[index] = { ...avales[index], [key]: value }
      return { ...current, avales }
    })
    setErrors((current) => { const next = { ...current }; delete next[`avales.${index}.${key}`]; return next })
  }

  async function nextStep() {
    if (documentBusy || sending) return
    setFormError('')
    const nextErrors = admin ? {} : validateStep(step, data, documents)
    if (Object.keys(nextErrors).length) {
      setErrors(nextErrors)
      const first = Object.values(nextErrors)[0]
      setFormError(first)
      document.getElementById('solicitud-error')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return
    }
    try {
      await saveData(data)
      setErrors({})
      setStep((current) => Math.min(current + 1, STEPS.length - 1))
      document.getElementById('solicitud')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'No se pudo guardar el borrador.')
      setFormError(error instanceof Error ? error.message : 'No pudimos guardar tus cambios. Revisá tu conexión y volvé a intentar.')
    }
  }

  async function saveAndExit() {
    setSending(true)
    setFormError('')
    try {
      await saveData(data)
      window.location.assign('/admin/solicitudes')
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'No se pudieron guardar los cambios.')
      setSending(false)
    }
  }

  async function sendApplication() {
    if (admin || documentBusy || sending) return
    setFormError('')
    const parsed = solicitudIngresoSchema.safeParse(data)
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Revisá los campos obligatorios.')
      return
    }
    if (!revisionConfirmada) { setFormError('Confirmá que revisaste los adjuntos y los correos antes de enviar.'); return }
    if (!signature) { setFormError('Agregá tu firma manuscrita para continuar.'); return }
    if (!signerNombres.trim() || !signerApellidos.trim()) { setFormError('Indicá los nombres y apellidos de quien firma por la agencia.'); return }
    if (!accepted) { setFormError('Aceptá la declaración y el tratamiento de datos para enviar.'); return }
    if (requiredDocumentCount !== DOCUMENTOS_OBLIGATORIOS.length) { setFormError(`Adjuntá los ${DOCUMENTOS_OBLIGATORIOS.length} documentos obligatorios antes de enviar.`); setStep(3); return }
    if (!draft) return

    setSending(true)
    try {
      await saveData(data)
      const body = await solicitudApiRequest<{ numero: string; emailEnviado: boolean; emailSolicitanteEnviado?: boolean }>(`/api/solicitudes/ingreso/${draft.id}/enviar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ datos: data, editRevision: editRevision.current, firmaApellidos: signerApellidos, firmaNombres: signerNombres, firmaImagen: signature, aceptaDeclaracion: accepted }),
      }, 'No se pudo enviar la solicitud.')
      if (typeof body.numero !== 'string' || !body.numero.trim()) {
        throw new SolicitudApiError('No se pudo confirmar el envío. Conservamos la referencia de tu borrador; verificá el estado con ACAV antes de volver a enviar.', 200, 'INVALID_API_RESPONSE')
      }
      setSuccess({
        id: draft.id,
        numero: body.numero,
        emailEnviado: body.emailEnviado,
        emailSolicitanteEnviado: body.emailSolicitanteEnviado === true,
      })
      if (!solicitudId) clearDraftCredentials()
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'No se pudo enviar la solicitud. Tus datos guardados siguen disponibles para reintentar.')
    } finally {
      setSending(false)
    }
  }

  async function openReviewDocument(slot: DocumentoIngreso) {
    if (!draft) return
    setFormError('')
    const tab = window.open('about:blank', '_blank')
    if (!tab) { setFormError('El navegador bloqueó la nueva pestaña. Permitila para abrir el archivo.'); return }
    tab.opener = null
    try {
      tab.location.replace(await getSavedDocumentUrl(draft.id, slot, true, admin))
    } catch (error) {
      tab.close()
      setFormError(error instanceof Error ? error.message : 'No se pudo abrir el archivo.')
    }
  }

  if (loading) return <Skeleton />
  if (formError && !draft) {
    return <div className="rounded-[22px] border border-red-200 bg-red-50 p-6 text-center">
      <p role="alert" className="text-sm font-semibold text-red-700">{formError}</p>
      <button type="button" onClick={() => { initPromise.current = null; setFormError(''); setLoading(true); setInitializationAttempt((current) => current + 1) }} className="mt-4 rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 shadow-sm">Reintentar</button>
    </div>
  }
  if (success) {
    return (
      <div className="rounded-[24px] border border-emerald-200 bg-emerald-50 px-6 py-12 text-center md:px-12">
        <FiCheckCircle className="mx-auto text-4xl text-emerald-600" />
        <p className="mt-4 text-xs font-bold uppercase tracking-widest text-emerald-700">Solicitud enviada</p>
        <h3 className="mt-2 text-2xl font-bold text-slate-900">¡Recibimos tu solicitud!</h3>
        <p className="mx-auto mt-3 max-w-xl text-sm leading-7 text-slate-600">Tu trámite quedó registrado con el número <strong>{success.numero}</strong>. {success.emailEnviado ? 'El primer aval recibirá un correo con un enlace seguro para continuar.' : 'El equipo de ACAV revisará el trámite y gestionará el envío del enlace al primer aval.'}</p>
        <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-slate-600">
          {success.emailSolicitanteEnviado
            ? `Enviamos un resumen al correo principal de la agencia: ${data.email}.`
            : `No pudimos enviar el resumen al correo ${data.email}. Revisá la dirección o contactá a ACAV.`}
        </p>
        <Link href={rutaReportarIngreso(success.id)} className="mt-5 inline-flex rounded-full border border-emerald-200 bg-white px-5 py-2.5 text-sm font-semibold text-primary-700 hover:underline">Detecté un error</Link>
        <div className="mx-auto mt-7 max-w-md rounded-2xl bg-white p-4 text-left text-sm text-slate-600 shadow-sm">
          <p className="font-semibold text-slate-800">Próximos pasos</p>
          <ol className="mt-3 space-y-2">
            <li className="flex gap-2"><span className="font-bold text-primary-600">1.</span> Aval 1 revisa y firma desde su email.</li>
            <li className="flex gap-2"><span className="font-bold text-primary-600">2.</span> Aval 2 recibe su invitación cuando firme el primero.</li>
            <li className="flex gap-2"><span className="font-bold text-primary-600">3.</span> Al finalizar, todas las partes reciben el expediente.</li>
          </ol>
        </div>
      </div>
    )
  }

  return (
    <div id="solicitud" className="scroll-mt-24">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-primary-600">Tu trámite</p>
          <p className="mt-1 text-xs text-slate-500">Trámite {draft?.numero} · {admin ? 'Edición administrativa' : solicitudId ? 'Corrección privada' : 'Borrador privado'}</p>
        </div>
        <div className="inline-flex items-center gap-2 text-xs text-slate-500" aria-live="polite">
          {saveError ? <span className="text-red-600">No se pudo guardar automáticamente</span> : saved ? <><FiCheck className="text-emerald-600" /> Guardado</> : <><FiSave /> Cambios pendientes de guardar…</>}
        </div>
      </div>
      {motivo ? <p className="mb-5 rounded-xl bg-primary-50 p-4 text-sm text-primary-900"><strong>Motivo:</strong> {motivo}</p> : null}

      <div className="mb-5 rounded-2xl border border-slate-200 bg-white p-4 md:p-5">
        <div className="mb-3 flex items-center justify-between text-xs font-semibold text-slate-500"><span>Paso {step + 1} de {STEPS.length}</span><span>{Math.round(progress)}%</span></div>
        <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-primary-500 transition-all duration-500" style={{ width: `${progress}%` }} /></div>
        <ol className="grid grid-cols-5 gap-1" aria-label="Progreso del formulario">
          {STEPS.map((label, index) => (
            <li key={label} className={`text-center text-[10px] font-semibold sm:text-xs ${index === step ? 'text-primary-700' : index < step ? 'text-emerald-700' : 'text-slate-400'}`}>
              <span className={`mx-auto mb-1 flex size-7 items-center justify-center rounded-full text-xs ${index < step ? 'bg-emerald-100' : index === step ? 'bg-primary-100' : 'bg-slate-100'}`}>{index < step ? <FiCheck /> : index + 1}</span>
              <span className="hidden sm:block">{admin && index === 4 ? 'Revisión' : label}</span>
            </li>
          ))}
        </ol>
      </div>

      <div className="rounded-[22px] border border-slate-200 bg-white p-5 shadow-sm sm:p-7 md:p-9">
        <div id="solicitud-error" aria-live="assertive">
          {formError ? <div className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700" role="alert">{formError}</div> : null}
          {saveError ? <div className="mb-5 flex items-start gap-2 rounded-xl bg-amber-50 px-4 py-3 text-xs text-amber-800"><FiSave className="mt-0.5 shrink-0" />{saveError}. No cierres la página; podés reintentar al avanzar.</div> : null}
        </div>

        {step === 0 ? (
          <section aria-labelledby="step-agencia">
            <h3 id="step-agencia" className="text-xl font-bold text-slate-900">Información de la agencia</h3>
            <p className="mt-2 text-sm leading-6 text-slate-500">Completá los datos institucionales y fiscales de la agencia solicitante.</p>
            <div className="mt-6 grid gap-5 sm:grid-cols-2">
              <SelectField label="Tipo de asociado" value={data.categoria} onChange={(value) => setField('categoria', value as DatosIngreso['categoria'])} options={[{ value: 'Activo', label: 'Asociado activo' }, { value: 'Adherente', label: 'Asociado adherente' }, { value: 'Honorario', label: 'Asociado honorario' }]} error={errors.categoria} />
              <TextField label="Razón social" value={data.razonSocial} onChange={(value) => setField('razonSocial', value)} error={errors.razonSocial} placeholder="Razón social registrada" />
              <TextField label="Designación comercial" value={data.designacionComercial} onChange={(value) => setField('designacionComercial', value)} error={errors.designacionComercial} />
              <TextField label="Actividad principal" value={data.actividadPrincipal} onChange={(value) => setField('actividadPrincipal', value)} error={errors.actividadPrincipal} />
              <TextField label="Legajo" value={data.legajo} onChange={(value) => setField('legajo', value)} error={errors.legajo} />
              <TextField label="CUIT" value={formatCuit(data.cuit)} onChange={(value) => setField('cuit', value.replace(/\D/g, '').slice(0, 11))} error={errors.cuit} placeholder="XX-XXXXXXXX-X" inputMode="numeric" hint="Se valida el dígito verificador." />
              <TextField label="Domicilio físico" value={data.domicilioFisico} onChange={(value) => setField('domicilioFisico', value)} error={errors.domicilioFisico} placeholder="Calle, número, piso, depto, CP y localidad" />
              <SelectField label="¿Es franquicia?" value={data.esFranquicia} onChange={(value) => setField('esFranquicia', value as DatosIngreso['esFranquicia'])} options={[{ value: 'Sí', label: 'Sí' }, { value: 'No', label: 'No' }]} error={errors.esFranquicia} />
              <SelectField label="¿Es sucursal?" value={data.esSucursal} onChange={(value) => setField('esSucursal', value as DatosIngreso['esSucursal'])} options={[{ value: 'Sí', label: 'Sí' }, { value: 'No', label: 'No' }]} error={errors.esSucursal} />
              <SelectField label="¿Posee sucursales?" value={data.poseeSucursales} onChange={(value) => {
                setField('poseeSucursales', value as DatosIngreso['poseeSucursales'])
                if (value === 'No') setField('cantidadSucursales', '0')
                else if (data.cantidadSucursales === '0') setField('cantidadSucursales', '')
              }} options={[{ value: 'Sí', label: 'Sí' }, { value: 'No', label: 'No' }]} error={errors.poseeSucursales} />
              {data.poseeSucursales === 'Sí' ? (
                <TextField label="Cantidad de sucursales" value={data.cantidadSucursales} onChange={(value) => setField('cantidadSucursales', value.replace(/\D/g, '').slice(0, 3))} error={errors.cantidadSucursales} inputMode="numeric" hint="Indicá cuántas sucursales posee la agencia." />
              ) : null}
              <TextField label="Empleados en Córdoba" value={data.empleadosCordoba} onChange={(value) => setField('empleadosCordoba', value.replace(/\D/g, '').slice(0, 5))} required={false} error={errors.empleadosCordoba} inputMode="numeric" />
              <SelectField label="Condición ante el IVA" value={data.condicionIva} onChange={(value) => setField('condicionIva', value)} options={[
                { value: 'Responsable Inscripto', label: 'Responsable Inscripto' }, { value: 'Exento', label: 'Exento' },
                { value: 'Monotributista', label: 'Monotributista' }, { value: 'No Responsable', label: 'No Responsable' }, { value: 'Otro', label: 'Otro' },
              ]} error={errors.condicionIva} />
              <TextField label="WhatsApp principal" value={data.whatsapp} onChange={(value) => setField('whatsapp', value)} error={errors.whatsapp} placeholder="3512345678" inputMode="tel" hint="Código de área sin 0 y sin 15." />
              <TextField label="Email principal" value={data.email} onChange={(value) => setField('email', value)} error={errors.email} type="email" placeholder="agencia@ejemplo.com.ar" />
              <TextField label="Sitio web" value={data.sitioWeb} onChange={(value) => setField('sitioWeb', value)} error={errors.sitioWeb} placeholder="https://www.ejemplo.com.ar" />
              {REDES_SOCIALES_CAMPOS.map(({ key, label }) => (
                <TextField
                  key={key}
                  label={label}
                  value={data.redesSociales[key]}
                  onChange={(value) => setRedSocial(key, value)}
                  required={false}
                  error={errors[`redesSociales.${key}`]}
                  placeholder="@usuario o URL del perfil"
                />
              ))}
              <p className="text-xs leading-5 text-slate-500 sm:col-span-2">Las redes son opcionales. Podés escribir @usuario o pegar el enlace completo del perfil.</p>
            </div>
          </section>
        ) : null}

        {step === 1 ? (
          <section aria-labelledby="step-personas">
            <h3 id="step-personas" className="text-xl font-bold text-slate-900">Titulares y representantes</h3>
            <p className="mt-2 text-sm leading-6 text-slate-500">El Titular 2, el Delegado y el Subdelegado son opcionales. Si completás los datos de una persona, completá todos sus campos.</p>
            <div className="mt-6 space-y-6">
              {data.titulares.map((person, index) => {
                const hasData = Object.values(person).some((value) => value.trim())
                const required = index === 0 || hasData
                return (
                  <div key={index} className="rounded-2xl bg-slate-50 p-4 sm:p-5">
                    <h4 className="font-bold text-slate-800">Titular {index + 1}{index === 1 ? ' (opcional)' : ''}</h4>
                    <div className="mt-4 grid gap-4 sm:grid-cols-2">
                      <TextField label="Nombres" value={person.nombres} onChange={(value) => setPersona(index as 0 | 1, 'nombres', value)} required={required} error={errors[`titulares.${index}.nombres`]} />
                      <TextField label="Apellidos" value={person.apellidos} onChange={(value) => setPersona(index as 0 | 1, 'apellidos', value)} required={required} error={errors[`titulares.${index}.apellidos`]} />
                      <FechaArgentina value={person.fechaNacimiento} onChange={(value) => setPersona(index as 0 | 1, 'fechaNacimiento', value)} required={required} error={errors[`titulares.${index}.fechaNacimiento`]} />
                      <TextField label="DNI" value={person.dni} onChange={(value) => setPersona(index as 0 | 1, 'dni', value.replace(/\D/g, '').slice(0, 8))} required={required} error={errors[`titulares.${index}.dni`]} inputMode="numeric" />
                      <TextField label="Celular" value={person.telefono} onChange={(value) => setPersona(index as 0 | 1, 'telefono', value)} required={required} error={errors[`titulares.${index}.telefono`]} inputMode="tel" />
                      <TextField label="Email" type="email" value={person.email} onChange={(value) => setPersona(index as 0 | 1, 'email', value)} required={required} error={errors[`titulares.${index}.email`]} />
                      <TextField label="Profesión / ocupación" value={person.ocupacion} onChange={(value) => setPersona(index as 0 | 1, 'ocupacion', value)} required={required} error={errors[`titulares.${index}.ocupacion`]} />
                    </div>
                  </div>
                )
              })}
              {(['delegado', 'subdelegado'] as const).map((role) => {
                const hasData = Object.values(data[role]).some((value) => value.trim())
                return (
                  <div key={role} className="rounded-2xl bg-slate-50 p-4 sm:p-5">
                    <h4 className="font-bold capitalize text-slate-800">{role === 'delegado' ? 'Delegado ante ACAV (opcional)' : 'Subdelegado ante ACAV (opcional)'}</h4>
                    <div className="mt-4 grid gap-4 sm:grid-cols-2">
                      <TextField label="Nombres" value={data[role].nombres} onChange={(value) => setRepresentante(role, 'nombres', value)} required={hasData} error={errors[`${role}.nombres`]} />
                      <TextField label="Apellidos" value={data[role].apellidos} onChange={(value) => setRepresentante(role, 'apellidos', value)} required={hasData} error={errors[`${role}.apellidos`]} />
                      <TextField label="DNI" value={data[role].dni} onChange={(value) => setRepresentante(role, 'dni', value.replace(/\D/g, '').slice(0, 8))} required={hasData} error={errors[`${role}.dni`]} inputMode="numeric" />
                      <TextField label="Celular" value={data[role].telefono} onChange={(value) => setRepresentante(role, 'telefono', value)} required={hasData} error={errors[`${role}.telefono`]} inputMode="tel" />
                      <TextField label="Email" type="email" value={data[role].email} onChange={(value) => setRepresentante(role, 'email', value)} required={hasData} error={errors[`${role}.email`]} />
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        ) : null}

        {step === 2 ? (
          <section aria-labelledby="step-avales">
            <h3 id="step-avales" className="text-xl font-bold text-slate-900">Avales de asociados</h3>
            <p className="mt-2 text-sm leading-6 text-slate-500">Cada aval recibirá un enlace de un solo uso para revisar y firmar en su turno.</p>
            <div className="mt-6 grid gap-4">
              {data.avales.map((aval, index) => (
                <div key={index} className="rounded-2xl border border-slate-200 p-4 sm:p-5">
                  <h4 className="font-bold text-slate-800">Aval {index + 1}</h4>
                  <div className="mt-4 grid gap-4 sm:grid-cols-2">
                    <TextField label="Nombre de la agencia" value={aval.agencia} onChange={(value) => setAval(index as 0 | 1, 'agencia', value)} error={errors[`avales.${index}.agencia`]} />
                    <TextField label="Email del aval" type="email" value={aval.email} onChange={(value) => setAval(index as 0 | 1, 'email', value)} error={errors[`avales.${index}.email`]} />
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-4 rounded-xl bg-blue-50 px-4 py-3 text-xs leading-5 text-blue-800">Los emails de ambos avales deben ser diferentes entre sí y del email principal de la agencia.</p>
          </section>
        ) : null}

        {step === 3 && draft ? (
          <section aria-labelledby="step-documentos">
            <h3 id="step-documentos" className="text-xl font-bold text-slate-900">Documentación requerida</h3>
            <p className="mt-2 text-sm leading-6 text-slate-500">Adjuntá los documentos solicitados para completar tu inscripción.</p>
            <div className="mt-5 flex items-center justify-between rounded-xl bg-primary-50 px-4 py-3 text-sm">
              <span className="font-semibold text-primary-900">Obligatorios cargados</span><span className="font-bold text-primary-700">{requiredDocumentCount} / {DOCUMENTOS_OBLIGATORIOS.length}</span>
            </div>
            <p className="mt-2 text-xs text-slate-500">También podés adjuntar los DNI del Titular 2 y del Subdelegado, pero son opcionales ({optionalDocumentCount}/{DOCUMENTOS_OPCIONALES.length} cargados).</p>
            <div className="mt-5 space-y-6">
              <div>
                <h4 className="mb-3 font-bold text-slate-800">DNI — frente y dorso</h4>
                <div className="grid gap-3 sm:grid-cols-2">
                  {DOCUMENTOS_INGRESO.slice(0, 8).map((slot) => (
                    <div key={slot}>
                      <PrivateDocumentInput solicitudId={draft.id} slot={slot} label={ETIQUETAS_DOCUMENTO[slot]} dni value={documents[slot]}
                        admin={admin} locked={documentBusy || sending} optional={!DOCUMENTOS_OBLIGATORIOS.includes(slot)}
                        getRevision={() => editRevision.current} onBusy={setDocumentBusy}
                        onChange={(value, revision) => { editRevision.current = revision; setDocuments((current) => ({ ...current, [slot]: value })) }} />
                      {errors[`documentos.${slot}`] ? <p className="mt-1 text-xs text-red-600">{errors[`documentos.${slot}`]}</p> : null}
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <h4 className="mb-3 font-bold text-slate-800">Documentación de la agencia</h4>
                <div className="grid gap-3 sm:grid-cols-2">
                  {DOCUMENTOS_INGRESO.slice(8).map((slot) => (
                    <div key={slot}>
                      <PrivateDocumentInput solicitudId={draft.id} slot={slot} label={ETIQUETAS_DOCUMENTO[slot]} value={documents[slot]}
                        admin={admin} locked={documentBusy || sending} getRevision={() => editRevision.current} onBusy={setDocumentBusy}
                        onChange={(value, revision) => { editRevision.current = revision; setDocuments((current) => ({ ...current, [slot]: value })) }} />
                      {errors[`documentos.${slot}`] ? <p className="mt-1 text-xs text-red-600">{errors[`documentos.${slot}`]}</p> : null}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>
        ) : null}

        {step === 4 ? (
          <section aria-labelledby="step-revision">
            <h3 id="step-revision" className="text-xl font-bold text-slate-900">{admin ? 'Revisá la solicitud' : 'Revisá y firmá la solicitud'}</h3>
            <p className="mt-2 text-sm leading-6 text-slate-500">{admin ? 'Podés guardar estos cambios. Solo el solicitante puede firmar y enviar el trámite.' : 'Confirmá tus datos y completá la firma para enviar la solicitud.'}</p>
            <div className="mt-5 grid items-start gap-3 lg:grid-cols-3">
              <ReviewCard title="Agencia" onEdit={() => setStep(0)}>
                <p className="font-semibold text-slate-800">{data.razonSocial || '—'}</p>
                <p>{data.designacionComercial || '—'}</p>
                <p>{data.categoria} · Legajo {data.legajo}</p>
                <p>{data.email}</p>
                <p>CUIT {formatCuit(data.cuit)}</p>
              </ReviewCard>
              <ReviewCard title="Personas" onEdit={() => setStep(1)}>
                <ul className="space-y-2">
                  {data.titulares.map((person, index) => (
                    <li key={index}><span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">Titular {index + 1}</span>{nombreCompleto(person) || '—'}</li>
                  ))}
                  <li><span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">Delegado</span>{nombreCompleto(data.delegado) || '—'}</li>
                  <li><span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">Subdelegado</span>{nombreCompleto(data.subdelegado) || '—'}</li>
                </ul>
              </ReviewCard>
              <ReviewCard title="Agencias y correos de los avales" onEdit={() => setStep(2)}>
                <ul className="space-y-3">
                  {data.avales.map((aval, index) => (
                    <li key={index} className="min-w-0">
                      <span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">Aval {index + 1}</span>
                      <span className="block font-medium text-slate-700">{aval.agencia || '—'}</span>
                      <span className="block break-all text-xs font-semibold text-slate-700">{aval.email || 'Correo sin completar'}</span>
                    </li>
                  ))}
                </ul>
              </ReviewCard>
            </div>

            <div className="mt-3">
              <ReviewCard title="Documentación" badge={`${requiredDocumentCount}/${DOCUMENTOS_OBLIGATORIOS.length} obligatorios · ${optionalDocumentCount} opcionales`} onEdit={() => setStep(3)}>
                <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
                  {DOCUMENTOS_INGRESO.map((slot) => (
                    <li key={slot} className="grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] items-start gap-2">
                      <span className={`mt-0.5 flex size-4 items-center justify-center rounded-full ${documents[slot] ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-400'}`}>
                        {documents[slot] ? <FiCheck className="text-[11px]" aria-hidden="true" /> : <span className="size-1 rounded-full bg-current" />}
                      </span>
                      <div className="min-w-0 text-sm leading-5 text-slate-600">
                        <span>{ETIQUETAS_DOCUMENTO[slot]}</span>
                        {documents[slot] ? <>
                          <p className="break-all text-xs font-semibold text-slate-800">{documents[slot]?.nombre}</p>
                          <button type="button" className="text-xs font-semibold text-primary-700 underline" onClick={() => void openReviewDocument(slot)} aria-label={`Abrir ${ETIQUETAS_DOCUMENTO[slot]}`}>Abrir archivo</button>
                        </> : <p className="text-xs text-slate-500">Sin adjuntar</p>}
                      </div>
                    </li>
                  ))}
                </ul>
              </ReviewCard>
            </div>

            {!admin ? <label className="mt-4 flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
              <input type="checkbox" checked={revisionConfirmada} onChange={(event) => setRevisionConfirmada(event.target.checked)} className="mt-0.5 size-4 shrink-0 rounded border-slate-300 text-primary-600" />
              <span>Revisé que los archivos sean correctos y que los correos de la agencia y de ambos avales estén bien escritos.</span>
            </label> : null}

            {!admin ? <div className="mt-5 overflow-hidden rounded-2xl border border-slate-200 bg-white">
              <div className="border-b border-slate-100 px-4 py-4 sm:px-5">
                <p className="text-[11px] font-bold uppercase tracking-wide text-primary-600">Firma</p>
                <h4 className="mt-1 text-base font-bold text-slate-900">Datos de quien firma</h4>
                <p className="mt-1 text-sm leading-6 text-slate-500">La persona indicada debe firmar la solicitud.</p>
              </div>
              <div className="space-y-5 p-4 sm:p-5">
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextField label="Nombres" value={signerNombres} onChange={setSignerNombres} placeholder="Nombres" />
                  <TextField label="Apellidos" value={signerApellidos} onChange={setSignerApellidos} placeholder="Apellidos" />
                  <p className="text-xs leading-5 text-slate-500 sm:col-span-2">La firma queda asociada al nombre completo y se registra con fecha, hora, IP y navegador.</p>
                </div>
                <SignaturePad value={signature} onChange={setSignature} label="Firma manuscrita" />
                <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 text-sm leading-6 transition ${accepted ? 'border-primary-200 bg-primary-50/60 text-slate-700' : 'border-slate-200 bg-slate-50 text-slate-600'}`}>
                  <input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} className="mt-1 size-4 shrink-0 rounded border-slate-300 text-primary-600 focus:ring-primary-500" />
                  <span>Declaro que la información y documentación aportadas son correctas, solicito el ingreso a ACAV y acepto que esta firma manuscrita electrónica se incorpore al expediente digital. También autorizo el tratamiento de los datos para gestionar este trámite.</span>
                </label>
              </div>
            </div> : null}
          </section>
        ) : null}

        <div className="mt-8 flex flex-col-reverse gap-3 border-t border-slate-100 pt-6 sm:flex-row sm:items-center sm:justify-between">
          {step > 0 ? (
            <button type="button" disabled={sending || documentBusy} onClick={() => { setStep((current) => Math.max(0, current - 1)); setFormError(''); setErrors({}) }} className="inline-flex h-12 items-center justify-center gap-2 rounded-full border border-slate-200 px-6 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"><FiArrowLeft /> Volver</button>
          ) : <span className="hidden text-xs text-slate-400 sm:block">Los campos con * son obligatorios.</span>}
          {admin ? <button type="button" disabled={sending || documentBusy} onClick={() => void saveAndExit()} className="inline-flex h-12 items-center justify-center gap-2 rounded-full border border-primary-100 px-6 text-sm font-bold text-primary-700 disabled:opacity-50"><FiSave /> Guardar y salir</button> : null}
          {step < STEPS.length - 1 ? (
            <button type="button" disabled={sending || documentBusy} onClick={() => void nextStep()} className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-accent-500 px-7 text-sm font-bold text-white shadow-[0_12px_28px_rgba(249,73,16,0.25)] transition hover:-translate-y-0.5 hover:bg-accent-600 disabled:opacity-50">Guardar y continuar <FiArrowRight /></button>
          ) : !admin ? (
            <button type="button" onClick={() => void sendApplication()} disabled={sending} className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-accent-500 px-7 text-sm font-bold text-white shadow-[0_12px_28px_rgba(249,73,16,0.25)] transition hover:-translate-y-0.5 hover:bg-accent-600 disabled:cursor-wait disabled:opacity-60">
              {sending ? <><FiLoader className="animate-spin" /> Validando y enviando…</> : <><FiSend /> Enviar solicitud</>}
            </button>
          ) : null}
        </div>
        {step === 4 && !admin ? <p className="mt-3 text-center text-xs text-slate-400">Al enviar se inicia el circuito de firmas: solicitante → Aval 1 → Aval 2.</p> : null}
      </div>
    </div>
  )
}

function ReviewCard({ title, badge, onEdit, children }: { title: string; badge?: string; onEdit: () => void; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h4 className="text-sm font-bold text-slate-800">{title}</h4>
          {badge ? <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-700">{badge}</span> : null}
        </div>
        <button type="button" onClick={onEdit} className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-primary-700 transition hover:bg-primary-50">Editar</button>
      </div>
      <div className="break-words text-xs leading-5 text-slate-600">{children}</div>
    </div>
  )
}
