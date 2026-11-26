const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const test = require('node:test')
const { PNG } = require('pngjs')
const ts = require('typescript')

function loader(overrides) {
  const cache = new Map()
  function load(file) {
    const filename = path.resolve(__dirname, '..', file)
    if (cache.has(filename)) return cache.get(filename).exports
    const loaded = new Module(filename, module)
    loaded.paths = Module._nodeModulePaths(path.dirname(filename))
    cache.set(filename, loaded)
    const originalRequire = loaded.require.bind(loaded)
    loaded.require = (id) => {
      if (id === 'server-only') return {}
      if (Object.hasOwn(overrides, id)) return overrides[id]
      if (id.startsWith('@/')) return load(`src/${id.slice(2)}.ts`)
      if (id.startsWith('.')) return load(path.resolve(path.dirname(filename), `${id}.ts`))
      return originalRequire(id)
    }
    loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText, filename)
    return loaded.exports
  }
  return load
}

const hash = (value) => createHash('sha256').update(value).digest('hex')
const read = (data, key) => key.split('.').reduce((value, field) => value?.[field], data)
const remove = Symbol('delete')
function set(data, key, value) {
  const parts = key.split('.')
  const field = parts.pop()
  const nested = parts.reduce((record, child) => record[child] ??= {}, data)
  if (value === remove) delete nested[field]
  else nested[field] = structuredClone(value)
}

function fakeFirestore() {
  const records = new Map()
  let nextId = 0
  let queue = Promise.resolve()
  const ref = (id = `revision-${++nextId}`) => ({ id, get: async () => snapshot(id) })
  function snapshot(id, data = records.get(id)) {
    const copy = structuredClone(data)
    return { id, ref: ref(id), exists: !!copy, data: () => copy, get: (field) => read(copy, field) }
  }
  function query(matches = () => true, fields, limit = Infinity) {
    return {
      doc: ref,
      select: (...keys) => query(matches, keys, limit),
      where: (key, op, value) => {
        assert.equal(op, '==')
        return query((data) => matches(data) && read(data, key) === value, fields, limit)
      },
      limit: (size) => query(matches, fields, size),
      get: async () => {
        const docs = [...records].filter(([, data]) => matches(data)).slice(0, limit).map(([id, data]) => {
          if (!fields) return snapshot(id)
          const projected = {}
          for (const key of fields) if (read(data, key) !== undefined) set(projected, key, read(data, key))
          return snapshot(id, projected)
        })
        return { docs, empty: docs.length === 0 }
      },
    }
  }
  return {
    records,
    collection: () => query(),
    runTransaction(callback) {
      const work = queue.then(async () => {
        const changes = []
        const transaction = {
          get: async (reference) => {
            assert.equal(changes.length, 0, 'Firestore requires all reads before writes')
            return snapshot(reference.id)
          },
          update: (reference, patch) => changes.push(() => {
            assert.ok(records.has(reference.id))
            for (const [key, value] of Object.entries(patch)) set(records.get(reference.id), key, value)
          }),
          create: (reference, data) => changes.push(() => {
            assert.ok(!records.has(reference.id))
            records.set(reference.id, structuredClone(data))
          }),
        }
        const result = await callback(transaction)
        for (const commit of changes) commit()
        return result
      })
      queue = work.catch(() => undefined)
      return work
    },
  }
}

const png = new PNG({ width: 28, height: 20 })
for (let y = 5; y < 10; y++) for (let x = 3; x < 20; x++) png.data[(y * png.width + x) * 4 + 3] = 255
const imagen = `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`
const oldAval = 'p'.repeat(43)
const past = '2022-12-01T12:00:00.000Z'
const future = '2099-12-01T12:00:00.000Z'
const firma = { nombre: 'Titular inicial', imagen, firmadaEn: past, ip: 'mock', userAgent: 'mock' }

function setup(estado = 'PENDIENTE_AVAL_1', extraModules = {}) {
  const db = fakeFirestore()
  const deleted = []
  let upload = 0
  const load = loader({
    './firestore': { solicitudesDb: () => db, FieldValue: { delete: () => remove, serverTimestamp: () => new Date() }, Timestamp: class {} },
    './admin': { requireIngresoAdmin: async () => { throw Error('No admin') } },
    './storage': {
      crearSubidaSolicitud: async ({ solicitudId, slot }) => ({ key: `solicitudes-ingreso-tmp/${solicitudId}/${slot}/${++upload}.pdf`, expiresIn: 300 }),
      confirmarSubidaSolicitud: async ({ solicitudId, slot, contentType, size }) => ({ key: `solicitudes-ingreso/${solicitudId}/${slot}/${upload}.pdf`, contentType, size }),
      deleteSolicitudFile: async (key) => { deleted.push(key) },
      signedSolicitudDownload: async (key) => key,
    },
    ...extraModules,
  })
  const { DOCUMENTOS_OBLIGATORIOS, migrarDatosIngreso } = load('src/lib/solicitudes/types.ts')
  const datos = migrarDatosIngreso({
    categoria: 'Activo', razonSocial: 'Agencia original', designacionComercial: 'Original', actividadPrincipal: 'Turismo', legajo: '123',
    domicilioFisico: 'Córdoba', esFranquicia: 'No', esSucursal: 'No', poseeSucursales: 'No', cantidadSucursales: '0',
    cuit: '20123456786', condicionIva: 'Responsable inscripto', whatsapp: '3512345678', email: 'original@example.com', sitioWeb: 'https://example.com',
    titulares: [{ nombres: 'Ana', apellidos: 'Prueba', fechaNacimiento: '1990-01-01', dni: '12345678', telefono: '3512345678', email: 'titular@example.com', ocupacion: 'Turismo' }],
    avales: [{ agencia: 'Aval A', email: 'avala@example.com' }, { agencia: 'Aval B', email: 'avalb@example.com' }],
  })
  const documentos = Object.fromEntries([...DOCUMENTOS_OBLIGATORIOS, 'titular2_dni_frente'].map((slot) => [slot, {
    nombre: `${slot}.pdf`, key: `solicitudes-ingreso/original/${slot}/original.pdf`, contentType: 'application/pdf', size: 100, uploadedAt: past,
  }]))
  db.records.set('original', {
    numero: 'ACAV-ORIGINAL', estado, datos, documentos,
    firmas: estado === 'COMPLETADO_APROBADO' ? { solicitante: firma, aval1: firma, aval2: firma } : { solicitante: firma },
    invites: { aval1: { hash: hash(oldAval), expiresAt: future } }, expiresAt: future,
    createdAt: past, updatedAt: past,
    ...(estado === 'COMPLETADO_APROBADO' ? { pdfKey: 'solicitudes-ingreso/original/expediente/firmado.pdf' } : {}),
  })
  return { api: load('src/lib/solicitudes/service.ts'), load, records: db.records, deleted }
}

const actor = 'administrador@example.com'
const firmar = (api, token) => api.firmarAval({ token, apellidos: 'Prueba', nombres: 'Aval', imagen, acepta: true, ip: 'mock', userAgent: 'mock' })
const enviar = (api, id, token, datos, editRevision) => api.enviarSolicitudIngreso({
  id, token, datos, editRevision, firmaApellidos: 'Prueba', firmaNombres: 'Titular nuevo', firmaImagen: imagen,
  aceptaDeclaracion: true, ip: 'mock', userAgent: 'mock',
})

test('correction freezes signed data, blocks obsolete invitations, and protects files shared with history', async () => {
  const { api, records, deleted } = setup()
  const oldKey = records.get('original').documentos.arca.key
  const { id, version, tipo } = await api.abrirCorreccionIngreso('original', 'Actualizar documentación', actor)
  assert.equal(version, 2)
  assert.equal(tipo, 'correccion')
  assert.equal(records.get('original').estado, 'ARCHIVADA')
  assert.deepEqual(records.get('original').firmas.solicitante, firma)
  await assert.rejects(firmar(api, oldAval), /inválido/)
  await assert.rejects(api.renovarInvitacion('original'), /pendientes o vencidas/)
  await assert.rejects(api.eliminarSolicitudIngreso('original'), /historial/)

  const adminDraft = await api.obtenerBorradorIngreso(id, '', true)
  const { editRevision } = await api.guardarDatosBorrador(id, '', {
    razonSocial: 'Agencia corregida', email: 'editado@example.com',
  }, adminDraft.editRevision, true)
  const link = await api.emitirEnlaceCorreccion(id)
  assert.equal(link.email, 'original@example.com')
  assert.equal(records.get(id).editLinkHash, hash(link.token))
  const { session } = await api.canjearEnlaceCorreccion(id, link.token)
  await assert.rejects(api.canjearEnlaceCorreccion(id, link.token), { code: 'EDIT_LINK_INVALID' })
  await assert.rejects(api.obtenerBorradorIngreso('original', session), { code: 'DRAFT_ACCESS_DENIED' })
  await assert.rejects(api.guardarDatosBorrador(id, session, { razonSocial: 'desactualizada' }, 0), { code: 'EDIT_CONFLICT' })

  const access = { id, token: session, slot: 'arca', editRevision }
  const presign = await api.iniciarSubidaDocumento({ ...access, contentType: 'application/pdf', size: 100 })
  const newDoc = await api.confirmarDocumentoIngreso({ ...access, nombre: 'certificado-nuevo.pdf', key: presign.key })
  assert.equal(newDoc.editRevision, editRevision + 1)
  assert.equal(records.get('original').documentos.arca.key, oldKey)
  assert.notEqual(records.get(id).documentos.arca.key, oldKey)
  await api.quitarDocumentoBorrador(id, session, 'titular2_dni_frente', newDoc.editRevision)
  await assert.rejects(api.quitarDocumentoBorrador(id, session, 'arca', newDoc.editRevision + 1), /obligatorios/)
  assert.ok(records.get('original').documentos.titular2_dni_frente)
  assert.equal(records.get(id).documentos.titular2_dni_frente, undefined)
  assert.deepEqual(deleted, [], 'No attachment referenced by history was deleted')

  const draft = await api.obtenerBorradorIngreso(id, session)
  await assert.rejects(enviar(api, id, '', draft.datos, draft.editRevision), { code: 'DRAFT_ACCESS_DENIED' })
  const sent = await enviar(api, id, session, draft.datos, draft.editRevision)
  assert.equal(sent.numero, 'ACAV-ORIGINAL')
  assert.notEqual(sent.token, oldAval)
  await assert.rejects(enviar(api, id, session, draft.datos, draft.editRevision), { code: 'DRAFT_ACCESS_DENIED' })
  const first = await firmar(api, sent.token)
  assert.equal(first.completed, false)
  const second = await firmar(api, first.next.token)
  assert.equal(second.completed, true)
  assert.equal(second.solicitud.datos.razonSocial, 'Agencia corregida')
  assert.equal(second.solicitud.version, 2)
  assert.deepEqual((await api.historialIngreso(second.solicitud)).map(({ version, estado }) => [version, estado]), [[2, 'COMPLETADO_APROBADO'], [1, 'ARCHIVADA']])
})

test('expired correction can be resumed with a new link without losing edits and can be cancelled', async () => {
  const { api, records } = setup('COMPLETADO_APROBADO')
  const next = await api.abrirCorreccionIngreso('original', 'Rectificar teléfono', actor)
  assert.equal(next.tipo, 'rectificacion')
  const link = await api.emitirEnlaceCorreccion(next.id)
  const { session } = await api.canjearEnlaceCorreccion(next.id, link.token)
  await api.guardarDatosBorrador(next.id, session, { whatsapp: '3519876543' }, 0)
  records.get(next.id).draftExpiresAt = past
  await assert.rejects(api.obtenerBorradorIngreso(next.id, session), { code: 'DRAFT_EXPIRED' })
  assert.equal((await api.listarSolicitudesIngreso('revisar')).items[0].estado, 'CORRECCION_VENCIDA')
  const replacedLink = await api.emitirEnlaceCorreccion(next.id)
  await assert.rejects(api.obtenerBorradorIngreso(next.id, session), { code: 'DRAFT_ACCESS_DENIED' })
  const replacement = await api.canjearEnlaceCorreccion(next.id, replacedLink.token)
  assert.equal((await api.obtenerBorradorIngreso(next.id, replacement.session)).datos.whatsapp, '3519876543')
  assert.equal((await api.listarSolicitudesIngreso('completadas')).items[0].id, 'original')
  await api.cancelarCorreccionIngreso(next.id, actor)
  assert.equal(records.get('original').estado, 'COMPLETADO_APROBADO')
  assert.equal(records.get(next.id).estado, 'ARCHIVADA')
  assert.equal(records.get(next.id).canceladaPor, actor)
  assert.equal((await api.abrirCorreccionIngreso('original', 'Otro intento', actor)).version, 3)
})

test('opening another revision invalidates signatures in flight and keeps approval until the new final signature', async () => {
  const { api, records } = setup('COMPLETADO_APROBADO')
  async function submitCorrection(id) {
    const link = await api.emitirEnlaceCorreccion(id)
    const { session } = await api.canjearEnlaceCorreccion(id, link.token)
    const draft = await api.obtenerBorradorIngreso(id, session)
    return enviar(api, id, session, draft.datos, draft.editRevision)
  }
  const next = await api.abrirCorreccionIngreso('original', 'Primera rectificación', actor)
  const old = await submitCorrection(next.id)
  const oldFirst = await firmar(api, old.token)
  const [newer, staleSignature] = await Promise.allSettled([
    api.abrirCorreccionIngreso(next.id, 'Rectificación corregida', actor),
    firmar(api, oldFirst.next.token),
  ])
  assert.equal(newer.status, 'fulfilled')
  assert.equal(staleSignature.status, 'rejected')
  assert.equal(records.get(next.id).estado, 'ARCHIVADA')
  assert.ok(records.get(next.id).firmas.aval1)
  assert.equal(records.get('original').estado, 'COMPLETADO_APROBADO')
  const sent = await submitCorrection(newer.value.id)
  const first = await firmar(api, sent.token)
  assert.equal(records.get('original').estado, 'COMPLETADO_APROBADO')
  await firmar(api, first.next.token)
  assert.equal(records.get('original').estado, 'ARCHIVADA')
  assert.ok(records.get('original').pdfKey.endsWith('firmado.pdf'))
  assert.deepEqual((await api.listarSolicitudesIngreso('completadas')).items.map(({ id }) => id), [newer.value.id])
})

test('list sends only the category requested, sorted, with counts and no signature payloads', async () => {
  const { api, load, records } = setup('COMPLETADO_APROBADO')
  records.set('pending', { estado: 'PENDIENTE_AVAL_2', expiresAt: future })
  records.set('expired', { estado: 'PENDIENTE_AVAL_2', expiresAt: past })
  records.set('draft', { estado: 'BORRADOR' })
  records.set('legacy', { estado: 'VENCIDO', draftExpiresAt: past })
  records.set('recent', { estado: 'COMPLETADO_APROBADO', updatedAt: future })
  records.set('history', { estado: 'ARCHIVADA' })
  assert.deepEqual(load('src/lib/solicitudes/bandeja.ts').BANDEJA_INGRESO.map(({ label }) => label), ['Completadas', 'En curso', 'Revisar', 'Borrador'])
  const { items, counts } = await api.listarSolicitudesIngreso('completadas')
  assert.deepEqual(items.map(({ id }) => id), ['recent', 'original'])
  assert.deepEqual(counts, { completadas: 2, 'en-curso': 1, revisar: 1, borrador: 2 })
  assert.equal(items[1].firmas.solicitante.imagen, undefined)
  assert.equal(records.get('expired').estado, 'PENDIENTE_AVAL_2', 'listing does not write expiry')
})

test('the normal draft remains editable and cannot be submitted without its required files', async () => {
  const { api, records } = setup()
  const token = 'b'.repeat(43)
  const draft = records.get('original')
  Object.assign(draft, { estado: 'BORRADOR', firmas: {}, draftHash: hash(token), draftExpiresAt: future })
  delete draft.documentos.arca
  const initial = await api.obtenerBorradorIngreso('original', token)
  const saved = await api.guardarDatosBorrador('original', token, { legajo: '999' }, initial.editRevision)
  const latest = await api.obtenerBorradorIngreso('original', token)
  assert.equal(latest.datos.legajo, '999')
  assert.equal(latest.editRevision, saved.editRevision)
  await assert.rejects(enviar(api, 'original', token, latest.datos, latest.editRevision), /Falta adjuntar: arca/)
  assert.equal(draft.estado, 'BORRADOR')
})

test('list route defaults to completadas and does not run for unauthorized requests', async () => {
  let authorized = true
  const filters = []
  const load = loader({
    '@/lib/solicitudes/admin': { requireIngresoAdmin: async () => { if (!authorized) throw Error('No admin') } },
    '@/lib/admin/api-error': { handleApiError: () => Response.json({}, { status: 403 }) },
    '@/lib/solicitudes/service': { listarSolicitudesIngreso: async (filter) => { filters.push(filter); return { items: [] } } },
  })
  const route = load('src/app/api/admin/solicitudes/ingreso/route.ts')
  const endpoint = 'https://acav.example.com/api/admin/solicitudes/ingreso'
  assert.equal((await route.GET(new Request(endpoint))).status, 200)
  assert.equal((await route.GET(new Request(`${endpoint}?estado=borrador`))).status, 200)
  assert.equal((await route.GET(new Request(`${endpoint}?estado=todas`))).status, 200)
  authorized = false
  assert.equal((await route.GET(new Request(endpoint))).status, 403)
  assert.deepEqual(filters, ['completadas', 'borrador', 'completadas'])
})

test('correction access requires a single-use credential and sets a path-scoped HttpOnly cookie', async () => {
  const { load, api } = setup()
  const { id } = await api.abrirCorreccionIngreso('original', 'Actualizar', actor)
  const { token } = await api.emitirEnlaceCorreccion(id)
  const route = load('src/app/api/solicitudes/ingreso/[id]/acceso/route.ts')
  const endpoint = `https://acav.example.com/api/solicitudes/ingreso/${id}/acceso`
  const params = { params: { id } }
  const request = (origin) => new Request(endpoint, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token }) })
  assert.equal((await route.POST(request('https://otro.example.com'), params)).status, 400)
  const success = await route.POST(request('https://acav.example.com'), params)
  assert.equal(success.status, 200)
  assert.deepEqual(await success.json(), { ok: true })
  const cookie = success.headers.get('set-cookie')
  assert.match(cookie, /HttpOnly/i)
  assert.match(cookie, /SameSite=strict/i)
  assert.ok(cookie.includes(`Path=/api/solicitudes/ingreso/${id}`))
  assert.ok(!cookie.includes(token))
  assert.equal((await route.POST(request('https://acav.example.com'), params)).status, 410)
  const draftRoute = load('src/app/api/solicitudes/ingreso/[id]/route.ts')
  assert.equal((await draftRoute.GET(new Request(endpoint.replace('/acceso', '?administrar=1')), params)).status, 403)
})

test('verified self-service archives only an unsigned-by-avals version and revokes its old invitations', async () => {
  const { api, records } = setup()
  assert.equal(await api.emitirVerificacionReporteIngreso('original', 'otra@example.com'), null)
  const verification = await api.emitirVerificacionReporteIngreso('original', ' Original@Example.com ')
  assert.equal(verification.email, 'original@example.com')
  assert.ok(!JSON.stringify(records.get('original')).includes(verification.token))
  assert.equal(await api.emitirVerificacionReporteIngreso('original', 'original@example.com'), null)
  await assert.rejects(api.reportarErrorVerificadoIngreso('otra', verification.token, 'archivo', 'Cambiar constancia'), { code: 'REPORT_LINK_INVALID' })
  const outcome = await api.reportarErrorVerificadoIngreso('original', verification.token, 'avales', 'Correo incorrecto de un aval')
  assert.equal(outcome.resultado, 'correccion')
  const old = records.get('original')
  assert.equal(old.estado, 'ARCHIVADA')
  assert.deepEqual(old.firmas.solicitante, firma)
  assert.equal(old.reportes.verificado.estado, 'resuelto')
  assert.equal(old.invites, undefined)
  await assert.rejects(firmar(api, oldAval), /inválido/)
  await assert.rejects(api.reportarErrorVerificadoIngreso('original', verification.token, 'archivo', 'Otra solicitud'), { code: 'REPORT_LINK_INVALID' })
  const draft = await api.obtenerBorradorIngreso(outcome.id, outcome.session)
  assert.equal(draft.numero, 'ACAV-ORIGINAL')
  assert.equal(draft.motivo, 'Correo incorrecto de un aval')
  assert.ok(draft.documentos.arca)
  const result = await enviar(api, outcome.id, outcome.session, draft.datos, draft.editRevision)
  assert.notEqual(result.token, oldAval)
})

test('if Aval 1 signs before confirmation, the signed record stays active and ACAV gets a review item', async () => {
  const { api, records } = setup()
  const { token } = await api.emitirVerificacionReporteIngreso('original', 'original@example.com')
  const signature = await firmar(api, oldAval)
  const report = await api.reportarErrorVerificadoIngreso('original', token, 'archivo', 'Constancia equivocada')
  assert.deepEqual(report, { resultado: 'revision' })
  assert.equal(records.size, 1)
  assert.equal(records.get('original').estado, 'PENDIENTE_AVAL_2')
  assert.ok(records.get('original').firmas.aval1)
  assert.equal((await api.buscarAval(signature.next.token)).paso, 2)
  const review = (await api.listarSolicitudesIngreso('revisar')).items[0]
  assert.equal(review.reportes.verificado.motivo, 'Constancia equivocada')
  assert.equal((await api.listarSolicitudesIngreso('en-curso')).items.length, 0)
  await assert.rejects(api.resolverReporteIngreso('original', 'verificado', past, actor), /cambió/)
  await api.resolverReporteIngreso('original', 'verificado', review.reportes.verificado.creadoEn, actor)
  assert.equal((await api.listarSolicitudesIngreso('en-curso')).items[0].reportes.verificado.resueltoPor, actor)
})

test('approved, sensitive and unverified reports cannot reopen a record and priorities appear first', async () => {
  const approved = setup('COMPLETADO_APROBADO')
  const first = await approved.api.emitirVerificacionReporteIngreso('original', 'original@example.com')
  assert.deepEqual(await approved.api.reportarErrorVerificadoIngreso('original', first.token, 'datos', 'Dato incorrecto'), { resultado: 'revision' })
  assert.equal(approved.records.get('original').estado, 'COMPLETADO_APROBADO')
  assert.equal(approved.records.size, 1)

  const { api, records } = setup()
  const { token } = await api.emitirVerificacionReporteIngreso('original', 'original@example.com')
  assert.deepEqual(await api.reportarErrorVerificadoIngreso('original', token, 'privacidad', 'Adjunto de otra persona'), { resultado: 'revision' })
  const priorInvites = structuredClone(records.get('original').invites)
  await api.reportarIncidenteIngreso('original', 'acceso', 'contacto@example.com', 'Mi correo estaba mal escrito')
  await api.reportarIncidenteIngreso('original', 'acceso', 'otro@example.com', 'Aviso repetido')
  assert.deepEqual(records.get('original').invites, priorInvites)
  assert.equal(records.get('original').estado, 'PENDIENTE_AVAL_1')
  assert.equal(records.get('original').reportes.sinVerificar.contacto, 'contacto@example.com')
  records.set('another', { estado: 'VENCIDO', updatedAt: future })
  assert.deepEqual((await api.listarSolicitudesIngreso('revisar')).items.map(({ id }) => id), ['original', 'another'])
})

test('report route does not expose registered addresses or tokens and sets access only after verification', async () => {
  const emails = []
  const { load, records } = setup('PENDIENTE_AVAL_1', {
    '@/lib/solicitudes/email': { enviarVerificacionReporteIngreso: async (input) => { emails.push(input) } },
  })
  const route = load('src/app/api/solicitudes/ingreso/[id]/reportar/route.ts')
  const post = (id, input) => route.POST(new Request(`https://acav.example.com/api/solicitudes/ingreso/${id}/reportar`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }), { params: { id } })
  for (const [id, correo] of [['unknown', 'original@example.com'], ['original', 'equivocado@example.com'], ['original', 'original@example.com']]) {
    const response = await post(id, { accion: 'verificar', correo })
    assert.equal(response.status, 202)
    assert.deepEqual(await response.json(), { resultado: 'verificacion' })
    assert.equal(response.headers.get('set-cookie'), null)
  }
  assert.equal(emails.length, 1)
  assert.equal(emails[0].email, 'original@example.com')
  const { token } = emails[0]
  const report = { accion: 'reportar', token, motivo: 'Error de tipeo', tipo: 'datos' }
  const expires = records.get('original').verificacionReporte.vence
  records.get('original').verificacionReporte.vence = 0
  assert.equal((await post('original', report)).status, 410)
  records.get('original').verificacionReporte.vence = expires
  const outcome = await post('original', report)
  assert.equal(outcome.status, 200)
  const result = await outcome.json()
  assert.deepEqual(Object.keys(result).sort(), ['id', 'resultado'])
  assert.equal(result.resultado, 'correccion')
  assert.match(outcome.headers.get('set-cookie'), /HttpOnly/i)
  assert.ok(outcome.headers.get('set-cookie').includes(`Path=/api/solicitudes/ingreso/${result.id}`))
  assert.equal((await post('original', report)).status, 410)
})
