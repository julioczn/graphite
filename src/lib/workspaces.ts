// Workspaces: named sets of connections, saved queries, snippets, open tabs and
// per-connection preferences. One is active; the connection screen, the saved
// queries and the snippets show the active one. A workspace can be exported
// to a JSON / YAML file or synced with a private GitHub repository (main
// process, electron/github-sync.cjs).
import { reactive } from 'vue'
import { call, bridge } from './api'
import { t } from './i18n'
import { toast } from './store'

// --- types ---------------------------------------------------------------------------

/** A snippet of the workspace (Meus snippets). */
export interface Snippet {
  trigger: string
  title?: string
  body: string
}

/** Where a workspace syncs to on GitHub. */
export interface WorkspaceRemote {
  repo: string
  branch?: string | null
  dir: string
  auto?: boolean
  lastSha?: string | null
  lastSyncAt?: string
  lastError?: string | null
}

/** A workspace as app/workspaces lists it. */
export interface Workspace {
  id: number
  uid: string
  name: string
  connections: number
  queries: number
  snippets: Snippet[]
  remote: WorkspaceRemote | null
  [key: string]: any
}

/** A workspace found in a GitHub repository (localId: the local copy, if any). */
export interface RemoteWorkspace {
  repo: string
  branch?: string
  dir: string
  name: string
  connections: number
  queries: number
  localId?: number | null
}

/** GitHub sign-in state (electron/github-sync.cts). */
export interface GithubState {
  login: string | null
  method: 'app' | 'token' | null
  deviceFlow: boolean
  installUrl: string | null
  pending: { userCode: string; uri: string } | null
}

export type WorkspaceDialog = 'github' | 'snippets' | 'tools' | { type: 'name'; id?: number; name: string } | null

/** The sync result workspaces.sync answers. */
export interface SyncResult {
  pulled?: boolean
  pushed?: boolean
  conflicts: string[]
  [key: string]: any
}

export interface WorkspacesState {
  list: Workspace[]
  activeId: number | null
  version: number
  github: GithubState
  syncing: Record<number, boolean>
  remote: RemoteWorkspace[]
  dialog: WorkspaceDialog
  snippetDraft: string | null
}

const KEY = 'graphite.workspace'
// GraphiteBridge types workspace ids as strings, but they are numbers
// (app/workspaces); remoteList() without a repository lists every reachable one.
const api = () => bridge.workspaces

export const workspaces = reactive<WorkspacesState>({
  list: [],
  activeId: null,
  version: 0, // bumped when the active workspace's contents change elsewhere (sync, import)
  github: { login: null, method: null, deviceFlow: false, installUrl: null, pending: null },
  syncing: {}, // id → true while a sync runs
  remote: [], // workspaces in the linked / reachable GitHub repositories: { repo, dir, name, connections, queries, localId }
  dialog: null, // 'github' | 'snippets' | { type: 'name', id?, name }
  snippetDraft: null, // body to prefill a new snippet with
})

export const activeWorkspace = () => workspaces.list.find((w) => w.id === workspaces.activeId) || workspaces.list[0] || null
export const activeId = () => activeWorkspace()?.id ?? 1
const clean = (e: any) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export async function loadWorkspaces() {
  workspaces.list = await call('app/workspaces')
  if (!workspaces.list.some((w) => w.id === workspaces.activeId)) {
    let stored: number | null = null
    try {
      stored = Number(localStorage.getItem(KEY))
    } catch {}
    workspaces.activeId = workspaces.list.some((w) => w.id === stored) ? stored : workspaces.list[0]?.id ?? 1
  }
}

export function setActive(id: number) {
  workspaces.activeId = id
  try {
    localStorage.setItem(KEY, String(id))
  } catch {}
  workspaces.version++
}

// Something in the active workspace changed here: GitHub sync picks it up shortly.
export function touched(id = activeId()) {
  if (workspaces.list.find((w) => w.id === id)?.remote) api().touched(id)
}

export async function saveWorkspace(id: number | null | undefined, name: string) {
  const newId = await call<number>('app/saveWorkspace', { workspace: { id, name } })
  await loadWorkspaces()
  if (!id) setActive(newId)
  else touched(id)
  return newId
}

export async function deleteWorkspace(id: number) {
  const w = workspaces.list.find((x) => x.id === id)!
  const what = t('{connections} conexões e {queries} consultas salvas', { connections: w.connections, queries: w.queries })
  if (!confirm(t('Excluir o workspace "{name}" e tudo o que ele tem ({what})? Isso não apaga nada no GitHub.', { name: w.name, what }))) return
  try {
    await call('app/deleteWorkspace', { id })
  } catch (e) {
    return toast(clean(e), 'error')
  }
  await loadWorkspaces()
  setActive(workspaces.list[0].id)
}

export async function exportWorkspace(id: number, format?: string) {
  try {
    const file = await api().exportFile(id, format)
    if (file) toast(t('Workspace exportado: {file}', { file }), 'success', 5000)
  } catch (e) {
    toast(clean(e), 'error', 8000)
  }
}

export async function importWorkspace() {
  try {
    const id = await api().importFile()
    if (!id) return
    await loadWorkspaces()
    setActive(id)
    toast(t('Workspace importado: {name}. Informe as senhas ao conectar.', { name: activeWorkspace()!.name }), 'success', 6000)
  } catch (e) {
    toast(clean(e), 'error', 8000)
  }
}

export async function saveSnippets(snippets: Snippet[]) {
  const id = activeId()
  const saved = await call<Snippet[]>('app/saveSnippets', { id, snippets })
  const w = workspaces.list.find((x) => x.id === id)
  if (w) w.snippets = saved
  touched(id)
  return saved
}

// --- GitHub ----------------------------------------------------------------------

export async function syncNow(id = activeId(), { quiet = false }: { quiet?: boolean } = {}): Promise<SyncResult> {
  workspaces.syncing[id] = true
  try {
    const r: SyncResult = await api().sync(id)
    if (r.conflicts.length) toast(t('Editado aqui e no GitHub ao mesmo tempo, mantive as duas versões: {names}', { names: r.conflicts.join(', ') }), 'info', 9000)
    else if (!quiet) toast(r.pulled || r.pushed ? t('Workspace sincronizado com o GitHub') : t('Workspace já está em dia com o GitHub'), 'success')
    return r
  } catch (e) {
    toast(t('Falha ao sincronizar: {error}', { error: clean(e) }), 'error', 9000)
    throw e
  } finally {
    delete workspaces.syncing[id]
  }
}

// Workspaces in the repository that aren't on this machine yet (pushed from another one).
export const remoteOnly = () => workspaces.remote.filter((r) => !r.localId)

export async function openRemote(r: RemoteWorkspace) {
  try {
    const { id, existed }: { id: number; existed: boolean } = await api().openRemote(r.repo, r.dir)
    await loadWorkspaces()
    setActive(id)
    if (!existed) toast(t('Workspace "{name}" trazido do GitHub. Informe as senhas ao conectar.', { name: activeWorkspace()?.name || r.name }), 'success', 6000)
    return id
  } catch (e) {
    toast(clean(e), 'error', 8000)
  }
}

export const github = {
  login: () => api().githubLogin().catch((e) => toast(clean(e), 'error', 8000)),
  cancel: () => api().githubCancel(),
  token: (tok: string) => api().githubToken(tok),
  logout: () => api().githubLogout(),
  repos: () => api().repos(),
  remoteIn: (repo: string) => api().remoteList(repo),
  scan: () => api().remoteScan().then((list: RemoteWorkspace[]) => (workspaces.remote = list)),
  link: (id: number, repo: string, dir: string) => api().link(id, repo, dir),
  unlink: (id: number) => api().unlink(id),
  setAuto: (id: number, on: boolean) => api().setAuto(id, on),
  open: (url: string) => api().open(url),
}
export { clean as cleanError }

export async function initWorkspaces() {
  await loadWorkspaces()
  workspaces.github = await api().github()
  api().on('github', (s: GithubState) => (workspaces.github = s))
  api().on('error', (msg: string) => toast(msg, 'error', 8000))
  workspaces.remote = await api().remoteList()
  let told = false
  api().on('remote', (list: RemoteWorkspace[]) => {
    workspaces.remote = list
    const n = remoteOnly().length
    // Tell once per session: the list sits in the workspace menu.
    if (n && !told) {
      told = true
      toast(t('{n} workspace no GitHub ainda não está nesta máquina. Abra pelo menu de workspaces.|{n} workspaces no GitHub ainda não estão nesta máquina. Abra pelo menu de workspaces.', { n }), 'info', 8000)
    }
  })
  api().on('syncing', ({ id, on }: { id: number; on: boolean }) => {
    if (on) workspaces.syncing[id] = true
    else delete workspaces.syncing[id]
  })
  api().on('changed', async (d: { id: number; remoteOnly?: boolean; pulled?: boolean }) => {
    await loadWorkspaces()
    if (d.id === workspaces.activeId && !d.remoteOnly && d.pulled) workspaces.version++
  })
}
