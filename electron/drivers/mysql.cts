import mysql from 'mysql2/promise'
import type { Connection, FieldPacket, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import type { Connection as CoreConnection } from 'mysql2'
import type { PeerCertificate } from 'node:tls'
import { normaliseRows, erFrom, type ErColumnRow, type ErForeignKey, type ErFromModel } from '../lib/sql.cts'
import { tlsOptions, modeOf } from '../lib/tls.cts'
import type { Driver, DriverConfig, ExecOptions, ExecResult, StreamOptions, RowsResult, SchemaInfo, TableInfo, ColumnInfo, IndexInfo, SchemaMap } from './types.cts'

// The promise wrapper keeps the callback connection (and its socket) in
// `.connection`; mysql2's promise typings don't declare it.
type MysqlConnection = Connection & { connection: CoreConnection & { stream?: { getPeerCertificate?(): PeerCertificate } } }
type Flavor = 'mysql' | 'mariadb' | 'tidb' | 'starrocks'

const SYSTEM_DBS = new Set(['information_schema', 'mysql', 'performance_schema', 'sys', 'metrics_schema', '_statistics_'])

// SQL booleans come back as 1/0, '1'/'0' (TiDB, with bigNumberStrings) or true/false.
const truthy = (v: unknown) => v === true || v === 1 || v === '1'

class MysqlDriver implements Driver {
  declare config: DriverConfig
  declare dialect: string
  declare engine?: string
  declare caps?: Record<string, any>
  declare conn: MysqlConnection | null
  declare serverVersion: string
  declare flavor: Flavor

  constructor(config: DriverConfig) {
    this.config = config
    this.dialect = 'mysql'
  }

  quote(id: string): string {
    return '`' + String(id).replace(/`/g, '``') + '`'
  }

  placeholder(): string {
    return '?'
  }

  qualified(table: string, schema?: string | null): string {
    return schema ? `${this.quote(schema)}.${this.quote(table)}` : this.quote(table)
  }

  async connect(): Promise<void> {
    const c = this.config
    this.conn = await mysql.createConnection({
      host: c.host || 'localhost',
      port: Number(c.port) || 3306,
      user: c.user,
      password: c.password,
      database: c.database || undefined,
      // mysql2 checks the host name only with verifyIdentity.
      ssl: c.ssl ? { ...tlsOptions(c), verifyIdentity: modeOf(c) === 'verify-full' } : undefined,
      connectTimeout: 10000,
      // affectedRows counts matched rows, so an update that keeps the same
      // value still reports 1 and the apply check below holds.
      flags: ['+FOUND_ROWS'],
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
    }) as MysqlConnection
    // mysql2 skips the host name check when the host is an IP address (Node
    // then compares against "localhost"), so verify-full checks it here.
    if (c.ssl && modeOf(c) === 'verify-full') {
      const cert = this.conn.connection.stream?.getPeerCertificate?.()
      const err = cert && (require('node:tls') as typeof import('node:tls')).checkServerIdentity(c.tunnelHost || c.host || 'localhost', cert)
      if (err) {
        await this.disconnect()
        throw err
      }
    }
    await this.detectFlavor()
  }

  async disconnect(): Promise<void> {
    await this.conn?.end().catch(() => {})
    this.conn = null
  }

  async version(): Promise<string> {
    const v = this.serverVersion
    if (this.flavor === 'mariadb') return 'MariaDB ' + v.replace(/-MariaDB.*$/i, '')
    if (this.flavor === 'tidb') return 'TiDB ' + (/TiDB-(v[\d.]+)/i.exec(v)?.[1] || v)
    if (this.flavor === 'starrocks') return 'StarRocks ' + v
    return 'MySQL ' + v
  }

  // Backups and exports read from one consistent snapshot (on their own connection).
  async beginSnapshot(): Promise<void> {
    if (this.caps?.transactions === false) return
    // TiDB rejects the READ ONLY modifier here.
    await this.conn!.query(`start transaction with consistent snapshot${this.flavor === 'tidb' ? '' : ', read only'}`)
  }

  // Which server this really is, whatever the user picked: variable names and
  // catalog support differ (e.g. MariaDB's max_statement_time).
  async detectFlavor(): Promise<void> {
    const [rows] = await this.conn!.query<RowDataPacket[]>('select version() as v')
    this.serverVersion = String(rows[0].v)
    if (/mariadb/i.test(this.serverVersion)) this.flavor = 'mariadb'
    else if (/tidb/i.test(this.serverVersion)) this.flavor = 'tidb'
    else if (this.engine === 'starrocks') this.flavor = 'starrocks'
    else this.flavor = 'mysql'
    if (this.flavor === 'starrocks') {
      const [sr] = await this.conn!.query<RowDataPacket[]>('select current_version() as v').catch(() => [[{ v: this.serverVersion }]])
      this.serverVersion = String(sr[0].v).split(' ')[0]
    }
  }

  async database(): Promise<string | null> {
    const [rows] = await this.conn!.query<RowDataPacket[]>('select database() as d')
    return rows[0].d
  }

  async execute(text: string, params: unknown[] = [], opts: ExecOptions = {}): Promise<ExecResult> {
    // rowsAsArray: rows come as arrays, which mysql2's result types don't model.
    const [rows, fields] = await this.conn!.query<unknown[][] & RowDataPacket[][] | ResultSetHeader>({ sql: text, values: params, rowsAsArray: true })
    if (Array.isArray(rows) && fields) {
      const names = fields.map((f) => f.name)
      if (opts.raw) return { fields: names, rows }
      const binary = new Set<number>()
      const out = normaliseRows(rows, names, binary)
      if (!opts.origins) return { fields: names, rows: out }
      const origins = fields.map((f) => (f.orgTable && f.orgName ? { schema: f.db || null, table: f.orgTable, column: f.orgName } : null))
      return { fields: names, rows: out, origins, binary: [...binary] }
    }
    return { affected: (rows as ResultSetHeader).affectedRows ?? 0 }
  }

  // Rows streamed from the server in batches; the connection is busy until the
  // generator finishes, so this only runs on a job's own connection.
  async *stream(sql: string, { batch = 1000, raw }: StreamOptions = {}): AsyncGenerator<RowsResult> {
    const query = this.conn!.connection.query({ sql: sql.replace(/[\s;]+$/, ''), rowsAsArray: true })
    // Set by the 'fields' event, before the first row.
    let fields = null as string[] | null
    query.on('fields', (f: FieldPacket[]) => { fields = (f || []).map((x) => x.name) })
    let rows: unknown[][] = []
    for await (const row of query.stream({ highWaterMark: batch })) {
      rows.push(row)
      if (rows.length >= batch) {
        yield { fields: fields!, rows: raw ? rows : normaliseRows(rows, fields!) }
        rows = []
      }
    }
    fields ||= []
    yield { fields, rows: raw ? rows : normaliseRows(rows, fields) }
  }

  async erModel(schema?: string | null): Promise<ErFromModel> {
    const [cols] = await this.conn!.query<(ErColumnRow & RowDataPacket)[]>(
      `select c.table_name as \`table\`, if(t.table_type = 'VIEW', 'view', 'table') as kind, c.column_name as name,
              c.column_type as type, c.is_nullable = 'YES' as nullable, c.column_key = 'PRI' as \`primary\`
       from information_schema.columns c
       join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
       where c.table_schema = coalesce(?, database())
       order by c.table_name, c.ordinal_position`,
      [schema ?? null],
    )
    const [keys] = await this.conn!.query<RowDataPacket[]>(
      `select constraint_name as name, table_name as \`table\`, column_name as col,
              referenced_table_schema as ref_schema, referenced_table_name as ref_table, referenced_column_name as ref_col
       from information_schema.key_column_usage
       where table_schema = coalesce(?, database()) and referenced_table_name is not null
       order by table_name, constraint_name, ordinal_position`,
      [schema ?? null],
    )
    const fks = new Map<string, ErForeignKey>()
    for (const k of keys) {
      const id = `${k.table}.${k.name}`
      if (!fks.has(id)) fks.set(id, { name: k.name, table: k.table, columns: [], refSchema: k.ref_schema, refTable: k.ref_table, refColumns: [] })
      fks.get(id)!.columns.push(k.col)
      fks.get(id)!.refColumns.push(k.ref_col)
    }
    const db = schema ?? (await this.database())
    return erFrom(db, cols.map((c) => ({ ...c, nullable: truthy(c.nullable), primary: truthy(c.primary) })), [...fks.values()])
  }

  // In MySQL a "schema" is a database; switching is a plain USE on the same connection.
  async listSchemas(): Promise<SchemaInfo[]> {
    const [rows] = await this.conn!.query<RowDataPacket[]>('show databases')
    return rows.map((r) => ({ name: Object.values(r)[0], system: SYSTEM_DBS.has(Object.values(r)[0]) }))
  }

  async currentSchema(): Promise<string | null> {
    return this.database()
  }

  async useSchema(name: string): Promise<void> {
    await this.conn!.query(`use ${this.quote(name)}`)
  }

  async listTables(schema?: string | null): Promise<TableInfo[]> {
    const [rows] = await this.conn!.query<RowDataPacket[]>(
      `select table_schema as \`schema\`, table_name as name, if(table_type = 'VIEW', 'view', 'table') as type
       from information_schema.tables where table_schema = coalesce(?, database())
       order by table_type, table_name`,
      [schema ?? null],
    )
    return rows.map((r) => ({ name: r.name, schema: r.schema, type: r.type }))
  }

  async listColumns(table: string, schema?: string | null): Promise<ColumnInfo[]> {
    const [rows] = await this.conn!.query<RowDataPacket[]>(
      `select c.column_name as name, c.column_type as type, c.is_nullable as nullable,
              c.column_default as \`default\`, c.column_key as colKey, c.extra
       from information_schema.columns c
       where c.table_schema = coalesce(?, database()) and c.table_name = ?
       order by c.ordinal_position`,
      [schema ?? null, table],
    )
    // Foreign keys in a second, plain query: correlated subqueries and boolean
    // expressions behave differently across MySQL, MariaDB, TiDB and StarRocks.
    const [keys] = await this.conn!
      .query<RowDataPacket[]>(
        `select column_name as col, referenced_table_schema as refSchema, referenced_table_name as refTable,
                referenced_column_name as refCol
         from information_schema.key_column_usage
         where table_schema = coalesce(?, database()) and table_name = ? and referenced_table_name is not null`,
        [schema ?? null, table],
      )
      .catch(() => [[] as RowDataPacket[]])
    // StarRocks leaves information_schema.columns.extra empty; its DDL says which columns are AUTO_INCREMENT.
    let autoCols: Set<string> | null = null
    if (this.flavor === 'starrocks') {
      const ddl = await this.createScript(table, schema).catch(() => '')
      autoCols = new Set([...ddl.matchAll(/^\s*`([^`]+)`[^\n]*\bAUTO_INCREMENT\b/gim)].map((m) => m[1]))
    }
    return rows.map((r) => {
      const fk = keys.find((k) => k.col === r.name)
      return {
        name: r.name,
        type: r.type,
        nullable: r.nullable === 'YES',
        default: this.defaultSql(r.default, r.type, r.extra),
        primary: r.colKey === 'PRI',
        auto: /auto_increment|virtual generated|stored generated/i.test(r.extra || '') || !!autoCols?.has(r.name),
        references: fk ? `${fk.refTable}(${fk.refCol})` : null,
        refSchema: fk ? fk.refSchema : null,
      }
    })
  }

  // MySQL's information_schema gives literal defaults bare (new, 0.00) and
  // expressions flagged DEFAULT_GENERATED; MariaDB quotes literals itself.
  // Answer an SQL expression either way: 'new', 0.00, CURRENT_TIMESTAMP.
  defaultSql(value: unknown, type: string | null | undefined, extra: string | null | undefined): string | null {
    if (value === null || value === undefined) return null
    const v = String(value)
    if (this.flavor === 'mariadb' || /DEFAULT_GENERATED/i.test(extra || '')) return v
    if (/^(current_timestamp|now|localtime|localtimestamp)(\(\d*\))?$/i.test(v) || /^null$/i.test(v)) return v
    if (/^(tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|float|double|real|bit|bool)/i.test(type || '') && /^-?\d+(\.\d+)?(e[-+]?\d+)?$|^b'[01]+'$/i.test(v)) return v
    return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`
  }

  async schemaMap(): Promise<SchemaMap> {
    const [rows] = await this.conn!.query<RowDataPacket[]>(`
      select table_name as t, column_name as c from information_schema.columns
      where table_schema = database() order by table_name, ordinal_position`)
    const map: SchemaMap = {}
    for (const r of rows) (map[r.t] ||= []).push(r.c)
    return map
  }

  async listIndexes(table: string, schema?: string | null): Promise<IndexInfo[]> {
    const [rows] = await this.conn!.query<RowDataPacket[]>(
      `select index_name as name, non_unique = 0 as \`unique\`,
              group_concat(column_name order by seq_in_index) as cols
       from information_schema.statistics
       where table_schema = coalesce(?, database()) and table_name = ?
       group by index_name, non_unique`,
      [schema ?? null, table],
    )
    return rows.map((r) => ({
      name: r.name,
      unique: truthy(r.unique),
      primary: r.name === 'PRIMARY',
      columns: r.cols.split(','),
    }))
  }

  async createScript(table: string, schema?: string | null): Promise<string> {
    const [rows] = await this.conn!.query<RowDataPacket[]>(`show create table ${this.qualified(table, schema)}`)
    return (rows[0]['Create Table'] || rows[0]['Create View']) + ';'
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    await this.conn!.beginTransaction()
    try {
      const out = await fn()
      await this.conn!.commit()
      return out
    } catch (e) {
      await this.conn!.rollback()
      throw e
    }
  }
}

module.exports = MysqlDriver
export type { MysqlDriver }
