import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { normaliseRows, erFrom, type ErColumnRow, type ErForeignKey, type ErFromModel } from '../lib/sql.cts'
import { t } from '../../shared/i18n.mts'
import type { Driver, DriverConfig, ExecOptions, ExecResult, StreamOptions, RowsResult, SchemaInfo, TableInfo, ColumnInfo, IndexInfo, SchemaMap } from './types.cts'

// Rows of SQLite's catalog pragmas (only the columns read here).
interface PragmaColumn { name: string, type: string, notnull: number, dflt_value: string | null, pk: number }
interface PragmaForeignKey { id: number, seq: number, table: string, from: string, to: string | null }
interface PragmaIndex { name: string, unique: number, origin: string }

class SqliteDriver implements Driver {
  declare config: DriverConfig
  declare dialect: string
  declare db: DatabaseSync | null

  constructor(config: DriverConfig) {
    this.config = config
    this.dialect = 'sqlite'
  }

  quote(id: string): string {
    return `"${String(id).replace(/"/g, '""')}"`
  }

  placeholder(): string {
    return '?'
  }

  qualified(table: string): string {
    return this.quote(table)
  }

  async connect(): Promise<void> {
    if (!this.config.file) throw new Error(t('Informe o caminho do arquivo SQLite'))
    this.db = new DatabaseSync(this.config.file, { readOnly: !!this.config.readOnly })
    this.db.exec('PRAGMA foreign_keys = ON')
  }

  async disconnect(): Promise<void> {
    this.db?.close()
    this.db = null
  }

  async version(): Promise<string> {
    return 'SQLite ' + this.db!.prepare('select sqlite_version() as v').get()!.v
  }

  async database(): Promise<string> {
    return (require('node:path') as typeof import('node:path')).basename(this.config.file!)
  }

  async execute(text: string, params: unknown[] = [], opts: ExecOptions = {}): Promise<ExecResult> {
    const stmt = this.db!.prepare(text)
    const cols = stmt.columns()
    if (cols.length) {
      stmt.setReturnArrays(true)
      const fields = cols.map((c) => c.name)
      if (opts.raw) {
        stmt.setReadBigInts(true) // no precision loss above 2^53
        return { fields, rows: stmt.all(...(params as SQLInputValue[])) as unknown as unknown[][] }
      }
      const binary = new Set<number>()
      const rows = normaliseRows(stmt.all(...(params as SQLInputValue[])), fields, binary)
      if (!opts.origins) return { fields, rows }
      const origins = cols.map((c) => (c.table && c.column
        ? { schema: c.database && c.database !== 'main' ? c.database : null, table: c.table, column: c.column }
        : null))
      return { fields, rows, origins, binary: [...binary] }
    }
    const res = stmt.run(...(params as SQLInputValue[]))
    return { affected: Number(res.changes) }
  }

  async *stream(sql: string, { batch = 1000, raw }: StreamOptions = {}): AsyncGenerator<RowsResult> {
    const stmt = this.db!.prepare(sql)
    stmt.setReturnArrays(true)
    if (raw) stmt.setReadBigInts(true)
    const fields = stmt.columns().map((c) => c.name)
    // setReturnArrays(true): each row is an array, not the typed record.
    let rows: unknown[][] = []
    for (const row of stmt.iterate()) {
      rows.push(row as unknown as unknown[])
      if (rows.length >= batch) {
        yield { fields, rows: raw ? rows : normaliseRows(rows, fields) }
        rows = []
      }
    }
    yield { fields, rows: raw ? rows : normaliseRows(rows, fields) }
  }

  async erModel(): Promise<ErFromModel> {
    const cols: ErColumnRow[] = []
    const fks: ErForeignKey[] = []
    for (const t of await this.listTables()) {
      for (const c of await this.listColumns(t.name)) cols.push({ table: t.name, kind: t.type, ...c })
      const list = this.db!.prepare('select * from pragma_foreign_key_list(?) order by id, seq').all(t.name) as unknown as PragmaForeignKey[]
      const byId = new Map<number, ErForeignKey>()
      for (const f of list) {
        if (!byId.has(f.id)) byId.set(f.id, { name: `fk_${t.name}_${f.id}`, table: t.name, columns: [], refSchema: null, refTable: f.table, refColumns: [] })
        byId.get(f.id)!.columns.push(f.from)
        // `to` is null when the FK points at the parent's primary key implicitly
        byId.get(f.id)!.refColumns.push((f.to ?? this.db!.prepare('select name from pragma_table_info(?) where pk = 1').get(f.table)?.name) as string)
      }
      fks.push(...byId.values())
    }
    return erFrom(null, cols, fks)
  }

  async listSchemas(): Promise<SchemaInfo[]> {
    return []
  }

  async currentSchema(): Promise<null> {
    return null
  }

  async listTables(): Promise<TableInfo[]> {
    const rows = this.db!
      .prepare(`select name, type from sqlite_master
                where type in ('table','view') and name not like 'sqlite_%'
                order by type, name`)
      .all() as { name: string, type: string }[]
    return rows.map((r) => ({ name: r.name, schema: null, type: r.type }))
  }

  async listColumns(table: string): Promise<ColumnInfo[]> {
    const cols = this.db!.prepare(`select * from pragma_table_info(?)`).all(table) as unknown as PragmaColumn[]
    const fks = this.db!.prepare(`select * from pragma_foreign_key_list(?)`).all(table) as unknown as PragmaForeignKey[]
    // A lone INTEGER PRIMARY KEY is the rowid: SQLite fills it in.
    const rowid = cols.filter((c) => c.pk > 0).length === 1 ? cols.find((c) => c.pk > 0 && /^integer$/i.test(c.type)) : null
    return cols.map((c) => {
      const fk = fks.find((f) => f.from === c.name)
      return {
        name: c.name,
        type: c.type || 'ANY',
        nullable: !c.notnull && !c.pk,
        default: c.dflt_value,
        primary: c.pk > 0,
        auto: c === rowid,
        // `REFERENCES t` without a column points at t's primary key.
        references: fk ? `${fk.table}(${fk.to ?? this.db!.prepare('select name from pragma_table_info(?) where pk = 1').get(fk.table)?.name})` : null,
      }
    })
  }

  async schemaMap(): Promise<SchemaMap> {
    const map: SchemaMap = {}
    for (const t of await this.listTables()) {
      map[t.name] = this.db!.prepare(`select name from pragma_table_info(?)`).all(t.name).map((c) => c.name as string)
    }
    return map
  }

  async listIndexes(table: string): Promise<IndexInfo[]> {
    const list = this.db!.prepare(`select * from pragma_index_list(?)`).all(table) as unknown as PragmaIndex[]
    return list.map((ix) => ({
      name: ix.name,
      unique: !!ix.unique,
      primary: ix.origin === 'pk',
      columns: this.db!.prepare(`select name from pragma_index_info(?)`).all(ix.name).map((c) => c.name as string),
    }))
  }

  async createScript(table: string): Promise<string> {
    const r = this.db!.prepare(`select sql from sqlite_master where name = ?`).get(table) as { sql: string | null } | undefined
    return r?.sql ? r.sql + ';' : ''
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.db!.exec('BEGIN')
    try {
      const out = await fn()
      this.db!.exec('COMMIT')
      return out
    } catch (e) {
      this.db!.exec('ROLLBACK')
      throw e
    }
  }
}

module.exports = SqliteDriver
export type { SqliteDriver }
