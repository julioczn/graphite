// Translations shared by the renderer, the main process and the utility
// process. The pt-BR text itself is the key (gettext style): t('Nova conexão')
// shows it as-is in pt-BR and looks it up in the other languages' dictionaries,
// falling back to the Portuguese when a translation is missing.
//
//   t('Tabela {name} não encontrada', { name })      → interpolation
//   t('{n} linha|{n} linhas', { n })                 → plural (one|other)
//
// Keys must be string literals so scripts/i18n-check.mjs can find them.
import en from './locales/en.mts'
import es from './locales/es.mts'

/** A supported interface language. */
export type Locale = 'pt-BR' | 'en' | 'es'
/** Values for {placeholders}; `n` also picks the plural form. */
export type TParams = Record<string, unknown>
export type Translator = (key: string, params?: TParams) => string

export interface LocaleDef {
  id: Locale
  name: string
  /** BCP 47 tag for Intl (number and date formatting). */
  intl: string
}

export const LOCALES: LocaleDef[] = [
  { id: 'pt-BR', name: 'Português (Brasil)', intl: 'pt-BR' },
  { id: 'en', name: 'English', intl: 'en-US' },
  { id: 'es', name: 'Español', intl: 'es' },
]
export const DEFAULT_LOCALE: Locale = 'en'
const DICTS: Record<Locale, Record<string, string> | null> = { 'pt-BR': null, en, es }

// 'system' or an explicit id → a supported locale, using the OS languages
// (e.g. ['pt-BR', 'en-US']) for 'system'.
export function resolveLocale(pref: string | null | undefined, systemLanguages: readonly unknown[] = []): Locale {
  if (pref && pref !== 'system' && pref in DICTS) return pref as Locale
  for (const lang of systemLanguages) {
    const l = String(lang).toLowerCase()
    if (l.startsWith('pt')) return 'pt-BR'
    if (l.startsWith('es')) return 'es'
    if (l.startsWith('en')) return 'en'
  }
  return DEFAULT_LOCALE
}

export const intlLocale = (locale: string): string => LOCALES.find((l) => l.id === locale)?.intl || 'en-US'

const pluralRules = new Map<string, Intl.PluralRules>()
function pickPlural(locale: string, text: string, n: unknown): string {
  const i = text.indexOf('|')
  if (i < 0) return text
  let rules = pluralRules.get(locale)
  if (!rules) pluralRules.set(locale, (rules = new Intl.PluralRules(intlLocale(locale))))
  return rules.select(Number(n)) === 'one' ? text.slice(0, i) : text.slice(i + 1)
}

export function translate(locale: string, key: string, params?: TParams): string {
  let s = (DICTS as Record<string, Record<string, string> | null | undefined>)[locale]?.[key] ?? key
  if (params) {
    if ('n' in params) s = pickPlural(locale, s, params.n)
    s = s.replace(/\{(\w+)\}/g, (m, k: string) => {
      if (!(k in params)) return m
      const v = params[k]
      return typeof v === 'number' ? v.toLocaleString(intlLocale(locale)) : String(v)
    })
  } else if (s.includes('|')) {
    s = pickPlural(locale, s, 2)
  }
  return s
}

// Module-level locale for the main and utility processes (the renderer keeps
// a reactive one in src/lib/i18n.js).
let current: Locale = DEFAULT_LOCALE
export const setLocale = (locale: string): void => { current = locale in DICTS ? (locale as Locale) : DEFAULT_LOCALE }
export const getLocale = (): Locale => current
export const t: Translator = (key, params) => translate(current, key, params)
