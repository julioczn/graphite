// Preload: exposes a small, explicit API to the renderer.
// `call(name, args)` is an RPC over the MessagePort handed out by main; the
// other methods are whitelisted ipcRenderer.invoke channels.
import { contextBridge, ipcRenderer } from 'electron'
import type { GraphiteBridge, JobInfo, LocaleInfo, LostInfo } from '../shared/bridge.mts'

// The renderer's MessagePort (a DOM one; this build has no DOM lib): the part used here.
interface RendererPort {
  onmessage: ((ev: { data: Reply }) => void) | null
  start(): void
  postMessage(msg: Request): void
}
interface Request {
  id: number
  name: string
  args: Record<string, any>
}
// An RPC answer from the utility process, or what it pushes: a job update, a dropped connection.
interface Reply {
  id?: number
  event?: string
  job?: JobInfo
  lost?: LostInfo
  result?: any
  error?: { message: string; code?: string }
}
interface Pending {
  resolve(value: any): void
  reject(err: Error): void
}

let port: RendererPort | null = null
let seq = 0
const pending = new Map<number, Pending>()
const queue: Request[] = []
const listeners = new Set<(event: string) => void>()
const jobListeners = new Set<(job: JobInfo) => void>()
const lostListeners = new Set<(info: LostInfo) => void>()
const localeListeners = new Set<(info: LocaleInfo) => void>()
// The sandboxed preload can't load shared/i18n.mjs; its one message lives here.
let locale: string = 'en'
const RESTARTED: Record<string, string> = { 'pt-BR': 'O processo de banco de dados reiniciou', en: 'The database process restarted', es: 'El proceso de base de datos se reinició' }
ipcRenderer.on('app:locale', (_e, info: LocaleInfo) => {
  locale = info.locale
  for (const fn of localeListeners) fn(info)
})

function attach(p: RendererPort) {
  port = p
  port.onmessage = ({ data }) => {
    if (data.event === 'job') {
      for (const fn of jobListeners) fn(data.job!)
      return
    }
    if (data.event === 'lost') {
      for (const fn of lostListeners) fn(data.lost!)
      return
    }
    const entry = pending.get(data.id!)
    if (!entry) return
    pending.delete(data.id!)
    if (data.error) {
      const err: Error & { code?: string } = new Error(data.error.message)
      err.code = data.error.code
      entry.reject(err)
    } else {
      entry.resolve(data.result)
    }
  }
  port.start()
  while (queue.length) port.postMessage(queue.shift()!)
}

ipcRenderer.on('port', (e) => attach(e.ports[0] as unknown as RendererPort))
ipcRenderer.on('util-restarted', () => {
  for (const { reject } of pending.values()) reject(new Error(RESTARTED[locale] || RESTARTED.en))
  pending.clear()
  for (const fn of listeners) fn('util-restarted')
})

contextBridge.exposeInMainWorld('graphite', {
  call<T>(name: string, args: Record<string, any> = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const msg: Request = { id: ++seq, name, args }
      pending.set(msg.id, { resolve, reject })
      if (port) port.postMessage(msg)
      else queue.push(msg)
    })
  },
  onEvent(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  },
  onJob(fn) {
    jobListeners.add(fn)
    return () => jobListeners.delete(fn)
  },
  onLost(fn) {
    lostListeners.add(fn)
    return () => lostListeners.delete(fn)
  },
  openFile: (opts) => ipcRenderer.invoke('dialog:openFile', opts),
  choosePath: (opts) => ipcRenderer.invoke('dialog:choosePath', opts),
  showItem: (file) => ipcRenderer.invoke('shell:showItem', file),
  saveFile: (opts) => ipcRenderer.invoke('dialog:saveFile', opts),
  encrypt: (plain) => ipcRenderer.invoke('secret:encrypt', plain),
  decrypt: (stored) => ipcRenderer.invoke('secret:decrypt', stored),
  appInfo: () => ipcRenderer.invoke('app:info'),
  // Interface language: { pref: 'system' | 'pt-BR' | 'en' | 'es', locale }.
  app: {
    locale: () => ipcRenderer.invoke('app:locale').then((info: LocaleInfo) => ((locale = info.locale), info)),
    setLocale: (pref) => ipcRenderer.invoke('app:setLocale', pref),
    onLocale(fn) {
      localeListeners.add(fn)
      return () => localeListeners.delete(fn)
    },
  },

  // Workspaces: export / import files and GitHub sync. The GitHub token goes
  // in (githubToken) and never comes back.
  workspaces: {
    exportFile: (id, format) => ipcRenderer.invoke('ws:export', { id, format }),
    importFile: () => ipcRenderer.invoke('ws:import'),
    github: () => ipcRenderer.invoke('ws:github'),
    githubLogin: () => ipcRenderer.invoke('ws:githubLogin'),
    githubCancel: () => ipcRenderer.invoke('ws:githubCancel'),
    githubToken: (token) => ipcRenderer.invoke('ws:githubToken', token),
    githubLogout: () => ipcRenderer.invoke('ws:githubLogout'),
    repos: () => ipcRenderer.invoke('ws:githubRepos'),
    remoteList: (repo) => ipcRenderer.invoke('ws:remoteList', repo),
    remoteScan: () => ipcRenderer.invoke('ws:remoteScan'),
    openRemote: (repo, dir) => ipcRenderer.invoke('ws:openRemote', { repo, dir }),
    link: (id, repo, dir) => ipcRenderer.invoke('ws:link', { id, repo, dir }),
    unlink: (id) => ipcRenderer.invoke('ws:unlink', id),
    sync: (id) => ipcRenderer.invoke('ws:sync', id),
    setAuto: (id, on) => ipcRenderer.invoke('ws:setAuto', { id, on }),
    touched: (id) => ipcRenderer.invoke('ws:touched', id),
    settings: () => ipcRenderer.invoke('ws:settings'),
    settingsPeek: (repo) => ipcRenderer.invoke('ws:settingsPeek', repo),
    settingsLink: (repo) => ipcRenderer.invoke('ws:settingsLink', repo),
    settingsUnlink: () => ipcRenderer.invoke('ws:settingsUnlink'),
    settingsSync: (local) => ipcRenderer.invoke('ws:settingsSync', local),
    open: (url) => ipcRenderer.invoke('ws:open', url),
    detectTools: () => ipcRenderer.invoke('imp:detect'),
    toolFile: () => ipcRenderer.invoke('imp:file'),
    importTool: (opts) => ipcRenderer.invoke('imp:apply', opts),
    on(event, fn) {
      const channel = { github: 'ws:github', error: 'ws:githubError', changed: 'ws:changed', syncing: 'ws:syncing', remote: 'ws:remote', settings: 'ws:settings' }[event]
      const listener = (_e: Electron.IpcRendererEvent, d: any) => fn(d)
      ipcRenderer.on(channel, listener)
      return () => ipcRenderer.removeListener(channel, listener)
    },
  },

  // Updates from GitHub Releases: check, download (SHA-256 verified), install and relaunch.
  update: {
    state: () => ipcRenderer.invoke('update:state'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    setAuto: (on) => ipcRenderer.invoke('update:setAuto', on),
    openPage: () => ipcRenderer.invoke('update:openPage'),
    onState(fn) {
      const listener = (_e: Electron.IpcRendererEvent, s: any) => fn(s)
      ipcRenderer.on('update:state', listener)
      return () => ipcRenderer.removeListener('update:state', listener)
    },
  },

  // AI: settings, MCP server, approvals, activity and the assistant chat.
  // The API key only goes in (ai.update); it never comes back.
  ai: {
    state: () => ipcRenderer.invoke('ai:state'),
    update: (patch) => ipcRenderer.invoke('ai:update', patch),
    setActive: (info) => ipcRenderer.invoke('ai:setActive', info),
    decide: (id, ok) => ipcRenderer.invoke('ai:decide', { id, ok }),
    pending: () => ipcRenderer.invoke('ai:pending'),
    activity: () => ipcRenderer.invoke('ai:activity'),
    test: () => ipcRenderer.invoke('ai:test'),
    models: (q) => ipcRenderer.invoke('ai:models', q),
    chatSend: (convId, text, context) => ipcRenderer.invoke('ai:chatSend', { convId, text, context }),
    chatStop: (convId) => ipcRenderer.invoke('ai:chatStop', { convId }),
    chatReset: (convId) => ipcRenderer.invoke('ai:chatReset', { convId }),
    on(channel, fn) {
      const allowed = ['ai:approval', 'ai:approvalDone', 'ai:activity', 'ai:mcp', 'ai:chat']
      if (!allowed.includes(channel)) throw new Error('canal não permitido: ' + channel)
      const listener = (_e: Electron.IpcRendererEvent, payload: any) => fn(payload)
      ipcRenderer.on(channel, listener)
      return () => ipcRenderer.removeListener(channel, listener)
    },
  },
} satisfies GraphiteBridge)
