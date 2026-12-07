// Long-running work (backup, restore, export) reported back as progress events.
// A job posts { event: 'job', job } on the renderer's port; the RPC call that
// started it returns right away with the job id.
import { t } from '../../shared/i18n.mts'

/** Where job events go: the renderer's MessagePort. */
export interface JobPort {
  postMessage(message: unknown): void
}

/** A job as the renderer sees it. */
export interface JobState {
  id: string
  kind: string
  title: string
  state: 'running' | 'done' | 'error' | 'cancelled'
  startedAt: number
  done: number
  total: number
  rows: number
  table: string | null
  tablesDone: number
  tables: number
  detail: Record<string, unknown>
  result?: unknown
  error?: string
  finishedAt?: number
}

/** Progress of a byte-based job; extra fields end up in `detail`. */
export interface JobProgress {
  done: number
  total: number
  [key: string]: unknown
}

/** What a running job uses to report progress and check for cancellation. */
export interface Job {
  readonly totalRows: number
  readonly tableCount: number
  check(): void
  plan(tables: readonly unknown[], counts: Record<string, unknown>): void
  table(name: string): void
  rows(n: number): void
  progress(p: JobProgress): void
}

let nextJob = 1
const running = new Map<string, { cancel(): void }>() // id -> { cancel }

export function startJob<T>(port: JobPort, { kind, title }: { kind: string; title: string }, run: (job: Job) => T | Promise<T>): { jobId: string } {
  const id = String(nextJob++)
  let cancelled = false
  let last = 0
  const state: JobState = { id, kind, title, state: 'running', startedAt: Date.now(), done: 0, total: 0, rows: 0, table: null, tablesDone: 0, tables: 0, detail: {} }

  const emit = (force = false) => {
    const now = Date.now()
    if (!force && now - last < 150) return
    last = now
    try {
      port.postMessage({ event: 'job', job: { ...state } })
    } catch {}
  }

  const job: Job = {
    get totalRows() { return state.rows },
    get tableCount() { return state.tables },
    check() {
      if (cancelled) throw Object.assign(new Error(t('Cancelado pelo usuário')), { cancelled: true })
    },
    // Table-based jobs: expected rows are estimates, used only for the bar.
    plan(tables, counts) {
      state.tables = tables.length
      state.total = Object.values(counts).reduce<number>((a, b) => a + (Number(b) || 0), 0)
      emit(true)
    },
    table(name) {
      if (state.table) state.tablesDone++
      state.table = name
      emit(true)
    },
    rows: (n) => {
      state.rows += n
      state.done = state.rows
      emit()
    },
    // Byte-based jobs (restore).
    progress({ done, total, ...detail }) {
      state.done = done
      state.total = total
      state.detail = detail
      emit()
    },
  }

  running.set(id, { cancel: () => { cancelled = true } })
  emit(true)
  Promise.resolve()
    .then(() => run(job))
    .then((result) => {
      if (state.table) state.tablesDone++
      Object.assign(state, { state: 'done', result, finishedAt: Date.now() })
    })
    .catch((e) => Object.assign(state, { state: cancelled ? 'cancelled' : 'error', error: e.message, finishedAt: Date.now() }))
    .finally(() => {
      running.delete(id)
      emit(true)
    })
  return { jobId: id }
}

export function cancelJob(id: string): void {
  running.get(id)?.cancel()
}
