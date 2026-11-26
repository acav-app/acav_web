This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

Usar **Node.js 24.x**, también fijado en `package.json` para Vercel. Firebase Admin 14 y sus dependencias JWT/ESM no funcionan en runtimes antiguos (por ejemplo, Node 22.11 falla con `ERR_REQUIRE_ESM` al cargar Auth). Después de cambiar la versión de Node, es necesario generar un despliegue nuevo; no alcanza con actualizar la página en el navegador.

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Solicitud de ingreso ACAV

El formulario digital usa Firestore (borradores y auditoría), el bucket R2 existente y Resend para los emails. Configurá estas variables en desarrollo y en el entorno de despliegue:

```env
R2_ENDPOINT=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_BUCKET=
RESEND_API_KEY=
RESEND_FROM_EMAIL=
SOLICITUD_ADMIN_EMAIL=
NEXT_PUBLIC_SITE_URL=http://localhost:3000
```

Las variables de Firebase Admin/cliente existentes también deben estar configuradas. Configurar además `ADMIN_ALLOWED_EMAILS` con una lista separada por comas de las cuentas autorizadas para ver DNI, documentación fiscal y auditoría. El panel digital bloquea el acceso si esta lista está vacía. `RESEND_FROM_EMAIL` debe pertenecer a un dominio verificado en Resend. En producción, `NEXT_PUBLIC_SITE_URL` debe ser el origen HTTPS público.

### Acceso al panel administrativo

El login crea una **cookie de sesión de Firebase Admin con una duración máxima de 5 días**, en lugar de guardar un ID token de una hora durante cinco días. Se verifica su firma, vencimiento y revocación en el servidor. Se requieren `FIREBASE_PROJECT_ID` (o `NEXT_PUBLIC_FIREBASE_PROJECT_ID`), `FIREBASE_CLIENT_EMAIL` y `FIREBASE_PRIVATE_KEY`, con permisos de Firebase Authentication en el mismo proyecto que la configuración pública. Las credenciales privadas nunca deben usar el prefijo `NEXT_PUBLIC_`.

Al ingresar se exige autenticación reciente, se fuerza un ID token nuevo y se descarta el estado temporal de Firebase del navegador después del intercambio. Los tokens del nuevo login no se conservan en almacenamiento persistente. Las cookies antiguas o vencidas se eliminan automáticamente al volver al acceso; las sesiones existentes del formato anterior requerirán iniciar sesión una vez después de desplegar este cambio. El botón **Restablecer acceso** borra únicamente la cookie del panel y el estado de Firebase Auth, sin vaciar la caché ni el resto del almacenamiento del navegador.

La entrada predeterminada es **Banners (`/admin/banner`)**. Los enlaces a secciones protegidas se retoman después de iniciar sesión, validando que el destino permanezca dentro del panel y no sea el propio login. El panel revisa la sesión al recuperar foco y cada minuto mientras está visible. Un vencimiento vuelve al acceso; una caída temporal del servicio muestra un aviso y no cierra la sesión. El middleware nunca considera la mera presencia de una cookie como prueba de autenticación, evitando bucles entre el login y el panel.

Ejecutar `npm run test:admin-session` para probar la creación, caducidad, revocación, errores de conexión, limpieza acotada, protección de origen y redirecciones con Firebase simulado, sin usar cuentas reales.

**Almacenamiento de documentos:** el flujo usa `R2_BUCKET`, compartido con el contenido del sitio. Las credenciales R2 necesitan permisos de lectura y escritura para subir, inspeccionar, copiar y borrar objetos. El navegador sube con URLs prefirmadas; configurá CORS en este bucket para el origen exacto del sitio (y `http://localhost:3000` en desarrollo), método `PUT` y los encabezados requeridos. **Si el bucket o `R2_PUBLIC_BASE` permite acceso público, los documentos del trámite también podrían ser accesibles por URL.** Los links de descarga del panel vencen en 60 segundos.

Configurar una regla de ciclo de vida para eliminar objetos del prefijo `solicitudes-ingreso-tmp/` luego de 1 día; ese prefijo solo contiene cargas temporales sin confirmar. Los documentos confirmados se copian a `solicitudes-ingreso/` dentro de `R2_BUCKET`.

El asistente guarda los borradores durante 30 días. Los enlaces de firma de aval vencen a los 10 días y solo se emiten en orden. Para mantener el control de abusos entre varias instancias de despliegue, reemplazar el rate limit en memoria por un límite compartido antes de exponer el endpoint a tráfico alto.

**Recuperación ante fallas del formulario:** las respuestas de la API se comprueban antes de interpretar JSON. Las páginas HTML de error, respuestas incompletas, redirecciones inesperadas y fallas de red muestran un mensaje legible sin descartar el borrador existente ni crear otro automáticamente. Solo una respuesta estructurada de acceso vencido, borrador inexistente o solicitud ya enviada permite iniciar uno nuevo. “Reintentar” vuelve a recuperar el borrador sin recargar toda la página. Los errores de infraestructura devuelven 503, no un falso 401 de acceso vencido. Firebase Auth se carga únicamente cuando se necesita para el administrador, sin bloquear al arrancar las rutas de Firestore del formulario.

Ejecutar `npm run test:solicitud-api` para probar estos casos sin crear borradores reales. Ante un error HTML 500 en producción, revisar los Function Logs del despliegue en Vercel y confirmar que se ejecuta Node 24.x; el texto del HTML no permite conocer por sí solo la excepción interna.

### Bandeja de solicitudes y correcciones

- `/admin/solicitudes` abre en **Completadas**. El orden de las categorías es **Completadas → En curso → Revisar → Borrador**. La búsqueda se limita a la categoría elegida. Las versiones históricas se consultan en el detalle, no ocupan filas propias en la bandeja.
- **Reabrir para corrección** crea una versión con el mismo número de trámite y envía un enlace al correo que quedó registrado en la versión anterior. **Editar solicitud** permite preparar la corrección antes de enviarla; luego, desde **En curso**, usá **Enviar enlace**. El solicitante puede modificar campos y documentos sin cuenta. Solo él puede confirmar y firmar; el circuito de los dos avales empieza de nuevo.
- Cada enlace de corrección se canjea una vez y vence a los **10 días**. Desde **En curso** o **Revisar** se puede reemitir si venció, se perdió o falló el correo. Reemitir invalida el enlace y la sesión anterior, pero conserva los cambios guardados. Si la agencia perdió acceso al correo registrado, verificá su identidad por fuera de este flujo antes de gestionar el cambio.
- **Iniciar rectificación** conserva el expediente ya aprobado hasta que la nueva versión tenga las tres firmas. El historial conserva datos, firmas, adjuntos y los PDF originales que llegaron a generarse. No se permite borrar versiones con historial desde la bandeja ni mediante la limpieza de borradores. No hace falta migrar los expedientes existentes.
- **Detecté un error** está en el comprobante y en los nuevos correos de confirmación y avance. Antes de enviar, el formulario muestra los nombres de archivo, permite abrirlos y pide confirmar los correos. Después, el solicitante puede verificar su correo con un enlace de un solo uso de 30 minutos. Si todavía no firmó ningún aval y no hay un aviso pendiente, un error común permite abrir una corrección sin intervención de ACAV. La reapertura invalida las invitaciones anteriores en la misma transacción que verifica el estado del trámite.
- Si ya firmó un aval o el problema es de privacidad o acceso, el aviso queda en **Revisar** sin modificar el expediente ni revocar las invitaciones. Se puede enviar un aviso de privacidad o acceso sin entrar al correo registrado; se identifica como **sin verificar** y no da acceso al expediente. Los avisos de privacidad y acceso salen primero. Después de gestionarlo, usá **Marcar atendido** para retirar el aviso de Revisar. Verificá la identidad por otro canal antes de actuar sobre un aviso sin verificar.

**Antes de publicar:** verificá que el prefijo `solicitudes-ingreso/` no se pueda leer desde ningún dominio público del bucket R2, que `NEXT_PUBLIC_SITE_URL` apunte al portal HTTPS y que Resend no reescriba los enlaces privados con seguimiento de clics. Probá el canje, la carga de archivos y las tres firmas en un entorno de prueba. `npm run test:solicitud-correcciones` cubre el servicio y las rutas con Firestore y R2 simulados.

### Limpieza automática de borradores vacíos

Los borradores completamente vacíos se eliminan tras **48 horas sin actividad**. Retomar el borrador con su enlace válido, guardar datos o iniciar una carga actualiza su actividad. El valor inicial `cantidadSucursales: "0"` no cuenta como contenido. Cualquier dato ingresado (incluso campos antiguos), documento, carga pendiente, firma o nota administrativa protege la solicitud. No se eliminan solicitudes en otros estados ni se aplica archivo automático a borradores con contenido.

El workflow `.github/workflows/limpiar-borradores.yml` de **GitHub Actions** programa una revisión diaria a las **06:17 UTC (03:17 de Argentina)**, sin usar el cron de Vercel. La eliminación ocurre en la primera ejecución posterior a cumplir las 48 horas; GitHub puede demorar las ejecuciones programadas.

Para activarla:

1. Configurar `CRON_SECRET` con un secreto aleatorio robusto en el entorno del portal y desplegar el código.
2. En GitHub → Settings → Secrets and variables → Actions, agregar el **secreto** `CRON_SECRET` con el mismo valor y la **variable** `ACAV_SITE_URL` con el origen HTTPS de producción, sin rutas (ej.: `https://acav.tudominio.com`). No exponer el secreto en variables `NEXT_PUBLIC_*`.
3. Subir el workflow a la rama predeterminada del repositorio y habilitar GitHub Actions. El workflow llama al portal con `Authorization: Bearer <CRON_SECRET>`; no necesita credenciales Firebase ni de almacenamiento en GitHub.
4. Probar desde Actions → Limpiar borradores vacíos → Run workflow, dejando marcada la opción **Simular sin eliminar borradores**. Desmarcarla ejecuta una limpieza real manual. Las ejecuciones programadas realizan la limpieza real.

Para verificar sin borrar, invocar el mismo endpoint con `?dryRun=1` y el encabezado de autorización. Devuelve cantidades revisadas, candidatas, eliminadas, omitidas por actividad concurrente y errores; no devuelve datos personales. Cada eliminación revalida el documento en una transacción y deja un registro mínimo en `solicitudes_ingreso_limpiezas` (ID, motivo y fechas), sin copiar datos del formulario. No se ejecuta ninguna limpieza en la base real al instalar o probar el código.

El PDF de cierre consolida los datos del trámite, la documentación declarada y las tres firmas. Los 12 archivos originales se descargan individualmente desde el panel administrativo; si `R2_BUCKET` es público, los enlaces del panel no impiden el acceso directo al objeto.

**Exportación desde el administrador:** “Exportar PDF actualizado” consulta la solicitud y genera un PDF nuevo en cada descarga, con los datos, firmas y plantilla vigentes. No depende de que exista un PDF guardado y no reemplaza el archivo histórico almacenado ni modifica los correos enviados previamente.

La rúbrica capturada en pantalla queda registrada como evidencia electrónica con timestamp, IP y navegador; no debe anunciarse como firma digital certificada ni como garantía de validez jurídica sin revisión legal específica.

### Diseño de las notificaciones por email

Las invitaciones de aval, las confirmaciones y actualizaciones del solicitante, el expediente final y los avisos administrativos comparten una plantilla institucional adaptable, con logo, resumen, preencabezado y versión de texto simple. Los emails con acciones incluyen un enlace alternativo al botón. `NEXT_PUBLIC_SITE_URL` debe apuntar al origen público HTTPS del portal para los enlaces y el logo; algunos clientes bloquean las imágenes externas hasta que el destinatario las autoriza.

Ejecutar `npm run test:emails` para probar las plantillas y los envíos con Resend simulado, sin enviar mensajes reales. Si se define `ACAV_EMAIL_PREVIEW_DIR` con una carpeta local, las pruebas también guardan seis vistas previas HTML con datos de ejemplo y el logo incrustado para abrirlas sin conexión. Los cambios de diseño se aplican a nuevos envíos; no modifican emails ya recibidos.
