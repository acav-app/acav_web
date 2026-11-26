import type { EstadoIngreso } from './types'

export const BANDEJA_INGRESO = [
  { id: 'completadas', label: 'Completadas' },
  { id: 'en-curso', label: 'En curso' },
  { id: 'revisar', label: 'Revisar' },
  { id: 'borrador', label: 'Borrador' },
] as const

export type BandejaIngreso = (typeof BANDEJA_INGRESO)[number]['id']
export type ConteosIngreso = Record<BandejaIngreso, number>

export function categoriaIngreso(estado: EstadoIngreso): BandejaIngreso | undefined {
  switch (estado) {
    case 'COMPLETADO_APROBADO': return 'completadas'
    case 'EN_CORRECCION':
    case 'PENDIENTE_AVAL_1':
    case 'PENDIENTE_AVAL_2': return 'en-curso'
    case 'CORRECCION_VENCIDA':
    case 'RECHAZADA':
    case 'VENCIDO': return 'revisar'
    case 'BORRADOR': return 'borrador'
  }
}

export function estadoVisibleIngreso(
  estado: EstadoIngreso,
  expiresAt: string | null,
  draftExpiresAt?: string,
  now = Date.now(),
): EstadoIngreso {
  if (estado === 'EN_CORRECCION' && Date.parse(draftExpiresAt ?? '') <= now) return 'CORRECCION_VENCIDA'
  if ((estado === 'PENDIENTE_AVAL_1' || estado === 'PENDIENTE_AVAL_2') && Date.parse(expiresAt ?? '') <= now) return 'VENCIDO'
  return estado
}
