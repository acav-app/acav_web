import 'server-only'

import { createHash, randomBytes } from 'node:crypto'
import { PNG } from 'pngjs'
import type { DocumentSnapshot, Transaction } from 'firebase-admin/firestore'

import { solicitudesDb, FieldValue, Timestamp } from './firestore'
import { confirmarSubidaSolicitud, crearSubidaSolicitud, deleteSolicitudFile, signedSolicitudDownload } from './storage'

import { borradorIngresoSchema, normalizarDatosIngreso } from './schema'
import { DraftAccessError } from './draft-errors'
import { MENSAJE_INSCRIPCIONES_PAUSADAS } from './availability'
import { BANDEJA_INGRESO, categoriaIngreso, estadoVisibleIngreso, type BandejaIngreso, type ConteosIngreso } from './bandeja'
import { esReportePrioritario, prioridadReportesIngreso, type OrigenReporteIngreso, type ReporteIngreso, type ReportesIngreso, type TipoReporteIngreso } from './reportes'
import {
  DATOS_INGRESO_VACIOS,
  DOCUMENTOS_INGRESO,
  DOCUMENTOS_OBLIGATORIOS,
  migrarDatosIngreso,
  nombreCompleto,
  type DatosIngreso,
  type DocumentoGuardado,
  type DocumentoIngreso,
  type FirmaGuardada,
  type SolicitudIngreso,
  type SolicitudIngresoResumen,
  type VersionIngreso,
} from './types'

export const SOLICITUDES_INGRESO_COLLECTION = 'solicitudes_ingreso'
const BORRADOR_VIGENCIA_DIAS = 30
const INVITACION_VIGENCIA_DIAS = 10
export const CORRECCION_VIGENCIA_DIAS = 10
const REPORTE_VIGENCIA_MS = 30 * 60 * 1000
const REPORTE_REENVIO_MS = 5 * 60 * 1000
// Keep three captured signatures comfortably below Firestore's 1 MiB document limit.
const MAX_FIRMA_BYTES = 128 * 1024

interface StoredInvite {
  hash: string
  expiresAt: string
  usedAt?: string | null
}

interface StoredSolicitudIngreso extends VersionIngreso {
  id: string
  numero: string
  estado: string
  datos: DatosIngreso
  documentos: Partial<Record<DocumentoIngreso, DocumentoGuardado>>
  firmas: Partial<Record<'solicitante' | 'aval1' | 'aval2', FirmaGuardada>>
  pdfKey: string
  notas: string
  createdAt: unknown
  updatedAt: unknown
  expiresAt: string | null
  notificaciones: SolicitudIngreso['notificaciones']
  draftHash?: string
  draftExpiresAt?: string
  editRevision?: number
  editLinkHash?: string
  emailCorreccion?: string
  ultimaVersion?: number
  reportes?: ReportesIngreso
  verificacionReporte?: { hash?: string; emitido: number; vence: number }
  eliminando?: boolean
  invites?: Partial<Record<'aval1' | 'aval2', StoredInvite>>
  pendingUploads?: Partial<Record<DocumentoIngreso, { key: string; contentType: string; size: number; expiresAt: string }>>
}

function collection() {
  return solicitudesDb().collection(SOLICITUDES_INGRESO_COLLECTION)
}

function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

function validarTokenAval(token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('El enlace de firma es inválido, ya se usó o venció.')
}

function tokenSeguro() {
  return randomBytes(32).toString('base64url')
}

function fecha(days: number) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
}

function asIso(value: unknown): string | null {
  if (value instanceof Timestamp) return value.toDate().toISOString()
  if (value instanceof Date) return value.toISOString()
  return typeof value === 'string' ? value : null
}

function asStored(data: Record<string, unknown>, id: string): StoredSolicitudIngreso {
  const firmas = (data.firmas as StoredSolicitudIngreso['firmas']) ?? {}
  // Older bandejas persisted expired, never-submitted drafts as VENCIDO.
  const legacyDraft = data.estado === 'VENCIDO' && data.draftExpiresAt && !data.revision && !firmas.solicitante
  return {
    ...(data as unknown as StoredSolicitudIngreso),
    id,
    numero: typeof data.numero === 'string' ? data.numero : `ACAV-${id.slice(0, 8).toUpperCase()}`,
    estado: !legacyDraft && typeof data.estado === 'string' ? data.estado : 'BORRADOR',
    datos: migrarDatosIngreso(data.datos),
    documentos: (data.documentos as StoredSolicitudIngreso['documentos']) ?? {},
    firmas,
    pdfKey: typeof data.pdfKey === 'string' ? data.pdfKey : '',
    notas: typeof data.notas === 'string' ? data.notas : '',
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
    notificaciones: (data.notificaciones as StoredSolicitudIngreso['notificaciones']) ?? {},
  }
}

function publicRecord(stored: StoredSolicitudIngreso, now = Date.now()): SolicitudIngreso {
  return {
    id: stored.id,
    numero: stored.numero,
    estado: estadoVisibleIngreso(stored.estado as SolicitudIngreso['estado'], stored.expiresAt, stored.draftExpiresAt, now),
    datos: stored.datos,
    documentos: stored.documentos,
    firmas: stored.firmas,
    pdfKey: stored.pdfKey,
    notas: stored.notas,
    reportes: stored.reportes,
    createdAt: asIso(stored.createdAt),
    updatedAt: asIso(stored.updatedAt),
    expiresAt: stored.estado === 'EN_CORRECCION' ? stored.draftExpiresAt ?? null : stored.expiresAt,
    notificaciones: stored.notificaciones,
    ...versionPublica(stored),
  }
}

function versionPublica(stored: VersionIngreso): VersionIngreso {
  return {
    version: stored.version ?? 1,
    revision: stored.revision,
    siguienteId: stored.siguienteId,
    tieneHistorial: stored.tieneHistorial,
    estadoAnterior: stored.estadoAnterior,
    correoCorreccion: stored.correoCorreccion,
  }
}

function assertDraft(stored: StoredSolicitudIngreso, token: string, admin = false) {
  if (stored.eliminando) throw new DraftAccessError('Esta solicitud fue dada de baja y ya no está disponible.', 'DRAFT_NOT_FOUND', 410)
  if (admin && ['BORRADOR', 'EN_CORRECCION'].includes(stored.estado)) return
  if (!token || !stored.draftHash || stored.draftHash !== hashToken(token)) throw new DraftAccessError('No hay un acceso válido en este navegador. Si estás corrigiendo una solicitud, pedile un enlace nuevo a ACAV.', 'DRAFT_ACCESS_DENIED', 401)
  if (!stored.draftExpiresAt || Date.parse(stored.draftExpiresAt) <= Date.now()) throw new DraftAccessError(stored.revision ? 'El acceso venció. Pedile un enlace nuevo a ACAV.' : 'El borrador venció. Iniciá una nueva solicitud.', 'DRAFT_EXPIRED', 410)
  if (!['BORRADOR', 'EN_CORRECCION'].includes(stored.estado)) throw new DraftAccessError('Esta solicitud ya fue enviada y no admite cambios.', 'DRAFT_ALREADY_SUBMITTED', 409)
}

function assertEditRevision(stored: StoredSolicitudIngreso, expected: unknown, admin = false) {
  const current = stored.editRevision ?? 0
  if ((expected !== undefined || admin || stored.revision || current > 0) && expected !== current) {
    throw new DraftAccessError('Otra sesión modificó el trámite. Anotá tus cambios y recargá el formulario antes de continuar.', 'EDIT_CONFLICT', 409)
  }
  return current
}

export async function crearBorradorIngreso() {
  const ref = collection().doc()
  const token = tokenSeguro()
  const numero = `ACAV-${new Date().getFullYear()}-${ref.id.slice(0, 6).toUpperCase()}`
  await ref.set({
    id: ref.id,
    numero,
    estado: 'BORRADOR',
    datos: DATOS_INGRESO_VACIOS,
    documentos: {},
    firmas: {},
    pdfKey: '',
    notas: '',
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    expiresAt: null,
    notificaciones: {},
    draftHash: hashToken(token),
    draftExpiresAt: fecha(BORRADOR_VIGENCIA_DIAS),
  })
  return { id: ref.id, numero, token }
}

export async function obtenerBorradorIngreso(id: string, token: string, admin = false) {
  const ref = collection().doc(id)
  return solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) throw new DraftAccessError('El borrador ya no está disponible.', 'DRAFT_NOT_FOUND', 404)
    const stored = asStored(snapshot.data() as Record<string, unknown>, snapshot.id)
    assertDraft(stored, token, admin)
    // Resuming a valid draft is activity, even before the next autosave.
    transaction.update(ref, { updatedAt: FieldValue.serverTimestamp() })
    return { id, numero: stored.numero, datos: stored.datos, documentos: stored.documentos, borradorExpira: stored.draftExpiresAt, editRevision: stored.editRevision ?? 0, motivo: stored.revision?.motivo, tipo: stored.revision?.tipo }
  })
}

export async function guardarDatosBorrador(id: string, token: string, input: unknown, expected?: unknown, admin = false) {
  const parsed = borradorIngresoSchema.parse(input)
  const serialized = JSON.stringify(parsed)
  if (serialized.length > 60_000) throw new Error('Los datos del borrador superan el tamaño permitido.')
  const ref = collection().doc(id)
  return solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) throw new DraftAccessError('El borrador ya no está disponible.', 'DRAFT_NOT_FOUND', 404)
    const stored = asStored(snapshot.data() as Record<string, unknown>, snapshot.id)
    assertDraft(stored, token, admin)
    const current = assertEditRevision(stored, expected, admin)
    const datos = mergeDraftData(stored.datos, parsed as unknown as Partial<DatosIngreso>)
    const editRevision = JSON.stringify(datos) === JSON.stringify(stored.datos) ? current : current + 1
    transaction.update(ref, { datos, editRevision, updatedAt: FieldValue.serverTimestamp() })
    return { ok: true, editRevision }
  })
}

function mergeDraftData(existing: DatosIngreso, patch: Partial<DatosIngreso>): DatosIngreso {
  const merged = { ...existing, ...patch }
  if (patch.titulares) merged.titulares = patch.titulares.map((item, index) => ({ ...existing.titulares[index], ...item })) as DatosIngreso['titulares']
  if (patch.delegado) merged.delegado = { ...existing.delegado, ...patch.delegado }
  if (patch.subdelegado) merged.subdelegado = { ...existing.subdelegado, ...patch.subdelegado }
  if (patch.avales) merged.avales = patch.avales.map((item, index) => ({ ...existing.avales[index], ...item })) as DatosIngreso['avales']
  return migrarDatosIngreso(merged)
}

export async function iniciarSubidaDocumento(input: {
  id: string
  token: string
  slot: DocumentoIngreso
  contentType: string
  size: number
  admin?: boolean
  editRevision?: unknown
}) {
  const ref = collection().doc(input.id)
  const snapshot = await ref.get()
  if (!snapshot.exists) throw new Error('El borrador no existe o el acceso venció.')
  const stored = asStored(snapshot.data() as Record<string, unknown>, snapshot.id)
  assertDraft(stored, input.token, input.admin)
  assertEditRevision(stored, input.editRevision, input.admin)
  const upload = await crearSubidaSolicitud({ solicitudId: input.id, slot: input.slot, contentType: input.contentType, size: input.size })
  const expiresAt = new Date(Date.now() + upload.expiresIn * 1000).toISOString()
  await solicitudesDb().runTransaction(async (transaction) => {
    const fresh = await transaction.get(ref)
    if (!fresh.exists) throw new Error('El borrador no existe o el acceso venció.')
    const latest = asStored(fresh.data() as Record<string, unknown>, fresh.id)
    assertDraft(latest, input.token, input.admin)
    assertEditRevision(latest, input.editRevision, input.admin)
    transaction.update(ref, {
      [`pendingUploads.${input.slot}`]: { key: upload.key, contentType: input.contentType, size: input.size, expiresAt },
      updatedAt: FieldValue.serverTimestamp(),
    })
  })
  return upload
}

export async function confirmarDocumentoIngreso(input: {
  id: string
  token: string
  slot: DocumentoIngreso
  nombre: string
  key: string
  admin?: boolean
  editRevision?: unknown
}) {
  const ref = collection().doc(input.id)
  const snapshot = await ref.get()
  if (!snapshot.exists) throw new Error('El borrador no existe o el acceso venció.')
  const stored = asStored(snapshot.data() as Record<string, unknown>, snapshot.id)
  assertDraft(stored, input.token, input.admin)
  assertEditRevision(stored, input.editRevision, input.admin)
  const pending = stored.pendingUploads?.[input.slot]
  if (!pending || pending.key !== input.key || new Date(pending.expiresAt).getTime() < Date.now()) {
    throw new Error('La carga expiró o no corresponde a esta solicitud. Volvé a seleccionar el archivo.')
  }
  const verified = await confirmarSubidaSolicitud({
    key: pending.key,
    solicitudId: input.id,
    slot: input.slot,
    contentType: pending.contentType,
    size: pending.size,
  })
  const documento: DocumentoGuardado = {
    key: verified.key,
    nombre: input.nombre.trim().slice(0, 180),
    contentType: verified.contentType,
    size: verified.size,
    uploadedAt: new Date().toISOString(),
  }
  let result: { previousKey: string; editRevision: number }
  try {
    result = await solicitudesDb().runTransaction(async (transaction) => {
      const fresh = await transaction.get(ref)
      if (!fresh.exists) throw new Error('El borrador no existe o el acceso venció.')
      const latest = asStored(fresh.data() as Record<string, unknown>, fresh.id)
      assertDraft(latest, input.token, input.admin)
      const editRevision = assertEditRevision(latest, input.editRevision, input.admin) + 1
      if (latest.pendingUploads?.[input.slot]?.key !== input.key) throw new Error('La carga fue reemplazada. Volvé a seleccionar el archivo.')
      const previous = latest.documentos[input.slot]?.key ?? ''
      transaction.update(ref, {
        [`documentos.${input.slot}`]: documento,
        [`pendingUploads.${input.slot}`]: FieldValue.delete(),
        editRevision,
        updatedAt: FieldValue.serverTimestamp(),
      })
      return { previousKey: previous, editRevision }
    })
  } catch (error) {
    await deleteSolicitudFile(documento.key).catch((cleanupError) => console.error('[solicitud-document-orphan-cleanup]', cleanupError))
    throw error
  }
  if (result.previousKey.startsWith(`solicitudes-ingreso/${input.id}/`) && result.previousKey !== documento.key) await deleteSolicitudFile(result.previousKey).catch((error) => console.error('[delete-replaced-solicitud-document]', error))
  return { documento: { nombre: documento.nombre, contentType: documento.contentType, size: documento.size, uploadedAt: documento.uploadedAt }, editRevision: result.editRevision }
}

export async function quitarDocumentoBorrador(id: string, token: string, slot: DocumentoIngreso, expected: unknown, admin = false) {
  if (DOCUMENTOS_OBLIGATORIOS.includes(slot)) throw new Error('Los documentos obligatorios se pueden reemplazar, pero no quitar.')
  const ref = collection().doc(id)
  const { key, editRevision } = await solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) throw new Error('No se encontró el borrador.')
    const stored = asStored(snapshot.data() as Record<string, unknown>, id)
    assertDraft(stored, token, admin)
    const editRevision = assertEditRevision(stored, expected, admin) + 1
    transaction.update(ref, {
      [`documentos.${slot}`]: FieldValue.delete(),
      [`pendingUploads.${slot}`]: FieldValue.delete(),
      editRevision,
      updatedAt: FieldValue.serverTimestamp(),
    })
    return { key: stored.documentos[slot]?.key, editRevision }
  })
  if (key?.startsWith(`solicitudes-ingreso/${id}/`)) await deleteSolicitudFile(key).catch((error) => console.error('[delete-optional-solicitud-document]', error))
  return { editRevision }
}

export async function urlDocumentoIngreso(id: string, slot: DocumentoIngreso, inline = false) {
  const solicitud = await obtenerSolicitudIngreso(id)
  const stored = await collection().doc(id).get()
  if (!solicitud || !stored.exists) throw new Error('No se encontró la solicitud.')
  const documento = solicitud.documentos[slot]
  if (!documento?.key) throw new Error('El documento no está disponible.')
  if (inline && !['application/pdf', 'image/jpeg', 'image/png'].includes(documento.contentType)) {
    throw new Error('La vista previa no está disponible para este formato.')
  }
  return signedSolicitudDownload(documento.key, documento.nombre, documento.contentType, inline)
}

export async function urlDocumentoBorrador(id: string, token: string, slot: DocumentoIngreso, inline = false, admin = false) {
  const snapshot = await collection().doc(id).get()
  if (!snapshot.exists) throw new Error('El borrador no existe o el acceso venció.')
  const stored = asStored(snapshot.data() as Record<string, unknown>, snapshot.id)
  assertDraft(stored, token, admin)
  const documento = stored.documentos[slot]
  if (!documento?.key) throw new Error('El documento todavía no está cargado.')
  if (inline && !['application/pdf', 'image/jpeg', 'image/png'].includes(documento.contentType)) throw new Error('La vista previa no está disponible para este formato.')
  return signedSolicitudDownload(documento.key, documento.nombre, documento.contentType, inline)
}

export async function urlExpedienteIngreso(id: string) {
  const storedSnapshot = await collection().doc(id).get()
  if (!storedSnapshot.exists) throw new Error('No se encontró la solicitud.')
  const stored = asStored(storedSnapshot.data() as Record<string, unknown>, storedSnapshot.id)
  if (!stored.pdfKey) throw new Error('El expediente PDF todavía no está disponible.')
  return signedSolicitudDownload(stored.pdfKey, `${stored.numero}-expediente.pdf`, 'application/pdf')
}

export async function enviarSolicitudIngreso(input: {
  id: string
  token: string
  datos: unknown
  firmaApellidos: string
  firmaNombres: string
  firmaImagen: string
  aceptaDeclaracion: boolean
  ip: string
  userAgent: string
  editRevision?: unknown
  soloCorreccion?: boolean
}) {
  const datos = normalizarDatosIngreso(input.datos)
  const firmaApellidos = input.firmaApellidos.trim().slice(0, 100)
  const firmaNombres = input.firmaNombres.trim().slice(0, 100)
  if (!firmaApellidos || !firmaNombres) throw new Error('Ingresá los apellidos y nombres de quien firma por la agencia.')
  const firmaNombre = `${firmaNombres} ${firmaApellidos}`.slice(0, 160)
  if (input.aceptaDeclaracion !== true) throw new Error('Debés aceptar la declaración para enviar la solicitud.')
  const signatureBytes = validarImagenFirma(input.firmaImagen)
  const ref = collection().doc(input.id)
  const result = await solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) throw new Error('El borrador no existe o el acceso venció.')
    const stored = asStored(snapshot.data() as Record<string, unknown>, snapshot.id)
    assertDraft(stored, input.token)
    if (input.soloCorreccion && !stored.revision) throw new DraftAccessError(MENSAJE_INSCRIPCIONES_PAUSADAS, 'INSCRIPCIONES_PAUSADAS', 503)
    assertEditRevision(stored, input.editRevision)
    const missing = DOCUMENTOS_OBLIGATORIOS.filter((slot) => !stored.documentos[slot])
    if (missing.length) throw new Error(`Falta adjuntar: ${missing.map((slot) => slot.replaceAll('_', ' ')).join(', ')}.`)
    if (!stored.datos) throw new Error('Completá los datos antes de enviar la solicitud.')
    const invite = tokenSeguro()
    const firmas: StoredSolicitudIngreso['firmas'] = {
      solicitante: {
        nombre: firmaNombre,
        imagen: input.firmaImagen,
        firmadaEn: new Date().toISOString(),
        ip: input.ip.slice(0, 80),
        userAgent: input.userAgent.slice(0, 500),
      },
    }
    transaction.update(ref, {
      datos,
      estado: 'PENDIENTE_AVAL_1',
      firmas,
      draftHash: FieldValue.delete(),
      draftExpiresAt: FieldValue.delete(),
      editLinkHash: FieldValue.delete(),
      pendingUploads: FieldValue.delete(),
      expiresAt: fecha(INVITACION_VIGENCIA_DIAS),
      invites: { aval1: { hash: hashToken(invite), expiresAt: fecha(INVITACION_VIGENCIA_DIAS), usedAt: null } },
      notificaciones: { aval1: 'fallida' },
      updatedAt: FieldValue.serverTimestamp(),
    })
    return { token: invite, email: datos.avales[0].email, emailSolicitante: datos.email, numero: stored.numero, agencia: datos.razonSocial }
  })

  // `signatureBytes` validates the PNG data URL and intentionally is not persisted separately.
  void signatureBytes
  return { id: input.id, ...result }
}

export async function abrirCorreccionIngreso(id: string, motivo: string, actor: string) {
  const ref = collection().doc(id)
  const reason = motivo.trim()
  if (!reason || reason.length > 1000) throw new Error('Ingresá un motivo de hasta 1000 caracteres.')
  return solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) throw new Error('No se encontró la solicitud.')
    return abrirVersionCorreccion(transaction, snapshot, reason, actor)
  })
}

async function abrirVersionCorreccion(
  transaction: Transaction,
  snapshot: DocumentSnapshot,
  reason: string,
  actor: string,
  autoservicio?: { session: string; reporte: ReporteIngreso },
) {
  const id = snapshot.id
  const ref = snapshot.ref
  const next = collection().doc()
  const anterior = asStored(snapshot.data() as Record<string, unknown>, id)
  if (anterior.eliminando || anterior.siguienteId || !anterior.firmas.solicitante ||
    !['PENDIENTE_AVAL_1', 'PENDIENTE_AVAL_2', 'COMPLETADO_APROBADO', 'VENCIDO', 'RECHAZADA'].includes(anterior.estado)) {
    throw new Error('La solicitud ya tiene una corrección abierta o no admite esta acción.')
  }
  const tramiteId = anterior.revision?.tramiteId ?? id
  const root = collection().doc(tramiteId)
  const rootSnapshot = tramiteId === id ? snapshot : await transaction.get(root)
  if (!rootSnapshot.exists) throw new Error('No se encontró el expediente original.')
  const version = Math.max(rootSnapshot.get('ultimaVersion') ?? 1, anterior.version ?? 1) + 1
  const tipo = anterior.estado === 'COMPLETADO_APROBADO' || anterior.revision?.tipo === 'rectificacion' ? 'rectificacion' : 'correccion'
  const supersedesActive = !!anterior.revision && anterior.estado !== 'COMPLETADO_APROBADO'
  const base = collection().doc(supersedesActive ? anterior.revision!.anteriorId : id)
  if (supersedesActive) {
    const activeParent = base.id === tramiteId ? rootSnapshot : await transaction.get(base)
    if (activeParent.get('siguienteId') !== id) throw new Error('Esta versión ya no está activa.')
  }
  transaction.create(next, {
    id: next.id, numero: anterior.numero, version,
    revision: { tramiteId, anteriorId: base.id, origenId: id, tipo, motivo: reason, abiertaPor: actor, abiertaEn: new Date().toISOString() },
    estado: 'EN_CORRECCION', datos: anterior.datos, documentos: anterior.documentos,
    firmas: {}, notas: '', pdfKey: '', notificaciones: {},
    emailCorreccion: anterior.datos.email, editRevision: 0,
    ...(autoservicio ? { draftHash: hashToken(autoservicio.session) } : {}),
    draftExpiresAt: fecha(CORRECCION_VIGENCIA_DIAS), expiresAt: null,
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  })
  const cambios = {
    tieneHistorial: true, siguienteId: next.id, updatedAt: FieldValue.serverTimestamp(),
    ...(autoservicio ? { 'verificacionReporte.hash': FieldValue.delete(), 'reportes.verificado': autoservicio.reporte } : {}),
    ...(anterior.estado !== 'COMPLETADO_APROBADO' ? {
      estado: 'ARCHIVADA', estadoAnterior: estadoVisibleIngreso(anterior.estado as SolicitudIngreso['estado'], anterior.expiresAt),
      invites: FieldValue.delete(), pendingUploads: FieldValue.delete(),
    } : {}),
  }
  transaction.update(ref, tramiteId === id ? { ...cambios, ultimaVersion: version } : cambios)
  if (supersedesActive) transaction.update(base, {
    siguienteId: next.id, updatedAt: FieldValue.serverTimestamp(),
    ...(base.id === tramiteId ? { ultimaVersion: version } : {}),
  })
  if (tramiteId !== id && (!supersedesActive || base.id !== tramiteId)) transaction.update(root, { ultimaVersion: version, tieneHistorial: true })
  return { id: next.id, version, tipo }
}

export async function emitirVerificacionReporteIngreso(id: string, correo: string) {
  const ref = collection().doc(id)
  const token = tokenSeguro()
  return solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) return null
    const stored = asStored(snapshot.data() as Record<string, unknown>, id)
    const now = Date.now()
    if (stored.eliminando || !stored.firmas.solicitante ||
      !stored.datos.email || stored.datos.email.trim().toLowerCase() !== correo.trim().toLowerCase() ||
      (stored.verificacionReporte && now - stored.verificacionReporte.emitido < REPORTE_REENVIO_MS)) return null
    transaction.update(ref, { verificacionReporte: { hash: hashToken(token), emitido: now, vence: now + REPORTE_VIGENCIA_MS } })
    return { id, token, email: stored.datos.email, numero: stored.numero }
  })
}

export async function reportarErrorVerificadoIngreso(id: string, token: string, tipo: TipoReporteIngreso, motivo: string) {
  const invalid = () => new DraftAccessError('El enlace es inválido, venció o ya se usó. Pedí una nueva verificación.', 'REPORT_LINK_INVALID', 410)
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw invalid()
  const ref = collection().doc(id)
  return solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) throw invalid()
    const stored = asStored(snapshot.data() as Record<string, unknown>, id)
    const verification = stored.verificacionReporte
    if (stored.eliminando || !stored.firmas.solicitante || !verification ||
      verification.hash !== hashToken(token) || verification.vence <= Date.now()) throw invalid()

    const creadoEn = new Date().toISOString()
    const reporte: ReporteIngreso = { tipo, motivo, creadoEn, estado: 'pendiente' }
    const pendiente = stored.reportes?.verificado
    const sinAvales = !stored.firmas.aval1 && !stored.firmas.aval2
    if (!esReportePrioritario(tipo) && !prioridadReportesIngreso(stored.reportes) && sinAvales && !stored.siguienteId &&
      (stored.estado === 'PENDIENTE_AVAL_1' || stored.estado === 'VENCIDO')) {
      const session = tokenSeguro()
      const actor = 'Solicitante verificado por correo'
      const next = await abrirVersionCorreccion(transaction, snapshot, motivo, actor, {
        session, reporte: { ...reporte, estado: 'resuelto', resueltoEn: creadoEn, resueltoPor: actor },
      })
      return { resultado: 'correccion' as const, id: next.id, session, maxAge: CORRECCION_VIGENCIA_DIAS * 24 * 60 * 60 }
    }

    // A priority report may replace an ordinary pending report; don't discard
    // a pending priority report or create duplicate requests for one version.
    const registrar = pendiente?.estado !== 'pendiente' || (esReportePrioritario(tipo) && !esReportePrioritario(pendiente.tipo))
    transaction.update(ref, {
      'verificacionReporte.hash': FieldValue.delete(),
      ...(registrar ? { 'reportes.verificado': reporte, updatedAt: FieldValue.serverTimestamp() } : {}),
    })
    return { resultado: 'revision' as const }
  })
}

export async function reportarIncidenteIngreso(id: string, tipo: 'privacidad' | 'acceso', contacto: string, motivo: string) {
  const ref = collection().doc(id)
  await solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) return
    const stored = asStored(snapshot.data() as Record<string, unknown>, id)
    const anterior = stored.reportes?.sinVerificar
    if (stored.eliminando || !stored.firmas.solicitante ||
      anterior?.estado === 'pendiente' || (anterior && Date.now() - Date.parse(anterior.creadoEn) < REPORTE_REENVIO_MS)) return
    const reporte: ReporteIngreso = { tipo, contacto, motivo, creadoEn: new Date().toISOString(), estado: 'pendiente' }
    transaction.update(ref, { 'reportes.sinVerificar': reporte, updatedAt: FieldValue.serverTimestamp() })
  })
}

export async function resolverReporteIngreso(id: string, origen: OrigenReporteIngreso, creadoEn: string, actor: string) {
  const ref = collection().doc(id)
  await solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    const reporte = snapshot.get(`reportes.${origen}`) as ReporteIngreso | undefined
    if (!reporte || reporte.estado !== 'pendiente' || reporte.creadoEn !== creadoEn || snapshot.get('eliminando')) {
      throw new Error('El aviso cambió o ya no está pendiente. Actualizá la bandeja.')
    }
    transaction.update(ref, {
      [`reportes.${origen}`]: { ...reporte, estado: 'resuelto', resueltoEn: new Date().toISOString(), resueltoPor: actor },
      updatedAt: FieldValue.serverTimestamp(),
    })
  })
}

export async function emitirEnlaceCorreccion(id: string) {
  const ref = collection().doc(id)
  const token = tokenSeguro()
  const hash = hashToken(token)
  return solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) throw new Error('No se encontró la corrección.')
    const stored = asStored(snapshot.data() as Record<string, unknown>, id)
    if (stored.eliminando || stored.estado !== 'EN_CORRECCION' || !stored.revision || !stored.emailCorreccion) {
      throw new Error('La corrección no está abierta o no tiene un correo registrado.')
    }
    transaction.update(ref, {
      editLinkHash: hash, draftHash: FieldValue.delete(), correoCorreccion: 'fallida',
      draftExpiresAt: fecha(CORRECCION_VIGENCIA_DIAS), updatedAt: FieldValue.serverTimestamp(),
    })
    return { token, hash, id, email: stored.emailCorreccion, numero: stored.numero, tipo: stored.revision.tipo, motivo: stored.revision.motivo }
  })
}

export async function registrarCorreoCorreccion(id: string, hash: string, enviada: boolean) {
  const ref = collection().doc(id)
  await solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (snapshot.get('editLinkHash') === hash) transaction.update(ref, { correoCorreccion: enviada ? 'enviada' : 'fallida' })
  })
}

export async function canjearEnlaceCorreccion(id: string, token: string) {
  const invalid = () => new DraftAccessError('El enlace de corrección es inválido, ya se usó o venció. Pedile uno nuevo a ACAV.', 'EDIT_LINK_INVALID', 410)
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw invalid()
  const ref = collection().doc(id)
  const session = tokenSeguro()
  return solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) throw invalid()
    const stored = asStored(snapshot.data() as Record<string, unknown>, id)
    const exp = Date.parse(stored.draftExpiresAt ?? '')
    if (stored.eliminando || stored.estado !== 'EN_CORRECCION' || !stored.revision ||
      stored.editLinkHash !== hashToken(token) || !Number.isFinite(exp) || exp <= Date.now()) throw invalid()
    // Replace the link credential with an independent session credential atomically.
    transaction.update(ref, {
      editLinkHash: FieldValue.delete(), draftHash: hashToken(session),
      correoCorreccion: 'enviada', updatedAt: FieldValue.serverTimestamp(),
    })
    return { session, maxAge: Math.ceil((exp - Date.now()) / 1000) }
  })
}

export async function cancelarCorreccionIngreso(id: string, actor: string) {
  const ref = collection().doc(id)
  return solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) throw new Error('No se encontró la corrección.')
    const stored = asStored(snapshot.data() as Record<string, unknown>, id)
    if (!stored.revision || stored.estado === 'ARCHIVADA' || stored.estado === 'COMPLETADO_APROBADO') {
      throw new Error('Esta versión ya no se puede cancelar.')
    }
    const anteriorRef = collection().doc(stored.revision.anteriorId)
    const anterior = await transaction.get(anteriorRef)
    if (anterior.get('siguienteId') !== id) throw new Error('La corrección ya no está activa.')
    const estadoOriginal = anterior.get('estadoAnterior')
    transaction.update(anteriorRef, {
      siguienteId: FieldValue.delete(),
      ...(anterior.get('estado') === 'ARCHIVADA' ? { estado: estadoOriginal === 'RECHAZADA' ? estadoOriginal : 'VENCIDO' } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.update(ref, {
      estado: 'ARCHIVADA', estadoAnterior: stored.estado, canceladaPor: actor, canceladaEn: FieldValue.serverTimestamp(),
      draftHash: FieldValue.delete(), editLinkHash: FieldValue.delete(), invites: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    })
  })
}

export async function buscarAval(token: string) {
  validarTokenAval(token)
  const tokenHash = hashToken(token)
  const snapshot = await collection().where('invites.aval1.hash', '==', tokenHash).limit(1).get()
    .catch(() => collection().where('invites.aval2.hash', '==', tokenHash).limit(1).get())
  // The first query may return an empty result rather than throw. Search the second stage as needed.
  const found = snapshot.empty
    ? await collection().where('invites.aval2.hash', '==', tokenHash).limit(1).get()
    : snapshot
  if (found.empty) throw new Error('El enlace de firma es inválido, ya se usó o venció.')
  const doc = found.docs[0]
  const stored = asStored(doc.data() as Record<string, unknown>, doc.id)
  if (stored.eliminando) throw new Error('Esta solicitud ya no está disponible.')
  if (stored.estado !== 'PENDIENTE_AVAL_1' && stored.estado !== 'PENDIENTE_AVAL_2') throw new Error('Esta solicitud ya no admite firmas.')
  const step: 1 | 2 = stored.estado === 'PENDIENTE_AVAL_2' ? 2 : 1
  const invite = stored.invites?.[`aval${step}`]
  if (!invite || invite.hash !== tokenHash || invite.usedAt) throw new Error('El enlace de firma es inválido o ya se usó.')
  if (new Date(invite.expiresAt).getTime() <= Date.now()) {
    throw new Error('El enlace de firma venció. Contactá a ACAV para solicitar uno nuevo.')
  }
  const aval = stored.datos.avales[step - 1]
  return {
    solicitudId: stored.id,
    numero: stored.numero,
    paso: step,
    agencia: stored.datos.razonSocial,
    categoria: stored.datos.categoria,
    legajo: stored.datos.legajo,
    actividad: stored.datos.actividadPrincipal,
    localidad: stored.datos.domicilioFisico,
    titulares: stored.datos.titulares.map(nombreCompleto),
    delegado: nombreCompleto(stored.datos.delegado),
    subdelegado: nombreCompleto(stored.datos.subdelegado),
    firmaSolicitante: stored.firmas.solicitante?.imagen ?? '',
    firmaAval1: step === 2 ? stored.firmas.aval1?.imagen ?? '' : '',
    nombreAval: aval.agencia,
    emailAval: aval.email,
    expira: invite.expiresAt,
  }
}

export async function firmarAval(input: {
  token: string
  apellidos: string
  nombres: string
  imagen: string
  acepta: boolean
  ip: string
  userAgent: string
}) {
  if (!input.acepta) throw new Error('Debés aceptar la declaración de aval antes de firmar.')
  validarTokenAval(input.token)
  const apellidos = input.apellidos.trim().slice(0, 100)
  const nombres = input.nombres.trim().slice(0, 100)
  if (!apellidos || !nombres) throw new Error('Ingresá tus apellidos y nombres.')
  const nombre = `${nombres} ${apellidos}`.slice(0, 160)
  validarImagenFirma(input.imagen)
  const hashed = hashToken(input.token)
  const first = await collection().where('invites.aval1.hash', '==', hashed).limit(1).get()
  const query = first.empty ? await collection().where('invites.aval2.hash', '==', hashed).limit(1).get() : first
  if (query.empty) throw new Error('El enlace de firma es inválido, ya se usó o venció.')
  const ref = query.docs[0].ref
  const transition = await solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) throw new Error('La solicitud ya no está disponible.')
    const stored = asStored(snapshot.data() as Record<string, unknown>, snapshot.id)
    if (stored.eliminando) throw new Error('Esta solicitud ya no está disponible.')
    const step: 0 | 1 | 2 = stored.estado === 'PENDIENTE_AVAL_1' ? 1 : stored.estado === 'PENDIENTE_AVAL_2' ? 2 : 0
    if (!step) throw new Error('Esta solicitud ya no admite firmas.')
    const key = `aval${step}` as 'aval1' | 'aval2'
    const invite = stored.invites?.[key]
    if (!invite || invite.hash !== hashed || invite.usedAt) throw new Error('El enlace de firma es inválido o ya se usó.')
    if (new Date(invite.expiresAt).getTime() <= Date.now()) throw new Error('El enlace de firma venció. Contactá a ACAV para solicitar uno nuevo.')
    const signature: FirmaGuardada = {
      nombre,
      imagen: input.imagen,
      firmadaEn: new Date().toISOString(),
      ip: input.ip.slice(0, 80),
      userAgent: input.userAgent.slice(0, 500),
    }
    const updatedInvites = { ...(stored.invites ?? {}), [key]: { ...invite, usedAt: new Date().toISOString(), hash: '' } }
    const updatedSignatures = { ...stored.firmas, [key]: signature }
    if (step === 1) {
      const nextToken = tokenSeguro()
      const nextInviteExpiry = fecha(INVITACION_VIGENCIA_DIAS)
      updatedInvites.aval2 = { hash: hashToken(nextToken), expiresAt: nextInviteExpiry, usedAt: null }
      transaction.update(ref, {
        estado: 'PENDIENTE_AVAL_2',
        firmas: updatedSignatures,
        invites: updatedInvites,
        expiresAt: nextInviteExpiry,
        notificaciones: { ...stored.notificaciones, aval2: 'fallida' },
        updatedAt: FieldValue.serverTimestamp(),
      })
      return {
        next: { token: nextToken, email: stored.datos.avales[1].email, numero: stored.numero, agencia: stored.datos.razonSocial },
        completed: false as const,
        solicitud: publicRecord({ ...stored, estado: 'PENDIENTE_AVAL_2', firmas: updatedSignatures, expiresAt: nextInviteExpiry }),
      }
    } else {
      if (stored.revision) {
        const anteriorRef = collection().doc(stored.revision.anteriorId)
        const anterior = await transaction.get(anteriorRef)
        if (anterior.get('siguienteId') !== stored.id) throw new Error('Esta versión ya no está activa.')
        if (stored.revision.tipo === 'rectificacion') {
          if (anterior.get('estado') !== 'COMPLETADO_APROBADO') throw new Error('El expediente aprobado ya no está disponible.')
          transaction.update(anteriorRef, { estado: 'ARCHIVADA', estadoAnterior: 'COMPLETADO_APROBADO', updatedAt: FieldValue.serverTimestamp() })
        }
      }
      transaction.update(ref, {
        estado: 'COMPLETADO_APROBADO',
        firmas: updatedSignatures,
        invites: updatedInvites,
        expiresAt: null,
        updatedAt: FieldValue.serverTimestamp(),
      })
      return { next: null, completed: true as const, solicitud: publicRecord({ ...stored, estado: 'COMPLETADO_APROBADO', firmas: updatedSignatures, expiresAt: null }) }
    }
  })
  return transition
}

function validarImagenFirma(value: string) {
  if (typeof value !== 'string' || !value.startsWith('data:image/png;base64,')) throw new Error('La firma no tiene un formato válido.')
  const raw = Buffer.from(value.slice('data:image/png;base64,'.length), 'base64')
  if (raw.length < 24 || raw.length > MAX_FIRMA_BYTES || raw[0] !== 0x89 || raw[1] !== 0x50 || raw[2] !== 0x4e || raw[3] !== 0x47) {
    throw new Error('La firma está vacía o excede el tamaño permitido.')
  }
  const width = raw.readUInt32BE(16)
  const height = raw.readUInt32BE(20)
  if (!width || !height || width > 3000 || height > 2000 || width * height > 2_000_000) throw new Error('La imagen de firma tiene dimensiones no válidas.')
  let png: PNG
  try {
    png = PNG.sync.read(raw, { checkCRC: true })
  } catch {
    throw new Error('No se pudo verificar la imagen de firma.')
  }
  let inkPixels = 0
  let minX = png.width
  let minY = png.height
  let maxX = 0
  let maxY = 0
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const alpha = png.data[(y * png.width + x) * 4 + 3]
      if (alpha > 32) {
        inkPixels++
        minX = Math.min(minX, x)
        minY = Math.min(minY, y)
        maxX = Math.max(maxX, x)
        maxY = Math.max(maxY, y)
      }
    }
  }
  if (inkPixels < 20 || maxX - minX < 8 || maxY - minY < 2) throw new Error('La firma parece vacía. Dibujá una rúbrica más completa.')
  return raw
}

export async function obtenerSolicitudIngreso(id: string): Promise<SolicitudIngreso | null> {
  const snapshot = await collection().doc(id).get()
  if (!snapshot.exists || snapshot.get('eliminando')) return null
  return publicRecord(asStored(snapshot.data() as Record<string, unknown>, snapshot.id))
}

export async function eliminarSolicitudIngreso(id: string): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('El identificador de la solicitud no es válido.')

  const ref = collection().doc(id)
  const keys = await solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) return null

    const stored = asStored(snapshot.data() as Record<string, unknown>, snapshot.id)
    if (stored.tieneHistorial || stored.revision) throw new Error('No se puede eliminar una versión con historial desde la bandeja.')
    if (prioridadReportesIngreso(stored.reportes)) throw new Error('Atendé primero los avisos pendientes de esta solicitud.')
    const fileKeys = [
      ...Object.values(stored.documentos).map((document) => document?.key),
      ...Object.values(stored.pendingUploads ?? {}).map((upload) => upload?.key),
      stored.pdfKey,
    ].filter((key): key is string => typeof key === 'string' && key.length > 0)

    for (const key of fileKeys) {
      const belongsToSolicitud =
        key.startsWith(`solicitudes-ingreso/${id}/`) || key.startsWith(`solicitudes-ingreso-tmp/${id}/`)
      if (!belongsToSolicitud || key.includes('..') || key.includes('\\')) {
        throw new Error('La solicitud contiene una referencia de archivo no válida; no se eliminó.')
      }
    }

    transaction.update(ref, { eliminando: true, updatedAt: FieldValue.serverTimestamp() })
    return Array.from(new Set(fileKeys))
  })

  if (!keys) return false

  // Si falla la limpieza de archivos, el trámite permanece marcado para permitir
  // reintentar la operación; borrar objetos que ya no existan es idempotente.
  const cleanup = await Promise.allSettled(keys.map((key) => deleteSolicitudFile(key)))
  const failures = cleanup.filter((result) => result.status === 'rejected')
  if (failures.length) {
    console.error('[solicitud-ingreso-delete-files]', failures.map((result) => result.reason))
    throw new Error('No se pudieron eliminar todos los archivos. La solicitud quedó pendiente de eliminación; volvé a intentarlo.')
  }

  await ref.delete()
  return true
}

function resumenIngreso(stored: StoredSolicitudIngreso, now: number): SolicitudIngresoResumen {
  const record = publicRecord(stored, now)
  const firmas: SolicitudIngresoResumen['firmas'] = {}
  for (const key of ['solicitante', 'aval1', 'aval2'] as const) {
    const firma = record.firmas[key]
    if (!firma) continue
    firmas[key] = { nombre: firma.nombre, firmadaEn: firma.firmadaEn }
  }
  return {
    id: record.id,
    numero: record.numero,
    estado: record.estado,
    datos: {
      razonSocial: record.datos.razonSocial,
      categoria: record.datos.categoria,
      legajo: record.datos.legajo,
      email: record.datos.email,
      whatsapp: record.datos.whatsapp,
    },
    firmas,
    notas: record.notas,
    reportes: record.reportes,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    expiresAt: record.expiresAt,
    documentCount: Object.keys(record.documentos).length,
    pdfDisponible: !!record.pdfKey,
    notificaciones: record.notificaciones,
    ...versionPublica(stored),
  }
}

export async function listarSolicitudesIngreso(filtro: BandejaIngreso) {
  // Project just the fields used by the bandeja; never read image payloads or
  // personal details here. Compute expiry without mutating records on GET.
  const snapshot = await collection().select(
    'numero', 'estado', 'datos.razonSocial', 'datos.categoria', 'datos.legajo', 'datos.email', 'datos.whatsapp',
    'firmas.solicitante.nombre', 'firmas.solicitante.firmadaEn', 'firmas.aval1.nombre', 'firmas.aval1.firmadaEn',
    'firmas.aval2.nombre', 'firmas.aval2.firmadaEn', 'createdAt', 'updatedAt', 'expiresAt', 'draftExpiresAt',
    'documentos', 'pdfKey', 'notas', 'notificaciones', 'eliminando', 'version', 'revision', 'siguienteId',
    'tieneHistorial', 'estadoAnterior', 'correoCorreccion', 'reportes',
  ).get()
  const counts = Object.fromEntries(BANDEJA_INGRESO.map(({ id }) => [id, 0])) as ConteosIngreso
  const items: SolicitudIngresoResumen[] = []
  const now = Date.now()
  for (const doc of snapshot.docs) {
    const stored = asStored(doc.data() as Record<string, unknown>, doc.id)
    // Incomplete deletions are still visible so the administrator can retry.
    const category = prioridadReportesIngreso(stored.reportes) ? 'revisar' : categoriaIngreso(estadoVisibleIngreso(stored.estado as SolicitudIngreso['estado'], stored.expiresAt, stored.draftExpiresAt, now))
    if (!category) continue
    counts[category]++
    if (category === filtro) items.push(resumenIngreso(stored, now))
  }
  items.sort((a, b) => prioridadReportesIngreso(b.reportes) - prioridadReportesIngreso(a.reportes) ||
    (b.updatedAt ?? b.createdAt ?? '').localeCompare(a.updatedAt ?? a.createdAt ?? '') || a.id.localeCompare(b.id))
  return { items, counts }
}

export async function historialIngreso(item: SolicitudIngreso) {
  if (!item.revision && !item.tieneHistorial) return []
  const tramiteId = item.revision?.tramiteId ?? item.id
  const [root, versions] = await Promise.all([
    collection().doc(tramiteId).get(),
    collection().where('revision.tramiteId', '==', tramiteId)
      .select('version', 'estado', 'estadoAnterior', 'revision', 'pdfKey', 'draftExpiresAt', 'expiresAt', 'canceladaPor', 'canceladaEn').get(),
  ])
  return [root, ...versions.docs].filter((doc) => doc.exists).map((doc) => {
    const stored = asStored(doc.data() as Record<string, unknown>, doc.id)
    return {
      id: doc.id, version: stored.version ?? 1,
      estado: publicRecord(stored).estado, estadoAnterior: stored.estadoAnterior,
      revision: stored.revision, pdfDisponible: !!stored.pdfKey,
      canceladaPor: doc.get('canceladaPor') as string | undefined, canceladaEn: asIso(doc.get('canceladaEn')),
    }
  }).sort((a, b) => b.version - a.version)
}

export async function guardarNotificacion(id: string, key: 'aval1' | 'aval2', enviada: boolean, token: string) {
  const ref = collection().doc(id)
  await solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (snapshot.get(`invites.${key}.hash`) === hashToken(token) && !snapshot.get('eliminando')) {
      transaction.update(ref, { [`notificaciones.${key}`]: enviada ? 'enviada' : 'fallida', updatedAt: FieldValue.serverTimestamp() })
    }
  })
}

export async function agregarExpedienteYNotificacion(id: string, pdfKey: string, enviada: boolean) {
  const ref = collection().doc(id)
  const cleanup = await solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists || snapshot.get('eliminando')) return pdfKey
    const existingKey = snapshot.get('pdfKey') as string | undefined
    transaction.update(ref, {
      pdfKey: existingKey || pdfKey,
      'notificaciones.final': enviada || snapshot.get('notificaciones.final') === 'enviada' ? 'enviada' : 'fallida',
      updatedAt: FieldValue.serverTimestamp(),
    })
    return existingKey && existingKey !== pdfKey ? pdfKey : ''
  })
  if (cleanup.startsWith(`solicitudes-ingreso/${id}/expediente/`)) {
    await deleteSolicitudFile(cleanup).catch((error) => console.error('[solicitud-expediente-cleanup]', error))
  }
}

export async function renovarInvitacion(id: string) {
  const ref = collection().doc(id)
  return solicitudesDb().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists) throw new Error('No se encontró la solicitud.')
    const stored = asStored(snapshot.data() as Record<string, unknown>, snapshot.id)
    if (stored.eliminando) throw new Error('Esta solicitud ya no está disponible.')
    if (stored.estado !== 'PENDIENTE_AVAL_1' && stored.estado !== 'PENDIENTE_AVAL_2' && stored.estado !== 'VENCIDO') {
      throw new Error('Solo se pueden reenviar invitaciones pendientes o vencidas.')
    }
    if (!stored.firmas.solicitante) throw new Error('La solicitud todavía no fue firmada por el solicitante.')
    const paso: 1 | 2 = stored.firmas.aval1 ? 2 : 1
    const token = tokenSeguro()
    const expiration = fecha(INVITACION_VIGENCIA_DIAS)
    transaction.update(ref, {
      estado: paso === 1 ? 'PENDIENTE_AVAL_1' : 'PENDIENTE_AVAL_2',
      [`invites.aval${paso}`]: { hash: hashToken(token), expiresAt: expiration, usedAt: null },
      expiresAt: expiration,
      [`notificaciones.aval${paso}`]: 'fallida',
      updatedAt: FieldValue.serverTimestamp(),
    })
    const aval = stored.datos.avales[paso - 1]
    return { token, email: aval.email, numero: stored.numero, agencia: stored.datos.razonSocial, paso }
  })
}

export async function guardarNotasIngreso(id: string, notas: string) {
  await collection().doc(id).update({ notas: notas.trim().slice(0, 2000), updatedAt: FieldValue.serverTimestamp() })
}

export function esDocumentoIngreso(value: string): value is DocumentoIngreso {
  return (DOCUMENTOS_INGRESO as readonly string[]).includes(value)
}
