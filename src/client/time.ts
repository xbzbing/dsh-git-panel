import type { GitKey } from './locales.js'

/** Relative-time formatting bound to the locale dictionary. */
type T = (key: GitKey, params?: Record<string, string | number>) => string

/** The moment an ISO string or a number of milliseconds names, in the local
 * zone; null for what is not a moment. */
function localDate(iso: string | number | null): Date | null {
  if (iso === null) return null
  const d = new Date(typeof iso === 'number' ? iso : Date.parse(iso))
  return Number.isNaN(d.getTime()) ? null : d
}

const pad = (n: number): string => String(n).padStart(2, '0')

export function timeAgo(iso: string | number | null, now: number, t: T): string {
  if (iso === null) return ''
  const ms = typeof iso === 'number' ? iso : Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const diff = Math.max(0, now - ms)
  const min = Math.floor(diff / 60000)
  if (min < 1) return t('time.justNow')
  if (min < 60) return t('time.minutesAgo', { n: min })
  const hours = Math.floor(min / 60)
  if (hours < 24) return t('time.hoursAgo', { n: hours })
  const days = Math.floor(hours / 24)
  return t('time.daysAgo', { n: days })
}

/** The local calendar date (YYYY-MM-DD). */
export function absoluteDate(iso: string | number | null): string {
  const d = localDate(iso)
  return d === null ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Absolute local time (YYYY-MM-DD HH:mm) for hover titles. */
export function absoluteTime(iso: string | number | null): string {
  const d = localDate(iso)
  return d === null ? '' : `${absoluteDate(d.getTime())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Absolute local time with seconds (YYYY-MM-DD HH:mm:ss) for detail views. */
export function absoluteDateTime(iso: string | number | null): string {
  const d = localDate(iso)
  if (d === null) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
