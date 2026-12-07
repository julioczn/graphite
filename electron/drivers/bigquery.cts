// Google BigQuery through its REST API (jobs.query / getQueryResults), with a
// service account key (JSON file). No dependency: the OAuth JWT is signed
// here with node:crypto.
//
// - "Database" is the project; the picker lists its datasets.
// - Values: INT64 back to numbers when exact, NUMERIC/BIGNUMERIC as exact
//   text, TIMESTAMP (seconds) as UTC text, RECORD / REPEATED as JSON.
// - No interactive transactions across requests: read-only grid, no manual mode.
// - AI: BigQuery has no read-only mode to rely on, so every AI query needs approval.
// - config.endpoint points the client at an emulator (e.g. bigquery-emulator).
// Beta: written against Google's documentation; tested with the open-source emulator.
import fs from 'node:fs'
import { createSign } from 'node:crypto'
import { normaliseRows, erFrom, commandOf } from '../lib/sql.cts'
import type { ErColumnRow, ErForeignKey } from '../lib/sql.cts'
import { t } from '../../shared/i18n.mts'
import type { ColumnInfo, Driver, DriverConfig, ErModel, ExecOptions, ExecResult, IndexInfo, RowsResult, SchemaInfo, SchemaMap, StreamOptions, TableInfo } from './types.cts'

/** A catalog row as an object (column name → value). */
type DbRow = Record<string, any>

// REST API v2 payloads (only the fields used here).
/** A schema field (TableFieldSchema). */
interface BqField {
  name: string
  type: string
  mode?: string
  fields?: BqField[]
  defaultValueExpression?: string
}

/** One cell of the "f/v" row format: text, a list of cells (REPEATED) or a record. */
interface BqCell {
  v: string | BqCell[] | { f: BqCell[] } | null
}

interface BqError {
  error?: { message?: string }
}

/** jobs.query / jobs.getQueryResults. */
interface BqQueryResponse {
  jobReference?: { jobId?: string, location?: string }
  jobComplete?: boolean
  schema?: { fields?: BqField[] }
  rows?: { f: BqCell[] }[]
  pageToken?: string
  numDmlAffectedRows?: string
  statementType?: string
}

interface BqDatasetList {
  datasets?: { datasetReference: { datasetId: string } }[]
  nextPageToken?: string
}

interface BqTableList {
  tables?: { tableReference: { tableId: string }, type: string }[]
  nextPageToken?: string
}

/** tables.get */
interface BqTable {
  schema?: { fields?: BqField[] }
  tableConstraints?: {
    primaryKey?: { columns?: string[] }
    foreignKeys?: {
      referencedTable: { tableId: string, datasetId: string }
      columnReferences?: { referencingColumn: string, referencedColumn: string }[]
    }[]
  }
}

/** A service account key file (the fields used here). */
interface ServiceAccountKey {
  client_email: string
  private_key: string
  token_uri: string
  project_id?: string
}

/** OAuth token endpoint answer. */
interface TokenResponse {
  access_token: string
  expires_in: number
  error?: string
  error_description?: string
}

/** Called with every page of rows; returning false stops fetching more. */
type OnPage = (fields: BqField[], rows: unknown[][]) => boolean | void | Promise<boolean | void>

const API = 'https://bigquery.googleapis.com/bigquery/v2'
const SCOPE = 'https://www.googleapis.com/auth/bigquery'
const b64url = (buf: string | Buffer) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
const pad = (n: number, w = 2) => String(n).padStart(w, '0')

const literal = (v: unknown): string => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`)

// One cell of the REST "f/v" row format, by schema field.
function convert(cell: BqCell | undefined, field: BqField): unknown {
  const v = cell?.v
  if (v === null || v === undefined) return null
  // The shape of v follows field.mode / field.type.
  if (field.mode === 'REPEATED') return (v as BqCell[]).map((x) => convert(x, { ...field, mode: 'NULLABLE' }))
  switch (field.type) {
    case 'INTEGER':
    case 'INT64':
      return /^-?\d{1,15}$/.test(v as string) ? Number(v) : v
    case 'FLOAT':
    case 'FLOAT64':
      return Number(v)
    case 'BOOLEAN':
    case 'BOOL':
      return v === 'true'
    case 'TIMESTAMP': {
      // Seconds since the epoch, possibly in scientific notation.
      const ms = Math.round(Number(v) * 1e6) / 1e3
      const d = new Date(ms)
      const frac = d.getUTCMilliseconds()
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${frac ? '.' + pad(frac, 3) : ''} UTC`
    }
    case 'RECORD':
    case 'STRUCT':
      return Object.fromEntries((field.fields || []).map((f, i) => [f.name, convert((v as { f: BqCell[] }).f[i], f)]))
    default:
      return v // STRING, NUMERIC, BIGNUMERIC, DATE, DATETIME, TIME, BYTES (base64), JSON, GEOGRAPHY
  }
}

class BigqueryDriver implements Driver {
  declare config: DriverConfig
  declare dialect: string
  declare token: { value: string, expires: number } | null
  declare timeoutMs: number | undefined
  declare key: ServiceAccountKey | undefined
  declare project: string
  declare dataset: string | undefined

  constructor(config: DriverConfig) {
    this.config = config
    this.dialect = 'bigquery'
    this.token = null
    this.timeoutMs = 0
  }

  quote(id: string): string {
    return '`' + String(id).replace(/`/g, '\\`') + '`'
  }

  // Values are inlined as literals.
  placeholder(i: number): string {
    return `{{p${i}}}`
  }

  qualified(table: string, schema?: string | null): string {
    return schema ? `${this.quote(schema)}.${this.quote(table)}` : this.quote(table)
  }

  get api(): string {
    return (this.config.endpoint || '').trim().replace(/\/+$/, '') || API
  }

  async accessToken(): Promise<string> {
    if (this.config.endpoint && !this.key) return 'emulator'
    if (this.token && this.token.expires > Date.now() + 60000) return this.token.value
    const now = Math.floor(Date.now() / 1000)
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
    const claims = b64url(JSON.stringify({ iss: this.key!.client_email, scope: SCOPE, aud: this.key!.token_uri, iat: now, exp: now + 3600 }))
    const signature = b64url(createSign('RSA-SHA256').update(`${header}.${claims}`).sign(this.key!.private_key))
    const res = await fetch(this.key!.token_uri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claims}.${signature}` }),
    })
    const body = (await res.json()) as TokenResponse
    if (!res.ok) throw new Error(t('Falha ao autenticar no Google: {error}', { error: body.error_description || body.error || res.status }))
    this.token = { value: body.access_token, expires: Date.now() + body.expires_in * 1000 }
    return this.token.value
  }

  async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(this.api + path, {
      ...init,
      headers: { Authorization: `Bearer ${await this.accessToken()}`, 'Content-Type': 'application/json' },
      signal: this.timeoutMs ? AbortSignal.timeout(this.timeoutMs) : undefined,
    })
    const body = (await res.json().catch(() => ({}))) as T & BqError
    if (!res.ok) throw new Error(body.error?.message || `BigQuery ${res.status}`)
    return body
  }

  bind(sql: string, params: unknown[]): string {
    return params.length ? sql.replace(/\{\{p(\d+)\}\}/g, (m, i) => literal(params[Number(i) - 1])) : sql
  }

  // Runs a query job and pages through its results.
  async run(sql: string, { onPage }: { onPage?: OnPage } = {}): Promise<{ fields: BqField[], affected: string | undefined, statementType: string | undefined }> {
    const p = encodeURIComponent(this.project)
    let body = await this.call<BqQueryResponse>(`/projects/${p}/queries`, {
      method: 'POST',
      body: JSON.stringify({
        query: sql,
        useLegacySql: false,
        maxResults: 10000,
        timeoutMs: 60000,
        ...(this.dataset && { defaultDataset: { projectId: this.project, datasetId: this.dataset } }),
        ...(this.config.location && { location: this.config.location }),
      }),
    })
    const job = body.jobReference || {}
    const qs = (token?: string) => `?maxResults=10000&timeoutMs=60000${job.location ? `&location=${encodeURIComponent(job.location)}` : ''}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`
    while (!body.jobComplete) body = await this.call<BqQueryResponse>(`/projects/${p}/queries/${encodeURIComponent(job.jobId!)}${qs()}`)
    const fields = body.schema?.fields || []
    let stop = false
    for (;;) {
      const rows = (body.rows || []).map((r) => r.f.map((cell, i) => convert(cell, fields[i])))
      if (onPage && (await onPage(fields, rows)) === false) stop = true
      if (stop || !body.pageToken) break
      body = await this.call<BqQueryResponse>(`/projects/${p}/queries/${encodeURIComponent(job.jobId!)}${qs(body.pageToken)}`)
    }
    return { fields, affected: body.numDmlAffectedRows, statementType: body.statementType }
  }

  async connect(): Promise<void> {
    const c = this.config
    if (c.keyFile) {
      this.key = JSON.parse(fs.readFileSync(c.keyFile, 'utf8')) as ServiceAccountKey
      if (!this.key.client_email || !this.key.private_key) throw new Error(t('O arquivo não é uma chave de conta de serviço do Google'))
      this.key.token_uri ||= 'https://oauth2.googleapis.com/token'
    } else if (!c.endpoint) {
      throw new Error(t('Escolha o arquivo JSON da conta de serviço'))
    }
    this.project = c.project || this.key?.project_id
    if (!this.project) throw new Error(t('Informe o ID do projeto'))
    this.dataset = c.database || undefined
    await this.run('select 1')
  }

  async disconnect(): Promise<void> {}

  async execute(text: string, params: unknown[] = [], opts: ExecOptions = {}): Promise<ExecResult> {
    const sql = this.bind(text, params).trim().replace(/[\s;]+$/, '')
    const rows: unknown[][] = []
    const r = await this.run(sql, { onPage: (f, data) => { rows.push(...data) } })
    const cmd = commandOf(sql)
    if (!r.fields.length || ['INSERT', 'UPDATE', 'DELETE', 'MERGE'].includes(cmd)) return { affected: Number(r.affected ?? 0) }
    const fields = r.fields.map((f) => f.name)
    if (opts.raw) return { fields, rows }
    const out = normaliseRows(rows, fields)
    return opts.origins ? { fields, rows: out, origins: fields.map(() => null), binary: [] } : { fields, rows: out }
  }

  async query(sql: string): Promise<DbRow[]> {
    const r = await this.execute(sql, [], { raw: true })
    return (r.rows || []).map((row: unknown[]) => Object.fromEntries(r.fields.map((f: string, i: number) => [f, row[i]])))
  }

  async *stream(sql: string, { batch = 1000, raw }: StreamOptions = {}): AsyncGenerator<RowsResult> {
    const all: unknown[][] = []
    let fields: string[] = []
    await this.run(sql.trim().replace(/[\s;]+$/, ''), { onPage: (f, data) => { fields = f.map((x) => x.name); all.push(...data) } })
    for (let i = 0; i < all.length || i === 0; i += batch) {
      const rows = all.slice(i, i + batch)
      yield { fields, rows: raw ? rows : normaliseRows(rows, fields) }
      if (!all.length) break
    }
  }

  async firstRows(sql: string, limit: number): Promise<RowsResult> {
    const rows: unknown[][] = []
    let fields: string[] = []
    await this.run(sql.trim().replace(/[\s;]+$/, ''), {
      onPage: (f, data) => {
        fields = f.map((x) => x.name)
        rows.push(...data)
        return rows.length <= limit
      },
    })
    return { fields, rows: normaliseRows(rows.slice(0, limit + 1), fields) }
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    return fn()
  }

  async readOnly<T>(fn: () => Promise<T>, timeoutMs?: number): Promise<T> {
    this.timeoutMs = timeoutMs
    try {
      return await fn()
    } finally {
      this.timeoutMs = 0
    }
  }

  async version(): Promise<string> {
    return 'BigQuery' + (this.config.endpoint ? ' (emulator)' : '')
  }

  async database(): Promise<string> {
    return this.project
  }

  // --- catalog: the picker lists datasets ------------------------------------------

  async listSchemas(): Promise<SchemaInfo[]> {
    const out: SchemaInfo[] = []
    let token: string | undefined = ''
    do {
      const r: BqDatasetList = await this.call<BqDatasetList>(`/projects/${encodeURIComponent(this.project)}/datasets?maxResults=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`)
      for (const d of r.datasets || []) out.push({ name: d.datasetReference.datasetId, system: false })
      token = r.nextPageToken
    } while (token)
    return out
  }

  async currentSchema(): Promise<string | null> {
    return this.dataset || null
  }

  async useSchema(name: string): Promise<void> {
    this.dataset = name
  }

  async listTables(schema?: string | null): Promise<TableInfo[]> {
    const ds = schema ?? this.dataset
    if (!ds) return []
    const out: TableInfo[] = []
    let token: string | undefined = ''
    do {
      const r: BqTableList = await this.call<BqTableList>(`/projects/${encodeURIComponent(this.project)}/datasets/${encodeURIComponent(ds)}/tables?maxResults=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`)
      for (const tb of r.tables || []) out.push({ name: tb.tableReference.tableId, schema: ds, type: /VIEW/.test(tb.type) ? 'view' : 'table' })
      token = r.nextPageToken
    } while (token)
    return out.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name))
  }

  async tableMeta(table: string, schema?: string | null): Promise<BqTable> {
    const ds = schema ?? this.dataset
    return this.call<BqTable>(`/projects/${encodeURIComponent(this.project)}/datasets/${encodeURIComponent(ds!)}/tables/${encodeURIComponent(table)}`)
  }

  async listColumns(table: string, schema?: string | null): Promise<ColumnInfo[]> {
    const meta = await this.tableMeta(table, schema)
    const pk = new Set(meta.tableConstraints?.primaryKey?.columns || [])
    const refs = new Map<string, { table: string, schema: string, column: string }>()
    for (const fk of meta.tableConstraints?.foreignKeys || []) {
      for (const c of fk.columnReferences || []) refs.set(c.referencingColumn, { table: fk.referencedTable.tableId, schema: fk.referencedTable.datasetId, column: c.referencedColumn })
    }
    return (meta.schema?.fields || []).map((f) => ({
      name: f.name,
      type: f.mode === 'REPEATED' ? `ARRAY<${f.type}>` : f.type,
      nullable: f.mode !== 'REQUIRED',
      default: f.defaultValueExpression ?? null,
      primary: pk.has(f.name),
      auto: false,
      references: refs.has(f.name) ? `${refs.get(f.name)!.table}(${refs.get(f.name)!.column})` : null,
      refSchema: refs.get(f.name)?.schema ?? null,
    }))
  }

  async schemaMap() {
    const map: SchemaMap = {}
    for (const tb of await this.listTables()) map[tb.name] = (await this.listColumns(tb.name).catch(() => [])).map((c) => c.name)
    return map
  }

  async listIndexes(): Promise<IndexInfo[]> {
    return []
  }

  async createScript(table: string, schema?: string | null): Promise<string> {
    const ds = schema ?? this.dataset
    const r = await this.query(`select ddl from ${this.quote(this.project)}.${this.quote(ds!)}.INFORMATION_SCHEMA.TABLES where table_name = ${literal(table)}`).catch(() => [])
    if (r[0]?.ddl) return String(r[0].ddl).trim()
    const cols = await this.listColumns(table, ds)
    return `CREATE TABLE ${this.quote(ds!)}.${this.quote(table)} (\n${cols.map((c) => `  ${this.quote(c.name)} ${c.type}${c.nullable ? '' : ' NOT NULL'}`).join(',\n')}\n);`
  }

  async erModel(schema?: string | null): Promise<ErModel> {
    const ds = schema ?? this.dataset
    const cols: ErColumnRow[] = []
    const fks: ErForeignKey[] = []
    for (const tb of await this.listTables(ds)) {
      const list = await this.listColumns(tb.name, ds).catch(() => [])
      for (const c of list) cols.push({ table: tb.name, kind: tb.type, ...c })
      for (const c of list.filter((x) => x.references)) {
        const [, refTable, refCol] = /^(.*)\((.*)\)$/.exec(c.references!)!
        fks.push({ name: `fk_${tb.name}_${c.name}`, table: tb.name, columns: [c.name], refSchema: c.refSchema, refTable, refColumns: [refCol] })
      }
    }
    return erFrom(ds, cols, fks)
  }
}

module.exports = BigqueryDriver
export type { BigqueryDriver }
