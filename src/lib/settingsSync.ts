// The user's preferences on every machine: shortcuts (profile and the keys
// changed in each), editor options and the row limit, synced through GitHub
// with .graphite/settings.yml (electron/github-sync.cts merges and writes it).
// They stay in localStorage here; this collects them, applies what comes back
// (each value checked) and decides when to sync: on start, a few seconds after
// a change and every 10 minutes.
import { reactive, watch } from 'vue'
import { bridge } from './api'
import { t } from './i18n'
import { store, setRowLimit, toast, ROW_LIMITS } from './store'
import { keymapPrefs, cleanCustom, isProfile } from './keymaps'
import { editorPrefs } from './editorPrefs'
import { workspaces } from './workspaces'
import type { SettingsSyncState } from '../../shared/bridge.mts'

const api = () => bridge.workspaces
const CHANGED = 'graphite.settings.changedAt'
const AFTER_EDIT = 5000
const EVERY = 10 * 60 * 1000

export const settingsSync = reactive<SettingsSyncState & { syncing: boolean }>({ repo: null, lastSyncAt: null, lastError: null, syncing: false })

/** What syncs. */
export function collect() {
  return {
    keymap: { profile: keymapPrefs.profile, custom: JSON.parse(JSON.stringify(keymapPrefs.custom)) },
    editor: { vim: editorPrefs.vim, lint: editorPrefs.lint, color: editorPrefs.color },
    rowLimit: store.rowLimit,
  }
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
let applied = ''

function apply(s: Record<string, unknown>) {
  const keymap = obj(s.keymap), editor = obj(s.editor)
  if (isProfile(keymap.profile)) keymapPrefs.profile = keymap.profile
  keymapPrefs.custom = cleanCustom(keymap.custom)
  for (const k of ['vim', 'lint', 'color'] as const) if (typeof editor[k] === 'boolean') editorPrefs[k] = editor[k]
  if (typeof s.rowLimit === 'number' && ROW_LIMITS.includes(s.rowLimit)) setRowLimit(s.rowLimit)
  // Not a change made here: it mustn't look newer than the file.
  applied = JSON.stringify(collect())
}

const changedAt = () => {
  try {
    return localStorage.getItem(CHANGED)
  } catch {
    return null
  }
}

let running: Promise<unknown> | null = null
export async function syncSettings({ quiet = true } = {}) {
  if (!settingsSync.repo || !workspaces.github.login) return
  if (running) return running
  settingsSync.syncing = true
  const first = !settingsSync.lastSyncAt
  running = (async () => {
    try {
      const r = await api().settingsSync({ settings: collect(), changedAt: changedAt() })
      if (r.pulled) {
        apply(r.settings)
        if (first) toast(t('Preferências trazidas de {repo}', { repo: settingsSync.repo }), 'success', 5000)
      }
    } catch (e) {
      if (!quiet) throw e
    } finally {
      settingsSync.syncing = false
      running = null
    }
  })()
  return running
}

export async function linkSettings(repo: string) {
  Object.assign(settingsSync, await api().settingsLink(repo))
  await syncSettings({ quiet: false })
}
export async function unlinkSettings() {
  Object.assign(settingsSync, await api().settingsUnlink())
}
export const peekSettings = (repo: string) => api().settingsPeek(repo)

let timer: ReturnType<typeof setTimeout> | undefined
export async function initSettingsSync() {
  Object.assign(settingsSync, await api().settings())
  applied = JSON.stringify(collect())
  api().on('settings', (s: SettingsSyncState) => {
    const was = settingsSync.repo
    Object.assign(settingsSync, s)
    // Turned on by the main process (a workspace linked from GitHub).
    if (s.repo && s.repo !== was) syncSettings()
  })
  // A change made here: note when, and sync once things settle.
  watch(collect, (v) => {
    const now = JSON.stringify(v)
    if (now === applied) return
    applied = now
    try {
      localStorage.setItem(CHANGED, new Date().toISOString())
    } catch {}
    clearTimeout(timer)
    timer = setTimeout(() => syncSettings(), AFTER_EDIT)
  }, { deep: true })
  watch(() => workspaces.github.login, (login) => login && syncSettings())
  setInterval(() => syncSettings(), EVERY)
  syncSettings()
}
