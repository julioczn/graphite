// Global app state. Small enough that a reactive object beats a store library.
//
// Every open connection is a session (see newSession) with its own tables,
// tabs and transaction state. One or two sessions are on screen at a time
// (`panes`, side by side); `focus` is the pane the user is working in.
// Components inside a pane get their session with useSession(); code that
// only runs on user input (helpers, menus) may use store.session, the
// focused one.
import { reactive, watch, effectScope, provide, inject } from 'vue'
import type { EffectScope, InjectionKey } from 'vue'
import type { JobInfo } from '../../shared/bridge.mts'
import type { EngineCaps } from '../../shared/engines.mts'
import { call, bridge } from './api'
import { t } from './i18n'
import { touched } from './workspaces'

// --- types ---------------------------------------------------------------------------

/** A connection config as the connection screen builds it (`type` = engine id). */
export interface ConnConfig {
  type: string
  [key: string]: any
}

/** Per-connection preferences kept in its workspace. */
export interface ConnPrefs {
  autoCommit?: boolean
  schema?: string
  [key: string]: any
}

/** The open tabs of a connection, as saved with it (see tabState). */
export type SavedTab =
  | { type: 'query'; title: string; sql: string; savedId: number | null; uid: string; active?: boolean }
  | { type: 'table'; title: string; table: string; schema: string | null; kind?: string; view: string; active?: boolean }
  | { type: 'er'; title: string; scope: string; active?: boolean }

/** A saved connection (app/connections), or an ad-hoc one ({ name, type }). */
export interface SavedConnection {
  id?: number
  name: string
  type: string
  config?: ConnConfig
  prefs?: ConnPrefs
  tabs?: SavedTab[]
  [key: string]: any
}

/** Commit mode and open transaction of a session (electron/lib/session.cts). */
export interface TxState {
  autoCommit: boolean
  open: boolean
  statements: number
}

/** An open connection: what conn/open answered, plus the saved connection. */
export interface Connection {
  saved: SavedConnection | null | undefined
  sId: string
  version: string
  database: string | null | undefined
  schema: string | null | undefined
  dialect: string
  engine: string
  /** What the engine supports (shared/engines.mts). */
  caps: EngineCaps
}

/** conn/open's answer. */
export type ConnOpenResult = Omit<Connection, 'saved'> & { tx: TxState }

/** A table or view in the sidebar (conn/listTables). */
export interface TableInfo {
  schema?: string | null
  name: string
  type: 'table' | 'view' | string
  [key: string]: any
}

/** Which table: a name and, outside the current schema, its schema. */
export interface TableRef {
  name: string
  schema?: string | null
  /** 'table' | 'view'… when known (becomes the table tab's kind). */
  type?: string
  [key: string]: any
}

/** A function, procedure, trigger… (objects/list, electron/lib/objects.cts). */
export interface DbObject {
  name: string
  kind: string
  schema?: string | null
  [key: string]: any
}

/** Table name → column names, for autocomplete (conn/schemaMap). */
export type SchemaMap = Record<string, string[]>

interface TabBase {
  id: number
  title: string
  /** Status bar parts the tab shows while active. */
  status?: string[] | null
}
export interface QueryTab extends TabBase {
  type: 'query'
  sql: string
  savedId: number | null
  /** Key of the tab's local history (versions of its SQL). */
  uid: string
  dirty: boolean
  /** A snippet the editor inserts once it's mounted (sidebar → new tab). */
  snippet?: string
}
export interface TableTab extends TabBase {
  type: 'table'
  table: string
  schema: string | null | undefined
  kind?: string
  view: string
}
export interface ErTab extends TabBase {
  type: 'er'
  scope: string
}
export interface DesignTab extends TabBase {
  type: 'design'
  /** null: a new table. */
  table: string | null
  schema: string | null
}
export interface AdminTab extends TabBase {
  type: 'admin'
  view: string
}
export interface CompareTab extends TabBase {
  type: 'compare'
}
export type Tab = QueryTab | TableTab | ErTab | DesignTab | AdminTab | CompareTab
/** A tab before addTab() numbers it. */
type Unnumbered<T> = T extends Tab ? Omit<T, 'id'> & { id?: number } : never
type NewTab = Unnumbered<Tab>

export type TxChoice = 'commit' | 'rollback' | null
export interface TxPrompt {
  title: string
  message: string
  resolve: (choice: TxChoice) => void
}

/** A dialog open over a session ({ type: 'backup' | 'export' | …, props }). */
export interface SessionDialog {
  type: string
  props?: Record<string, any>
}

export interface Session {
  key: string
  connection: Connection
  tables: TableInfo[]
  objects: DbObject[]
  schemaMap: SchemaMap
  tabs: Tab[]
  activeTabId: number | null
  sidebarPanel: string | null
  tx: TxState
  txVersion: number
  txPrompt: TxPrompt | null
  quickSearch: boolean
  dialog: SessionDialog | null
  persist: boolean
}

export type ToastKind = 'info' | 'success' | 'error'
export interface ToastAction {
  label: string
  run: () => unknown
}
export interface Toast {
  id: number
  text: string
  kind: ToastKind
  action: ToastAction | null
}

/** A background job (backup, restore, export…) as JobsPanel shows it. */
export type Job = JobInfo

/** The connection the assistant may use as "active" (electron/ai). */
export interface ActiveConnection {
  name: string
  type: string
  config: ConnConfig
  savedId: number | null
}

export interface StoreState {
  sessions: Session[]
  panes: string[]
  focus: number
  split: number
  picker: { pane: number } | null
  toasts: Toast[]
  historyVersion: number
  savedVersion: number
  jobs: Job[]
  rowLimit: number
  shortcuts: boolean
  readonly session: Session | null
  readonly connection: Connection | null
}

let tabSeq = 0
let toastSeq = 0

// Rows a query result shows (the rest is counted, not kept). Per machine.
export const ROW_LIMITS = [100, 500, 1000, 5000, 10000, 50000]

export const store = reactive<StoreState>({
  sessions: [],
  panes: [], // session keys on screen, left to right (one or two)
  focus: 0, // index in panes
  split: 50, // left pane width (%) when side by side
  picker: null, // { pane } while the connection screen is open over the sessions
  toasts: [],
  historyVersion: 0,
  savedVersion: 0,
  jobs: [], // backup / restore / export progress, see JobsPanel
  rowLimit: storedLimit(), // rows a query shows, see setRowLimit
  shortcuts: false, // ShortcutsDialog open
  get session(): Session | null {
    return this.sessions.find((s) => s.key === this.panes[this.focus]) || null
  },
  get connection(): Connection | null {
    return this.session?.connection ?? null
  },
})

// --- query row limit ---------------------------------------------------------------
function storedLimit(): number {
  try {
    const n = Number(localStorage.getItem('graphite.rowLimit'))
    return ROW_LIMITS.includes(n) ? n : 100
  } catch {
    return 100
  }
}
export function setRowLimit(n: number) {
  if (!ROW_LIMITS.includes(n)) return
  store.rowLimit = n
  try {
    localStorage.setItem('graphite.rowLimit', String(n))
  } catch {}
}

// --- sessions ----------------------------------------------------------------------
const SESSION: InjectionKey<Session> = Symbol('session')
export const provideSession = (s: Session) => provide(SESSION, s)
export const useSession = () => inject(SESSION)!

interface SessionExtra {
  ai: ActiveConnection
  scope?: EffectScope
  timer?: ReturnType<typeof setTimeout>
}
const extra = new Map<string, SessionExtra>() // key -> { ai, scope }: plain data kept out of the reactive state

function newSession(saved: SavedConnection | null | undefined, info: Omit<ConnOpenResult, 'tx'>, tx: TxState): Session {
  return reactive<Session>({
    key: info.sId,
    connection: { saved, ...info }, // { saved, sId, version, database, schema, dialect, engine, caps }
    tables: [],
    objects: [], // functions, procedures, triggers… (see electron/lib/objects.cjs)
    schemaMap: {},
    tabs: [],
    activeTabId: null,
    sidebarPanel: 'entities',
    tx,
    txVersion: 0, // bumped after commit / rollback so open views can reload
    txPrompt: null, // { title, message, resolve } -> TxDialog
    quickSearch: false,
    dialog: null, // { type: 'backup' | 'restore' | 'export', ...props }
    persist: false, // its tabs are saved with the connection (one session per saved connection)
  })
}

export const sessionBySId = (sId: string | null | undefined) => store.sessions.find((s) => s.key === sId) || null
// How a session is named on screen (connection name, else its database).
export const sessionLabel = (s: Session | null | undefined) => s?.connection?.saved?.name || s?.connection?.database || t('Conexão')
export const isFocused = (s: Session | null | undefined) => store.panes[store.focus] === s?.key

// Put a session on screen in pane `pane` (0 left, 1 right; 1 splits the
// window). A session already on screen just gets the focus.
export function showSession(key: string, pane = store.focus) {
  const at = store.panes.indexOf(key)
  if (at >= 0) return void (store.focus = at)
  if (pane >= store.panes.length) {
    store.panes.push(key)
    store.focus = store.panes.length - 1
  } else {
    store.panes[pane] = key
    store.focus = pane
  }
}

export const focusPane = (i: number) => {
  if (i !== store.focus && i < store.panes.length) store.focus = i
}

// Side by side on / off. Opening it shows a connection that is open but not
// on screen, or the connection screen to pick one for the right side.
export function toggleSplit() {
  if (store.panes.length > 1) {
    store.panes = [store.panes[store.focus]]
    store.focus = 0
    return
  }
  const spare = store.sessions.findLast((s) => !store.panes.includes(s.key))
  if (spare) showSession(spare.key, 1)
  else store.picker = { pane: 1 }
}

export function newConnectionPicker(pane = store.focus) {
  store.picker = { pane }
}

// The assistant works on the focused connection ("active").
watch(() => store.session?.key ?? null, (key) => {
  bridge.ai.setActive(key ? extra.get(key)?.ai ?? null : null)
})

// toast(text, kind, ms, action): action is an optional { label, run } button.
export function toast(text: string, kind: ToastKind = 'info', ms = 3200, action: ToastAction | null = null) {
  const id = ++toastSeq
  store.toasts.push({ id, text, kind, action })
  setTimeout(() => {
    const i = store.toasts.findIndex((t) => t.id === id)
    if (i >= 0) store.toasts.splice(i, 1)
  }, ms)
}

// Tables of the current database / schema are shown unqualified.
const isCurrentSchema = (schema: string | null | undefined, s: Session | null = store.session) => !schema || schema === (s?.connection?.schema ?? 'public')

export function tableKey(t: TableRef, s: Session | null = store.session) {
  return isCurrentSchema(t.schema, s) ? t.name : `${t.schema}.${t.name}`
}

// Commit mode and the last database / schema are remembered per saved
// connection, in its workspace (they travel with it). Older versions kept
// them in localStorage: still read as a fallback.
const modeKey = (saved: SavedConnection | null | undefined) => `graphite.autoCommit.${saved?.id ?? 'adhoc'}`
const schemaKey = (saved: SavedConnection | null | undefined) => `graphite.schema.${saved?.id ?? 'adhoc'}`
function legacy(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function rememberedMode(saved: SavedConnection | null | undefined) {
  if (typeof saved?.prefs?.autoCommit === 'boolean') return saved.prefs.autoCommit
  return legacy(modeKey(saved)) !== 'manual'
}
function setPref(saved: SavedConnection | null | undefined, prefs: ConnPrefs) {
  if (!saved?.id) return
  saved.prefs = { ...(saved.prefs || {}), ...prefs }
  call('app/setConnPrefs', { id: saved.id, prefs }).then(() => touched()).catch(() => {})
}

// --- open tabs, saved per connection ------------------------------------------------
const tabState = (s: Session) => (tab: Tab): SavedTab =>
  tab.type === 'query'
    ? { type: 'query', title: tab.title, sql: tab.sql, savedId: tab.savedId ?? null, uid: tab.uid, active: tab.id === s.activeTabId || undefined }
    : tab.type === 'table'
      ? { type: 'table', title: tab.title, table: tab.table, schema: tab.schema ?? null, kind: tab.kind, view: tab.view, active: tab.id === s.activeTabId || undefined }
      // (the watch below maps every tab; only query / table / er ones are saved)
      : { type: 'er', title: tab.title, scope: (tab as ErTab).scope, active: tab.id === s.activeTabId || undefined }
function flushTabs(s: Session) {
  const x = extra.get(s.key)
  if (x) clearTimeout(x.timer)
  const id = s.connection.saved?.id
  if (!id || !s.persist) return
  const tabs = s.tabs.filter((x) => ['query', 'table', 'er'].includes(x.type)).map(tabState(s))
  s.connection.saved!.tabs = tabs
  call('app/setConnTabs', { id, tabs }).catch(() => {})
}
function watchTabs(s: Session) {
  const x = extra.get(s.key)!
  x.scope = effectScope(true)
  x.scope.run(() =>
    watch(() => [s.tabs.map(tabState(s)), s.activeTabId], () => {
      clearTimeout(x.timer)
      x.timer = setTimeout(() => flushTabs(s), 800)
    }, { deep: true }),
  )
}
window.addEventListener('beforeunload', () => store.sessions.forEach(flushTabs))

function restoreTabs(s: Session, saved: SavedConnection | null | undefined) {
  const list: SavedTab[] = Array.isArray(saved?.tabs) ? saved.tabs : []
  let active: number | null = null
  for (const x of list) {
    const tab =
      x.type === 'query' ? addTab(s, { type: 'query', title: x.title, sql: x.sql || '', savedId: x.savedId ?? null, uid: x.uid || newUid(), dirty: false })
      : x.type === 'table' ? addTab(s, { type: 'table', title: x.title, table: x.table, schema: x.schema ?? null, kind: x.kind, view: x.view || 'data' })
      : x.type === 'er' ? addTab(s, { type: 'er', title: x.title, scope: x.scope })
      : null
    if (tab && x.active) active = tab.id
  }
  if (active) s.activeTabId = active
  return s.tabs.length > 0
}

// What the session's engine supports (shared/engines.mjs).
export const caps = (s: Session | null = store.session): Partial<EngineCaps> => s?.connection?.caps || {}

// Open a connection in a new session, shown in `pane` (by default the one
// the connection screen was opened for, else the focused one).
export async function openConnection(saved: SavedConnection | null | undefined, config: ConnConfig, pane = store.picker?.pane ?? store.focus) {
  const { tx, ...info } = await call<ConnOpenResult>('conn/open', { config, autoCommit: rememberedMode(saved) })
  const s = newSession(saved, info, tx)
  extra.set(s.key, { ai: { name: saved?.name || info.database || t('Conexão aberta'), type: config.type, config, savedId: saved?.id ?? null } })
  try {
    // Reopen on the database / schema picked last time, if it still exists.
    const last = saved?.id ? saved.prefs?.schema || legacy(schemaKey(saved)) : null
    if (last && last !== info.schema && info.dialect !== 'sqlite') {
      await call('conn/useSchema', { sId: info.sId, schema: last })
        .then((r) => Object.assign(s.connection, r))
        .catch(() => {})
    }
    if (saved?.id) call('app/touchConnection', { id: saved.id })
    await refreshEntities(s)
  } catch (e) {
    extra.delete(s.key)
    call('conn/close', { sId: s.key }).catch(() => {})
    throw e
  }
  // The tabs left open last time (on this or another machine), else a blank
  // query. A second session on the same saved connection starts blank and
  // doesn't save its tabs.
  s.persist = !!saved?.id && !store.sessions.some((x) => x.connection.saved?.id === saved.id)
  if (!(s.persist && restoreTabs(s, saved))) newQueryTab(s)
  store.sessions.push(s)
  showSession(s.key, Math.min(pane, store.panes.length))
  store.picker = null
  if (s.persist) watchTabs(s)
  return s
}

// Close a session (asks about an open transaction first). Resolves false
// when the user cancels.
export async function closeConnection(s: Session | null = store.session) {
  if (!s) return false
  if (s.tx.open && !(await settleTx(s, t('Desconectar com uma transação aberta?')))) return false
  flushTabs(s)
  await call('conn/close', { sId: s.key }).catch(() => {})
  dropSession(s)
  return true
}

function dropSession(s: Session) {
  extra.get(s.key)?.scope?.stop()
  extra.delete(s.key)
  const i = store.sessions.indexOf(s)
  if (i >= 0) store.sessions.splice(i, 1)
  const p = store.panes.indexOf(s.key)
  if (p < 0) return
  // Alone on screen: the next open connection takes its place. Side by side:
  // the other pane takes the whole window.
  const spare = store.panes.length === 1 && store.sessions.findLast((x) => !store.panes.includes(x.key))
  if (spare) store.panes[p] = spare.key
  else {
    store.panes.splice(p, 1)
    store.focus = Math.max(0, Math.min(store.focus, store.panes.length - 1))
  }
}

// The database process restarted: every session is gone.
export function dropAllSessions() {
  for (const s of [...store.sessions]) dropSession(s)
  store.picker = null
}

function txLabel(s: Session) {
  const n = s.tx.statements
  return n
    ? t('A transação aberta tem {n} alteração sem commit.|A transação aberta tem {n} alterações sem commit.', { n })
    : t('Há uma transação aberta, sem alterações.')
}

// Ask the user to commit or roll back the session's open transaction.
// Resolves false when they cancel.
export function settleTx(s: Session, title: string) {
  showSession(s.key)
  return new Promise<boolean>((resolve) => {
    s.txPrompt = {
      title,
      message: txLabel(s),
      resolve: async (choice) => {
        s.txPrompt = null
        if (!choice) return resolve(false)
        try {
          await (choice === 'commit' ? commit(s) : rollback(s))
          resolve(true)
        } catch {
          resolve(false)
        }
      },
    }
  })
}

export async function setAutoCommit(s: Session, on: boolean) {
  if (on === s.tx.autoCommit) return
  if (on && s.tx.open && !(await settleTx(s, t('Mudar para auto-commit?')))) return
  s.tx = await call('tx/setAutoCommit', { sId: s.key, on })
  setPref(s.connection.saved, { autoCommit: on })
  toast(on ? t('Auto-commit ativado') : t('Modo manual: use Commit ou Rollback para encerrar a transação'))
}

async function endTx(s: Session, action: 'commit' | 'rollback') {
  try {
    s.tx = await call(`tx/${action}`, { sId: s.key })
    s.txVersion++
    toast(action === 'commit' ? t('Commit realizado') : t('Rollback realizado'), 'success')
  } catch (e) {
    const msg = action === 'commit' ? t('Falha no commit: {error}', { error: e.message }) : t('Falha no rollback: {error}', { error: e.message })
    toast(msg, 'error', 7000)
    s.tx = await call('tx/state', { sId: s.key }).catch(() => s.tx)
    throw e
  }
}

export const commit = (s: Session) => endTx(s, 'commit')
export const rollback = (s: Session) => endTx(s, 'rollback')

// Switch database (MySQL: USE) or schema (PostgreSQL: search_path).
export async function useSchema(s: Session, name: string) {
  const c = s.connection
  if (name === c.schema) return
  if (c.dialect === 'postgres' && s.tx.open && !(await settleTx(s, t('Trocar de schema?')))) return
  const r = await call('conn/useSchema', { sId: s.key, schema: name })
  Object.assign(c, r)
  if (r.schema) setPref(c.saved, { schema: r.schema })
  await refreshEntities(s)
}

// --- long-running jobs ------------------------------------------------------------

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}
export { formatBytes }

const jobSession = new Map<Job['id'], string>() // jobId -> sId of the session that started it

bridge.onJob((job) => {
  const i = store.jobs.findIndex((j) => j.id === job.id)
  const prev = store.jobs[i]
  if (i >= 0) store.jobs[i] = { ...prev, ...job }
  else store.jobs.push(job)
  if (prev?.state === 'running' && job.state !== 'running') finishJob(job)
})

function finishJob(job: Job) {
  const show = (file: string): ToastAction => ({ label: t('Mostrar na pasta'), run: () => bridge.showItem(file) })
  if (job.state === 'error') return toast(t('{title}: falhou', { title: job.title }), 'error', 6000)
  if (job.state === 'cancelled') return toast(t('{title}: cancelado', { title: job.title }), 'info')
  const r = job.result
  if (job.kind === 'backup') toast(`${t('Backup concluído')} · ${t('{n} linha|{n} linhas', { n: r.rows })} · ${formatBytes(r.size)}`, 'success', 8000, show(r.file))
  if (job.kind === 'export') {
    toast(`${t('Exportação concluída')} · ${t('{n} linha|{n} linhas', { n: r.rows })}`, 'success', 8000, show(r.file || r.files[0]))
    // What the format couldn't hold as is (Excel's limits).
    for (const note of r.notes || []) toast(note, 'info', 12000)
  }
  if (job.kind === 'import') {
    toast(`${t('Importação concluída')} · ${t('{n} linha|{n} linhas', { n: r.rows })}${r.errors?.length ? ` · ${t('{n} erro|{n} erros', { n: r.errors.length })}` : ''}`, r.errors?.length ? 'error' : 'success', 8000)
    const s = sessionBySId(jobSession.get(job.id))
    if (s) {
      refreshEntities(s).catch(() => {})
      s.txVersion++
    }
  }
  if (job.kind === 'mock') {
    toast(`${t('Dados de teste gerados')} · ${t('{n} linha|{n} linhas', { n: r.rows })}`, 'success', 6000)
    const s = sessionBySId(jobSession.get(job.id))
    if (s) s.txVersion++
  }
  if (job.kind === 'transfer') {
    toast(`${t('Cópia concluída')} · ${t('{n} linha|{n} linhas', { n: r.tables.reduce((a: number, x: { rows: number }) => a + x.rows, 0) })}`, 'success', 8000)
    const target = sessionBySId(jobTarget.get(job.id))
    if (target) {
      refreshEntities(target).catch(() => {})
      target.txVersion++
    }
  }
  if (job.kind === 'restore') {
    toast(`${t('Restore concluído')} · ${t('{n} instrução|{n} instruções', { n: r.statements })}${r.errors.length ? ` · ${t('{n} erro|{n} erros', { n: r.errors.length })}` : ''}`, r.errors.length ? 'error' : 'success', 8000)
    const s = sessionBySId(jobSession.get(job.id))
    if (s) {
      refreshEntities(s).catch(() => {})
      s.txVersion++ // open table tabs reload
    }
  }
  // Successful jobs leave the panel on their own; failures stay until dismissed.
  if (!r?.errors?.length) setTimeout(() => dismissJob(job.id), 6000)
}


const jobTarget = new Map<Job['id'], string>() // jobId -> sId of the other connection (transfer)

export async function startJob(s: Session, handler: string, args: Record<string, any>): Promise<string> {
  // Dialog state is reactive (Proxy), which structured clone refuses: send plain data.
  const plain = JSON.parse(JSON.stringify(args))
  const { jobId } = await call(handler, { sId: s.key, ...plain })
  jobSession.set(jobId, s.key)
  if (plain.targetSId) jobTarget.set(jobId, plain.targetSId)
  return jobId
}

export const cancelJob = (id: Job['id']) => call('job/cancel', { jobId: id })
export function dismissJob(id: Job['id']) {
  const i = store.jobs.findIndex((j) => j.id === id && j.state !== 'running')
  if (i >= 0) store.jobs.splice(i, 1)
}

export function openErTab(s: Session) {
  const c = s.connection
  const scope = c.schema || c.database || t('banco')
  const existing = s.tabs.find((t) => t.type === 'er' && t.scope === scope)
  if (existing) return (s.activeTabId = existing.id)
  addTab(s, { type: 'er', title: `${t('Diagrama ER')} · ${scope}`, scope })
}

export async function refreshEntities(s: Session) {
  const sId = s.key
  // PostgreSQL lists only the chosen schema; MySQL lists the current database.
  s.tables = await call('conn/listTables', { sId, schema: s.connection.schema ?? null })
  s.schemaMap = await call('conn/schemaMap', { sId }).catch(() => ({}))
  s.objects = caps(s).sql === false ? [] : await call('objects/list', { sId, schema: s.connection.schema ?? null }).catch(() => [])
}

function addTab(s: Session, tab: NewTab): Tab {
  tab.id = ++tabSeq
  s.tabs.push(tab as Tab)
  s.activeTabId = tab.id
  return tab as Tab
}

// Query tabs carry a uid: their local history (versions of the SQL) is kept under it.
export const newUid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random())

export function newQueryTab(s: Session, sql = '', title?: string, savedId: number | null = null) {
  const n = s.tabs.filter((t) => t.type === 'query').length + 1
  return addTab(s, { type: 'query', title: title || t('Consulta #{n}', { n }), sql, savedId, uid: newUid(), dirty: false }) as QueryTab
}

// The code of a function, trigger, view… in a new query tab, ready to edit and run.
export async function openObjectSource(s: Session, obj: DbObject) {
  try {
    const sql = await call<string | null>('objects/source', { sId: s.key, obj: JSON.parse(JSON.stringify(obj)) })
    if (!sql) return toast(t('O banco não devolveu o código de {name} (falta permissão?)', { name: obj.name }), 'error', 6000)
    newQueryTab(s, sql, obj.name)
  } catch (e) {
    toast(e.message, 'error', 6000)
  }
}

// Table designer: an existing table, or a new one (table = null).
export function openDesignTab(s: Session, table: TableRef | null = null) {
  if (table) {
    const existing = s.tabs.find((x) => x.type === 'design' && x.table === table.name && x.schema === (table.schema ?? null))
    if (existing) return (s.activeTabId = existing.id)
  }
  return addTab(s, { type: 'design', title: table ? t('Editar {name}', { name: table.name }) : t('Nova tabela'), table: table?.name ?? null, schema: table?.schema ?? s.connection.schema ?? null })
}

// One admin tab per connection (sessions, locks, users, server).
export function openAdminTab(s: Session, view = 'sessions') {
  const existing = s.tabs.find((x): x is AdminTab => x.type === 'admin')
  if (existing) {
    existing.view = view
    return (s.activeTabId = existing.id)
  }
  return addTab(s, { type: 'admin', title: t('Administração'), view })
}

export function openCompareTab(s: Session) {
  return addTab(s, { type: 'compare', title: t('Comparar schemas') })
}

export function openTableTab(s: Session, table: TableRef, view = 'data') {
  const existing = s.tabs.find((t): t is TableTab => t.type === 'table' && t.table === table.name && t.schema === table.schema)
  if (existing) {
    existing.view = view
    s.activeTabId = existing.id
    return existing
  }
  return addTab(s, { type: 'table', title: tableKey(table, s), table: table.name, schema: table.schema, kind: table.type, view })
}

export function closeTab(s: Session, id: number) {
  const i = s.tabs.findIndex((t) => t.id === id)
  if (i < 0) return
  s.tabs.splice(i, 1)
  if (s.activeTabId === id) {
    const next = s.tabs[i] || s.tabs[i - 1]
    s.activeTabId = next ? next.id : null
  }
}

export function selectSql(s: Session, table: TableRef) {
  const d = s.connection.dialect
  const q = (x: string | null | undefined) => (d === 'mysql' || d === 'clickhouse' || d === 'bigquery' ? '`' + x + '`' : d === 'mssql' ? `[${x}]` : `"${x}"`)
  const name = isCurrentSchema(table.schema, s) ? q(table.name) : `${q(table.schema)}.${q(table.name)}`
  if (d === 'mssql') return `select top 100 *\nfrom ${name};`
  if (d === 'oracle' || d === 'firebird') return `select *\nfrom ${name}\nfetch first 100 rows only;`
  return `select *\nfrom ${name}\nlimit 100;`
}
