// ClickHouse over HTTP (@clickhouse/client, pure JS).
//
// - A server-side session (session_id) keeps USE and SET between statements.
// - Statements that return rows go through query() in a compact JSON format
//   (64-bit integers and decimals quoted, so nothing loses digits); the rest
//   through command(), whose summary reports the written rows.
// - No interactive transactions: no manual mode and no grid editing
//   (UPDATE/DELETE are asynchronous mutations in ClickHouse).
// - AI reads run with readonly=1, which the server enforces per query, plus
//   max_execution_time.
import { randomUUID } from 'node:crypto'
import type { ClickHouseClient, ClickHouseSettings } from '@clickhouse/client'
import { normaliseRows, erFrom, commandOf, type ErFromModel } from '../lib/sql.cts'
import type { Driver, DriverConfig, ExecOptions, ExecResult, StreamOptions, RowsResult, SchemaInfo, TableInfo, ColumnInfo, IndexInfo, SchemaMap } from './types.cts'

const ROW_COMMANDS = new Set(['SELECT', 'WITH', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN', 'EXISTS', 'VALUES'])
const SYSTEM_DBS = new Set(['system', 'INFORMATION_SCHEMA', 'information_schema'])
const FORMAT = 'JSONCompactEachRowWithNamesAndTypes'

let clientModule: typeof import('@clickhouse/client') | null = null
const loadClient = () => (clientModule ||= require('@clickhouse/client') as typeof import('@clickhouse/client'))
import { tlsOptions, modeOf } from '../lib/tls.cts'

// ClickHouse string literal: backslash escapes.
function literal(v: unknown): string {
  if (v === null || v === undefined) return 'NULL'
  if (typeof v === 'number' || typeof v === 'bigint') return String(v)
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  return `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

class ClickhouseDriver implements Driver {
  declare config: DriverConfig
  declare dialect: string
  declare settings: ClickHouseSettings
  declare client: ClickHouseClient | null

  constructor(config: DriverConfig) {
    this.config = config
    this.dialect = 'clickhouse'
    this.settings = {} // extra per-query settings while an AI read runs
  }

  quote(id: string): string {
    return '`' + String(id).replace(/`/g, '``') + '`'
  }

  // Parameters are inlined as literals: ClickHouse's typed {name:Type}
  // parameters would need each column's type.
  placeholder(i: number): string {
    return `{{p${i}}}`
  }

  bind(sql: string, params: unknown[]): string {
    return params.length ? sql.replace(/\{\{p(\d+)\}\}/g, (m, i) => literal(params[Number(i) - 1])) : sql
  }

  qualified(table: string, schema?: string | null): string {
    return schema ? `${this.quote(schema)}.${this.quote(table)}` : this.quote(table)
  }

  async connect(): Promise<void> {
    const c = this.config
    const { createClient, ClickHouseLogLevel } = loadClient()
    const host = c.host || 'localhost'
    const url = /^https?:\/\//.test(host) ? host : `${c.ssl ? 'https' : 'http'}://${host}:${Number(c.port) || 8123}`
    this.client = createClient({
      url,
      username: c.user || 'default',
      password: c.password || '',
      database: c.database || 'default',
      session_id: randomUUID(),
      request_timeout: 300000,
      // HTTPS with our TLS settings (CA, client certificate, verification mode).
      ...(url.startsWith('https:') && { http_agent: new ((require('node:https') as typeof import('node:https')).Agent)({ keepAlive: true, ...(tlsOptions({ ...c, ssl: true }) || {}) }) }),
      // Errors reach the user through the rejected promise; no console noise.
      log: { level: ClickHouseLogLevel.OFF },
      clickhouse_settings: {
        output_format_json_quote_decimals: 1,
        output_format_json_quote_64bit_integers: 1,
        // Keeps long queries alive through proxies that drop idle connections.
        send_progress_in_http_headers: 1,
        http_headers_progress_interval_ms: '10000',
      },
    })
    await this.client.command({ query: 'select 1' })
  }

  async disconnect(): Promise<void> {
    await this.client?.close().catch(() => {})
    this.client = null
  }

  clean(sql: string): string {
    return sql.trim().replace(/[\s;]+$/, '')
  }

  async rowsOf(sql: string, extra: ClickHouseSettings = {}): Promise<{ fields: string[], rows: unknown[][] }> {
    const rs = await this.client!.query({ query: sql, format: FORMAT, clickhouse_settings: { ...this.settings, ...extra } })
    // Names, then types, then the rows.
    const all = await rs.json<unknown[]>() as [string[]?, unknown?, ...unknown[][]]
    const [names = [], , ...rows] = all
    return { fields: names, rows }
  }

  async execute(text: string, params: unknown[] = [], opts: ExecOptions = {}): Promise<ExecResult> {
    const sql = this.clean(this.bind(text, params))
    if (ROW_COMMANDS.has(commandOf(sql))) {
      const r = await this.rowsOf(sql)
      if (opts.raw) return r
      const rows = normaliseRows(r.rows, r.fields)
      return opts.origins ? { fields: r.fields, rows, origins: r.fields.map(() => null), binary: [] } : { fields: r.fields, rows }
    }
    const res = await this.client!.command({ query: sql, clickhouse_settings: this.settings })
    return { affected: Number(res.summary?.written_rows ?? 0) }
  }

  // Rows as objects; T: the row shape the caller expects.
  async query<T = Record<string, any>>(sql: string): Promise<T[]> {
    const r = await this.rowsOf(this.clean(sql))
    return r.rows.map((row) => Object.fromEntries(r.fields.map((f, i) => [f, row[i]])) as T)
  }

  async *stream(sql: string, { batch = 1000, raw }: StreamOptions = {}): AsyncGenerator<RowsResult> {
    const rs = await this.client!.query({ query: this.clean(sql), format: FORMAT, clickhouse_settings: this.settings })
    let fields: string[] | null = null
    let skipTypes = true
    let rows: unknown[][] = []
    for await (const chunk of rs.stream()) {
      for (const row of chunk) {
        const v = row.json<unknown[]>()
        if (!fields) { fields = v as string[]; continue }
        if (skipTypes) { skipTypes = false; continue }
        rows.push(v)
        if (rows.length >= batch) {
          yield { fields, rows: raw ? rows : normaliseRows(rows, fields) }
          rows = []
        }
      }
    }
    fields ||= []
    yield { fields, rows: raw ? rows : normaliseRows(rows, fields) }
  }

  firstRows(sql: string, limit: number): Promise<RowsResult> {
    return this.rowsOf(this.clean(sql), { max_result_rows: String(limit), result_overflow_mode: 'break' })
      .then((r) => ({ fields: r.fields, rows: normaliseRows(r.rows.slice(0, limit), r.fields) }))
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    return fn()
  }

  // AI reads: readonly=1 (enforced by the server) and a time limit.
  async readOnly<T>(fn: () => Promise<T>, timeoutMs?: number): Promise<T> {
    // Settings travel as URL parameters: the string is what the server gets either way.
    this.settings = { readonly: '1', max_execution_time: String(Math.ceil(timeoutMs! / 1000)) as unknown as number }
    try {
      return await fn()
    } finally {
      this.settings = {}
    }
  }

  async version(): Promise<string> {
    return 'ClickHouse ' + (await this.query<{ v: string }>('select version() as v'))[0].v
  }

  async database(): Promise<string> {
    return (await this.query<{ d: string }>('select currentDatabase() as d'))[0].d
  }

  async listSchemas(): Promise<SchemaInfo[]> {
    const rows = await this.query<{ name: string }>('select name from system.databases order by name')
    return rows.map((r) => ({ name: r.name, system: SYSTEM_DBS.has(r.name) }))
  }

  async currentSchema(): Promise<string> {
    return this.database()
  }

  async useSchema(name: string): Promise<void> {
    await this.client!.command({ query: `use ${this.quote(name)}` })
  }

  async listTables(schema?: string | null): Promise<TableInfo[]> {
    const db = schema ?? (await this.database())
    const rows = await this.query<{ name: string, is_view: unknown }>(
      `select name, engine like '%View' as is_view from system.tables
       where database = ${literal(db)} and not is_temporary and name not like '.inner%'
       order by is_view, name`,
    )
    return rows.map((r) => ({ name: r.name, schema: db, type: Number(r.is_view) ? 'view' : 'table' }))
  }

  async listColumns(table: string, schema?: string | null): Promise<ColumnInfo[]> {
    const db = schema ?? (await this.database())
    const rows = await this.query<{ name: string, type: string, default_kind: string, default_expression: string, is_in_primary_key: unknown }>(
      `select name, type, default_kind, default_expression, is_in_primary_key
       from system.columns where database = ${literal(db)} and table = ${literal(table)} order by position`,
    )
    return rows.map((r) => ({
      name: r.name,
      type: r.type,
      nullable: /^Nullable\(/.test(r.type),
      default: r.default_expression || null,
      primary: Number(r.is_in_primary_key) === 1,
      auto: r.default_kind === 'MATERIALIZED' || r.default_kind === 'ALIAS',
      references: null,
    }))
  }

  async schemaMap(): Promise<SchemaMap> {
    const db = await this.database()
    const rows = await this.query<{ table: string, name: string }>(`select table, name from system.columns where database = ${literal(db)} order by table, position`)
    const map: SchemaMap = {}
    for (const r of rows) (map[r.table] ||= []).push(r.name)
    return map
  }

  async listIndexes(table: string, schema?: string | null): Promise<IndexInfo[]> {
    const db = schema ?? (await this.database())
    const t = (await this.query<{ primary_key: string, sorting_key: string }>(`select primary_key, sorting_key from system.tables where database = ${literal(db)} and name = ${literal(table)}`))[0]
    const out: IndexInfo[] = []
    if (t?.primary_key) out.push({ name: 'PRIMARY KEY', unique: false, primary: true, columns: t.primary_key.split(',').map((s) => s.trim()) })
    if (t?.sorting_key && t.sorting_key !== t.primary_key) out.push({ name: 'ORDER BY', unique: false, primary: false, columns: t.sorting_key.split(',').map((s) => s.trim()) })
    const skip = await this.query<{ name: string, expr: string }>(
      `select name, expr from system.data_skipping_indices where database = ${literal(db)} and table = ${literal(table)}`,
    ).catch(() => [])
    for (const ix of skip) out.push({ name: ix.name, unique: false, primary: false, columns: [ix.expr] })
    return out
  }

  async createScript(table: string, schema?: string | null): Promise<string> {
    const r = await this.query(`show create table ${this.qualified(table, schema)}`)
    return String(Object.values(r[0])[0]).trim() + ';'
  }

  async erModel(schema?: string | null): Promise<ErFromModel> {
    const db = schema ?? (await this.database())
    const rows = await this.query<{ table: string, is_view: unknown, name: string, type: string, pk: unknown }>(
      `select c.table as table, t.engine like '%View' as is_view, c.name as name, c.type as type, c.is_in_primary_key as pk
       from system.columns c join system.tables t on t.database = c.database and t.name = c.table
       where c.database = ${literal(db)} order by c.table, c.position`,
    )
    // ClickHouse has no foreign keys; the ER view can still infer *_id relations.
    return erFrom(db, rows.map((r) => ({
      table: r.table, kind: Number(r.is_view) ? 'view' : 'table', name: r.name, type: r.type,
      nullable: /^Nullable\(/.test(r.type), primary: Number(r.pk) === 1,
    })), [])
  }
}

module.exports = ClickhouseDriver
export type { ClickhouseDriver }
