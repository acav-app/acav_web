export const TIPOS_REPORTE_INGRESO = {
  archivo: 'Archivo equivocado',
  avales: 'Agencia o correo de un aval',
  datos: 'Datos de la solicitud',
  privacidad: 'Problema de privacidad',
  acceso: 'Problema con el correo o el acceso',
  otro: 'Otro error',
} as const

export type TipoReporteIngreso = keyof typeof TIPOS_REPORTE_INGRESO
export type OrigenReporteIngreso = 'verificado' | 'sinVerificar'

export interface ReporteIngreso {
  tipo: TipoReporteIngreso
  motivo: string
  contacto?: string
  creadoEn: string
  estado: 'pendiente' | 'resuelto'
  resueltoEn?: string
  resueltoPor?: string
}

export type ReportesIngreso = Partial<Record<OrigenReporteIngreso, ReporteIngreso>>

export function esTipoReporteIngreso(value: unknown): value is TipoReporteIngreso {
  return typeof value === 'string' && Object.hasOwn(TIPOS_REPORTE_INGRESO, value)
}

export function esReportePrioritario(tipo: TipoReporteIngreso) {
  return tipo === 'privacidad' || tipo === 'acceso'
}

export function prioridadReportesIngreso(reportes?: ReportesIngreso) {
  const pendientes = Object.values(reportes ?? {}).filter((reporte) => reporte.estado === 'pendiente')
  return pendientes.some(({ tipo }) => esReportePrioritario(tipo)) ? 2 : pendientes.length ? 1 : 0
}

export function rutaReportarIngreso(id: string) {
  return `/socios/asociate/avisar/${encodeURIComponent(id)}`
}
