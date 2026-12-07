// The contract every database driver implements. utility.cts picks a driver
// class by connection kind; everything in electron/lib talks to it through
// this interface. Drivers keep their own extra helpers (grid(), pageSql()…)
// on top of it.

/** A saved connection as the renderer sends it, after secrets are decrypted. */
export interface DriverConfig {
  kind?: string
  engine?: string
  name?: string
  host?: string
  port?: number | string
  user?: string
  password?: string
  database?: string
  file?: string
  url?: string
  readOnly?: boolean
  ssl?: boolean
  sslMode?: string
  sslCa?: string
  sslCert?: string
  sslKey?: string
  // Engine-specific fields (warehouse, account, project, region, keyFile…).
  [key: string]: any
}

/** Raw row values, column by column, in `fields` order. */
export type Row = unknown[]

/** Where a result column comes from, when the database can tell. */
export interface ColumnOrigin {
  schema?: string | null
  table: string
  column: string
}

export interface RowsResult {
  fields: string[]
  rows: Row[]
  origins?: (ColumnOrigin | null)[]
  /** Columns holding binary data (shown as hex). */
  binary?: number[] | string[]
  [key: string]: any
}

export interface AffectedResult {
  affected: number
  [key: string]: any
}

export type ExecResult = RowsResult | AffectedResult

export interface ExecOptions {
  /** true: values untouched; 'text': every value as the server's text. */
  raw?: boolean | 'text'
  /** Ask for the source table/column of each result column. */
  origins?: boolean
  [key: string]: any
}

export interface StreamOptions {
  batch?: number
  raw?: boolean | 'text'
  [key: string]: any
}

export interface SchemaInfo {
  name: string
  system?: boolean
  [key: string]: any
}

export interface TableInfo {
  schema?: string | null
  name: string
  type: 'table' | 'view' | string
  [key: string]: any
}

export interface ColumnInfo {
  name: string
  type: string
  nullable: boolean
  default?: string | null
  /** Filled in by the database (identity, serial, generated…). */
  auto?: boolean
  primary?: boolean
  /** "table(column)" of the foreign key, if any. */
  references?: string | null
  refSchema?: string | null
  [key: string]: any
}

export interface IndexInfo {
  name: string
  unique: boolean
  primary: boolean
  columns: string[]
  [key: string]: any
}

// ER model as built by erFrom() in electron/lib/sql.cts — the shape the
// renderer (ErTab) and schema compare read.
export type { ErFromModel as ErModel, ErFromTable as ErTable, ErFromRelation as ErRelation } from '../lib/sql.cts'
import type { ErFromModel } from '../lib/sql.cts'
import type { TxSql } from '../lib/session.cts'

/** Table name → column names, for autocomplete. */
export type SchemaMap = Record<string, string[]>

export interface Driver {
  config: DriverConfig
  /** SQL dialect for generated SQL (postgres, mysql, sqlite, mongo…). */
  dialect: string
  /** Engine id set by the utility process after connecting (cockroachdb, mariadb…). */
  engine?: string
  /** What the UI may offer for this connection; set by the utility process. */
  caps?: Record<string, any>
  /** The config the connection was opened with, before tunnelling rewrote host/port. */
  sourceConfig?: DriverConfig

  quote(id: string): string
  placeholder(index: number): string
  qualified(table: string, schema?: string | null): string

  connect(): Promise<void>
  disconnect(): Promise<void>
  version(): Promise<string>
  database(): Promise<string | null | undefined>
  currentSchema(): Promise<string | null | undefined>
  useSchema?(name: string): Promise<void>
  listSchemas(): Promise<SchemaInfo[]>
  listTables(schema?: string | null): Promise<TableInfo[]>
  listColumns(table: string, schema?: string | null): Promise<ColumnInfo[]>
  listIndexes(table: string, schema?: string | null): Promise<IndexInfo[]>
  schemaMap(): Promise<SchemaMap>
  createScript(table: string, schema?: string | null): Promise<string>
  erModel?(schema?: string | null): Promise<ErFromModel>

  execute(sql: string, params?: unknown[], opts?: ExecOptions): Promise<ExecResult>
  stream(sql: string, opts?: StreamOptions): AsyncGenerator<RowsResult>
  transaction?<T>(fn: () => Promise<T>): Promise<T>
  /** Runs fn where the database refuses writes, with an optional statement timeout. */
  readOnly?<T>(fn: () => Promise<T>, timeoutMs?: number): Promise<T>
  beginSnapshot?(): Promise<void>
  /** Opens a transaction when BEGIN isn't plain SQL (Firebird, Oracle). */
  beginTx?(): Promise<void>
  /** Transaction statements, when they differ from BEGIN/COMMIT/ROLLBACK. */
  txSql?: Partial<TxSql>
  /** Column list for SELECTs that need it spelled out (SQL Server, Firebird). */
  selectList?(table: string, schema?: string | null): Promise<string>
  /** MySQL family: 'mysql' | 'mariadb' | 'tidb'… */
  flavor?: string

  // Optional capabilities some drivers add (NoSQL grids, paging, streaming a table).
  query?(...args: any[]): Promise<any>
  firstRows?(sql: string, limit: number): Promise<any> | any
  run?(...args: any[]): Promise<any>
  page?(...args: any[]): Promise<any>
  applyChanges?(...args: any[]): Promise<any>
  streamTable?(...args: any[]): AsyncGenerator<RowsResult>

  [key: string]: any
}

export type DriverClass = new (config: DriverConfig) => Driver

export function isRows(r: ExecResult): r is RowsResult {
  return Array.isArray((r as RowsResult).fields)
}
