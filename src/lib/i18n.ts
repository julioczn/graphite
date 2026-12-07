// Renderer side of shared/i18n.mjs: a reactive locale so every t() in a
// template re-renders when the language changes.
import { reactive } from 'vue'
import { translate, intlLocale, LOCALES } from '../../shared/i18n.mts'
import type { TParams } from '../../shared/i18n.mts'
import type { LocaleInfo } from '../../shared/bridge.mts'
import { bridge } from './api'

export type { TParams }
export { LOCALES }
export const i18n = reactive<{ pref: LocaleInfo['pref']; locale: LocaleInfo['locale'] }>({ pref: 'system', locale: 'en' })

export function t(key: string, params?: TParams): string {
  return translate(i18n.locale, key, params)
}

export const intl = () => intlLocale(i18n.locale)
export const fmtNumber = (n: unknown, opts?: Intl.NumberFormatOptions) => Number(n).toLocaleString(intl(), opts)
export const fmtTime = (d: string | number | Date, opts: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', second: '2-digit' }) => new Date(d).toLocaleTimeString(intl(), opts)
export const fmtDateTime = (d: string | number | Date, opts?: Intl.DateTimeFormatOptions) => new Date(d).toLocaleString(intl(), opts)

function apply({ pref, locale }: LocaleInfo) {
  i18n.pref = pref
  i18n.locale = locale
  document.documentElement.lang = locale
}

export async function initI18n() {
  apply(await bridge.app.locale())
  bridge.app.onLocale(apply)
}

export async function setLanguage(pref: LocaleInfo['pref']) {
  apply(await bridge.app.setLocale(pref))
}
