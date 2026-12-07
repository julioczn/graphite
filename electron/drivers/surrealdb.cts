// SurrealDB 2.x over its HTTP /sql endpoint (no SDK).
//
// - Namespace and database go in the Surreal-NS / Surreal-DB headers; the
//   picker switches databases inside the namespace.
// - Tables come from INFO FOR DB; columns from the table's defined fields plus
//   a sample of records (schemaless tables).
// - Integers beyond 2^53 keep every digit (JSON source text access).
// - Grid edits: one BEGIN … COMMIT request that THROWs (rolling everything
//   back) if a record no longer exists. Values are s"…" literals (a plain
//   string that looks like a record id or date would be converted) cast to
//   the field's current type on the server; objects/arrays are edited as JSON;
//   NULL removes the field (NONE).
// - No interactive transactions over HTTP: every AI query needs approval.
import { normaliseRows } from '../lib/sql.cts'
import { t } from '../../shared/i18n.mts'
import type { ColumnInfo, Driver, DriverConfig, ExecResult, IndexInfo, RowsResult, SchemaInfo, SchemaMap, TableInfo } from './types.cts'

/** A record as the server sends it (field → value). */
type SurrealRecord = Record<string, unknown>

/** One statement's outcome in a /sql answer; result is the error text when status is ERR. */
interface StatementResult {
  status: string
  result: any
}

/** A staged grid edit, as the renderer sends it. */
interface GridChange {
  kind: 'update' | 'delete'
  table: string
  schema?: string | null
  pk: Record<string, unknown>
  column: string
  value: string | null
}

interface PageOptions {
  table: string
  schema?: string | null
  limit: number
  offset: number
  orderBy?: string
  dir?: string
  where?: string
}

// JSON.parse that keeps integers wider than a double as text.
const parse = (text: string): unknown => JSON.parse(text, (key: string, value: unknown, ctx?: { source?: string }) =>
  typeof value === 'number' && !Number.isSafeInteger(value) && ctx?.source && /^-?\d+$/.test(ctx.source) ? ctx.source : value)

// A SurrealQL string literal that stays a string (no record/datetime coercion).
const str = (v: unknown) => 's' + JSON.stringify(String(v))
// The new value takes the type of the field's current value.
const CASTS = ['datetime', 'decimal', 'int', 'float', 'bool', 'duration', 'uuid', 'record']
const typedExpr = (field: string, lit: string) => `(${CASTS.map((c) => `IF type::is::${c}(${field}) { <${c}>${lit} }`).join(' ELSE ')} ELSE { ${lit} })`
// Edited JSON → SurrealQL literal whose text leaves take the type of the value
// at the same path today (a nested datetime, decimal or record stays one).
function literal(v: unknown, path: string, quote: (k: string) => string): string {
  if (v === null) return 'NULL'
  if (typeof v === 'string') return typedExpr(path, str(v))
  if (typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map((x, i) => literal(x, `${path}[${i}]`, quote)).join(', ')}]`
  return `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${literal(x, `${path}.${quote(k)}`, quote)}`).join(', ')} }`
}
const GENERIC_TX_ERROR = /not executed due to a failed transaction|cancelled transaction/i

const plain = (v: unknown) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v)

class SurrealDriver implements Driver {
  declare config: DriverConfig
  declare dialect: string
  declare ns: string
  declare db: string
  declare shown: { table: string, records: Map<string, SurrealRecord> } | undefined

  constructor(config: DriverConfig) {
    this.config = config
    this.dialect = 'surql'
  }

  quote(id: string): string {
    return /^[A-Za-z_][\w]*$/.test(id) ? id : '`' + String(id).replace(/`/g, '\\`') + '`'
  }

  placeholder(i: number): string {
    return `$p${i}`
  }

  qualified(table: string): string {
    return this.quote(table)
  }

  get base(): string {
    return (this.config.url || 'http://localhost:8000').trim().replace(/\/+$/, '').replace(/^ws(s?):/, 'http$1:')
  }

  // One request with any number of statements → their results (throws on the first ERR).
  // Results are whatever each statement returns.
  async sql(text: string, vars: Record<string, unknown> = {}): Promise<any[]> {
    const qs = new URLSearchParams(Object.entries(vars).map(([k, v]): [string, string] => [k, typeof v === 'string' ? v : JSON.stringify(v)])).toString()
    const headers: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'text/plain', 'Surreal-NS': this.ns, 'Surreal-DB': this.db, NS: this.ns, DB: this.db }
    if (this.config.user) headers.Authorization = 'Basic ' + Buffer.from(`${this.config.user}:${this.config.password || ''}`).toString('base64')
    const res = await fetch(`${this.base}/sql${qs ? '?' + qs : ''}`, { method: 'POST', headers, body: text })
    const raw = await res.text()
    // Auth and other HTTP errors come back as plain text, not JSON.
    // Parsed JSON: one { status, result } per statement, or an error object.
    let body: any = null
    try {
      body = raw ? parse(raw) : null
    } catch {}
    // Something other than SurrealDB answered (a web page, a proxy error…).
    const foreign = body === null && /^\s*</.test(raw)
    if (foreign || (res.ok && !Array.isArray(body))) throw new Error(t('Resposta inesperada do servidor (HTTP {status}). Confira a URL do SurrealDB.', { status: res.status }))
    if (!res.ok) {
      const detail = String(body?.information || body?.description || raw).replace(/^(There was a problem with (the database|authentication):?\s*)+/i, '').trim()
      if (res.status === 401 || res.status === 403) throw new Error(t('Falha na autenticação do SurrealDB{detail}', { detail: detail ? ': ' + detail : '' }))
      throw new Error(detail || `SurrealDB ${res.status}`)
    }
    // In a failed transaction every statement errors; report the one that caused it.
    const failed = body.find((r: StatementResult) => r.status === 'ERR' && !GENERIC_TX_ERROR.test(r.result)) || body.find((r: StatementResult) => r.status === 'ERR')
    if (failed) throw new Error(String(failed.result).replace(/^An error occurred: /, ''))
    return body.map((r: StatementResult) => r.result)
  }

  async connect(): Promise<void> {
    this.ns = (this.config.namespace || '').trim()
    this.db = (this.config.database || '').trim()
    if (!this.ns || !this.db) throw new Error(t('Informe o namespace e o banco do SurrealDB'))
    await this.sql('RETURN 1')
  }

  async disconnect(): Promise<void> {}

  async version(): Promise<string> {
    const v = await fetch(`${this.base}/version`).then((r) => r.text()).catch(() => '')
    return 'SurrealDB ' + (v.replace(/^surrealdb-/, '') || '')
  }

  async database(): Promise<string> {
    return this.db
  }

  async listSchemas(): Promise<SchemaInfo[]> {
    const [info] = await this.sql('INFO FOR NS')
    return Object.keys(info?.databases || {}).sort().map((name) => ({ name, system: false }))
  }

  async currentSchema(): Promise<string> {
    return this.db
  }

  async useSchema(name: string): Promise<void> {
    this.db = name
  }

  async listTables(): Promise<TableInfo[]> {
    const [info] = await this.sql('INFO FOR DB')
    return Object.keys(info?.tables || {}).sort().map((name) => ({ name, schema: null, type: /\bAS\s+SELECT\b/i.test(info.tables[name]) ? 'view' : 'table' }))
  }

  // Records → grid: id first, then fields in first-seen order.
  grid(records: unknown, fixed: string[] | null = null): { fields: string[], rows: unknown[][] } {
    const list = Array.isArray(records) ? records : records === null || records === undefined ? [] : [records]
    if (list.length && list.some((r) => r === null || typeof r !== 'object' || Array.isArray(r))) {
      return { fields: ['value'], rows: list.map((v) => [plain(v)]) }
    }
    const fields = fixed ? [...fixed] : []
    if (!fixed) {
      const seen = new Set<string>()
      // Every item is an object here (checked above).
      for (const r of list) for (const k of Object.keys(r as SurrealRecord)) if (!seen.has(k)) { seen.add(k); fields.push(k) }
      if (fields.indexOf('id') > 0) fields.unshift(...fields.splice(fields.indexOf('id'), 1))
    }
    return { fields, rows: list.map((r) => fields.map((f) => plain((r as SurrealRecord)[f]))) }
  }

  async listColumns(table: string): Promise<ColumnInfo[]> {
    const [info, sample] = await this.sql(`INFO FOR TABLE ${this.quote(table)}; SELECT * FROM ${this.quote(table)} LIMIT 50`)
    const defined = info?.fields || {}
    const cols = new Map<string, string>([['id', 'record']])
    // INFO FOR …: each definition as SurrealQL text, by name.
    for (const [name, def] of Object.entries<string>(defined)) cols.set(name, /\bTYPE\s+(.+?)(\s+(DEFAULT|VALUE|ASSERT|READONLY|PERMISSIONS|COMMENT)\b|$)/i.exec(def)?.[1] || 'any')
    for (const r of sample || []) for (const [k, v] of Object.entries(r)) if (!cols.has(k)) cols.set(k, Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v)
    return [...cols].map(([name, type]) => ({ name, type, nullable: name !== 'id', default: null, primary: name === 'id', auto: name === 'id', references: null }))
  }

  async schemaMap() {
    const map: SchemaMap = {}
    for (const tb of (await this.listTables()).slice(0, 50)) map[tb.name] = (await this.listColumns(tb.name).catch(() => [])).map((c) => c.name)
    return map
  }

  async listIndexes(table: string): Promise<IndexInfo[]> {
    const [info] = await this.sql(`INFO FOR TABLE ${this.quote(table)}`)
    return [
      { name: 'id', unique: true, primary: true, columns: ['id'] },
      ...Object.entries<string>(info?.indexes || {}).map(([name, def]) => ({ name, unique: /\bUNIQUE\b/i.test(def), primary: false, columns: [(/\bFIELDS\s+(.+?)(\s+(UNIQUE|SEARCH|MTREE|HNSW)\b|$)/i.exec(def)?.[1] || '').trim()] })),
    ]
  }

  async createScript(table: string): Promise<string> {
    const [db, info] = await this.sql(`INFO FOR DB; INFO FOR TABLE ${this.quote(table)}`)
    const lines: string[] = [db?.tables?.[table] || `DEFINE TABLE ${this.quote(table)}`]
    for (const kind of ['fields', 'indexes', 'events']) for (const def of Object.values<string>(info?.[kind] || {})) lines.push(def)
    return lines.map((l) => l.replace(/;?$/, ';')).join('\n')
  }

  async page({ table, limit, offset, where, orderBy, dir }: PageOptions): Promise<RowsResult & { total: number }> {
    const tb = this.quote(table)
    const cond = where ? ` WHERE ${where}` : ''
    const order = orderBy ? ` ORDER BY ${this.quote(orderBy)} ${dir === 'desc' ? 'DESC' : 'ASC'}` : ''
    const [rows, count] = await this.sql(`SELECT * FROM ${tb}${cond}${order} LIMIT ${limit} START ${offset}; SELECT count() FROM ${tb}${cond} GROUP ALL`)
    // Records of the page on screen: an edited object/array field is parsed as JSON.
    this.shown = { table, records: new Map((rows || []).map((r: SurrealRecord) => [String(r.id), r])) }
    const g = this.grid(rows)
    return { fields: g.fields, rows: normaliseRows(g.rows, g.fields), total: count?.[0]?.count ?? 0 }
  }

  async *streamTable(table: string, schema?: string | null, where?: string): AsyncGenerator<RowsResult> {
    const tb = this.quote(table)
    const cond = where ? ` WHERE ${where}` : ''
    // Columns of every batch: the field names found across the matching records.
    const [keys] = await this.sql(`array::distinct(array::flatten((SELECT VALUE object::keys($this) FROM ${tb}${cond})))`)
    const fields: string[] = ['id', ...(keys || []).filter((k: string) => k !== 'id').sort()]
    for (let start = 0; ; start += 1000) {
      const [rows] = await this.sql(`SELECT * FROM ${tb}${cond} LIMIT 1000 START ${start}`)
      yield { fields, rows: this.grid(rows, fields).rows }
      if ((rows || []).length < 1000) break
    }
  }

  async execute(text: string, params: unknown[] = []): Promise<ExecResult> {
    const vars = Object.fromEntries(params.map((v, i) => [`p${i + 1}`, v]))
    const results = await this.sql(text.trim().replace(/[\s;]+$/, ''), vars)
    const last = results.at(-1)
    if (last === null || last === undefined) return { affected: 0 }
    const g = this.grid(last)
    return { fields: g.fields, rows: normaliseRows(g.rows, g.fields) }
  }

  async *stream(text: string): AsyncGenerator<RowsResult> {
    // A statement without a result yields { affected } (Driver.stream's type only covers rows).
    yield (await this.execute(text)) as RowsResult
  }

  async firstRows(text: string, limit: number): Promise<ExecResult> {
    const r = await this.execute(text)
    return r.rows ? { ...r, rows: r.rows.slice(0, limit + 1) } : r
  }

  // changes: [{ kind: 'update' | 'delete', table, pk: { id }, column, value }]
  async applyChanges(changes: GridChange[]): Promise<number> {
    const table = changes[0].table
    const shown = this.shown?.table === table ? this.shown.records : new Map()
    const lines = ['BEGIN TRANSACTION']
    const vars = new Map<string, string>() // record id → $rN
    for (const ch of changes) {
      const id = String(ch.pk.id)
      if (!vars.has(id)) {
        const v = `$r${vars.size}`
        vars.set(id, v)
        lines.push(`LET ${v} = <record>${str(id)}`)
        lines.push(`IF record::tb(${v}) != ${str(table)} OR array::len(SELECT id FROM ${v}) = 0 { THROW ${str(t('O registro {id} não existe mais. Nada foi aplicado.', { id }))} }`)
      }
      const rid = vars.get(id)
      if (ch.kind === 'delete') {
        lines.push(`DELETE ${rid}`)
        continue
      }
      if (ch.column === 'id') throw new Error(t('O id de um registro não pode ser alterado'))
      const f = this.quote(ch.column)
      let expr: string
      if (ch.value === null) expr = 'NONE'
      else {
        const cur = shown.get(id)?.[ch.column]
        if (cur !== null && typeof cur === 'object') {
          let v: unknown
          try {
            v = JSON.parse(ch.value)
          } catch {
            throw new Error(t('{column}: informe o valor em JSON (ex.: {example})', { column: ch.column, example: Array.isArray(cur) ? '["a", "b"]' : '{"a": 1}' }))
          }
          expr = literal(v, f, (k) => this.quote(k))
        } else expr = typedExpr(f, str(ch.value))
      }
      lines.push(`UPDATE ${rid} SET ${f} = ${expr} RETURN NONE`)
    }
    lines.push('COMMIT TRANSACTION')
    await this.sql(lines.join(';\n') + ';')
    return changes.length
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    return fn()
  }

  async readOnly<T>(fn: () => Promise<T>): Promise<T> {
    return fn()
  }
}

module.exports = SurrealDriver
export type { SurrealDriver }
