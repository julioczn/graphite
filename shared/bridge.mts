// What the preload script exposes to the renderer as `window.graphite`.
// Type-only: the preload implements it, the renderer consumes it.

export type Unsubscribe = () => void

/** Interface language: the preference and the locale it resolved to. */
export interface LocaleInfo {
  pref: 'system' | 'pt-BR' | 'en' | 'es'
  locale: 'pt-BR' | 'en' | 'es'
  [key: string]: any
}

export interface FileDialogOptions {
  title?: string
  defaultPath?: string
  filters?: { name: string; extensions: string[] }[]
  properties?: string[]
  [key: string]: any
}

/** A background job (export, backup, import…) as reported to the renderer. */
export interface JobInfo {
  id: string | number
  [key: string]: any
}

/** Workspace ids are the local database's integer ids. */
export type WorkspaceId = number

export interface WorkspacesBridge {
  exportFile(id: WorkspaceId, format?: string): Promise<any>
  importFile(): Promise<any>
  github(): Promise<any>
  githubLogin(): Promise<any>
  githubCancel(): Promise<any>
  githubToken(token: string): Promise<any>
  githubLogout(): Promise<any>
  repos(): Promise<any>
  /** No repo: the cached list from the last scan. */
  remoteList(repo?: string): Promise<any>
  remoteScan(): Promise<any>
  openRemote(repo: string, dir: string): Promise<any>
  link(id: WorkspaceId, repo: string, dir: string): Promise<any>
  unlink(id: WorkspaceId): Promise<any>
  sync(id: WorkspaceId): Promise<any>
  setAuto(id: WorkspaceId, on: boolean): Promise<any>
  touched(id: WorkspaceId): Promise<any>
  open(url: string): Promise<any>
  detectTools(): Promise<any>
  toolFile(): Promise<any>
  importTool(opts: any): Promise<any>
  on(event: 'github' | 'error' | 'changed' | 'syncing' | 'remote', fn: (data: any) => void): Unsubscribe
}

export interface UpdateBridge {
  state(): Promise<any>
  check(): Promise<any>
  download(): Promise<any>
  install(): Promise<any>
  setAuto(on: boolean): Promise<any>
  openPage(): Promise<any>
  onState(fn: (state: any) => void): Unsubscribe
}

export type AiChannel = 'ai:approval' | 'ai:approvalDone' | 'ai:activity' | 'ai:mcp' | 'ai:chat'

export interface AiBridge {
  state(): Promise<any>
  update(patch: Record<string, any>): Promise<any>
  setActive(info: any): Promise<any>
  decide(id: string | number, ok: boolean): Promise<any>
  pending(): Promise<any>
  activity(): Promise<any>
  test(): Promise<any>
  models(q?: any): Promise<any>
  chatSend(convId: string, text: string, context?: any): Promise<any>
  chatStop(convId: string): Promise<any>
  chatReset(convId: string): Promise<any>
  on(channel: AiChannel, fn: (payload: any) => void): Unsubscribe
}

export interface GraphiteBridge {
  /** RPC to the utility process (databases, jobs, local store). */
  call<T = any>(name: string, args?: Record<string, any>): Promise<T>
  onEvent(fn: (event: string) => void): Unsubscribe
  onJob(fn: (job: JobInfo) => void): Unsubscribe
  openFile(opts?: FileDialogOptions): Promise<any>
  choosePath(opts?: FileDialogOptions): Promise<any>
  showItem(file: string): Promise<any>
  saveFile(opts?: FileDialogOptions): Promise<any>
  encrypt(plain: string): Promise<string>
  decrypt(stored: string): Promise<string>
  appInfo(): Promise<any>
  app: {
    locale(): Promise<LocaleInfo>
    setLocale(pref: LocaleInfo['pref']): Promise<any>
    onLocale(fn: (info: LocaleInfo) => void): Unsubscribe
  }
  workspaces: WorkspacesBridge
  update: UpdateBridge
  ai: AiBridge
}
