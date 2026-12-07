// Batched INSERTs into one table, on any SQL driver: used by the file import,
// the transfer between connections and the test-data generator.
//
//   const w = writer(d, { table, schema, columns })
//   await w.write(rows)   // rows: arrays in `columns` order
//
// Values are made portable first (portable()): every driver accepts strings,
// numbers, booleans (or 0/1), Buffers and null.

import type { Driver } from '../drivers/types.cts'

/** A value every driver accepts as a parameter. */
export type Portable = string | number | boolean | Buffer | null

export interface WriterTarget {
  table: string
  schema?: string | null
  columns: string[]
}

export interface RowWriter {
  /** rows: arrays in `columns` order; resolves to the number of rows written. */
  write(rows: readonly (readonly unknown[])[]): Promise<number>
}

// Parameters per statement (the engines' limits, with room to spare).
const MAX_PARAMS: Record<string, number> = { postgres: 30000, mysql: 30000, sqlite: 30000, mssql: 2000, duckdb: 10000, clickhouse: 50000 }
// Rows per multi-row VALUES (SQL Server caps a VALUES list at 1000 rows).
const MAX_ROWS: Record<string, number> = { mssql: 1000, clickhouse: 5000 }
// Engines without multi-row VALUES: one INSERT per row.
const SINGLE = new Set(['oracle', 'firebird'])

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
function dateText(v: Date): string {
  const ms = v.getUTCMilliseconds()
  return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())} ${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}:${pad(v.getUTCSeconds())}${ms ? '.' + pad(ms, 3) : ''}`
}

// PostgreSQL array literal: {a,"b c",NULL}
export function pgArray(a: readonly unknown[]): string {
  return '{' + a.map((x) => (x === null || x === undefined ? 'NULL' : Array.isArray(x) ? pgArray(x) : `"${String(typeof x === 'object' ? JSON.stringify(x) : x).replace(/(["\\])/g, '\\$1')}"`)).join(',') + '}'
}

export function portable(v: unknown, dialect: string): Portable {
  if (v === null || v === undefined) return null
  if (typeof v === 'bigint') return v.toString()
  if (typeof v === 'boolean') return ['postgres', 'mysql', 'duckdb', 'mssql', 'clickhouse'].includes(dialect) ? v : v ? 1 : 0
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (v instanceof Date) return isNaN(v as unknown as number) ? null : dateText(v) // isNaN() coerces the Date to its time value
  if (v instanceof Uint8Array) return Buffer.from(v)
  if (Array.isArray(v)) return dialect === 'postgres' ? pgArray(v) : JSON.stringify(v)
  if (typeof v === 'object') return JSON.stringify(v)
  return v as string // strings (anything else passes through untouched)
}

export function writer(d: Driver, { table, schema, columns }: WriterTarget): RowWriter {
  const dialect = d.dialect
  const target = d.qualified(table, schema)
  const cols = columns.map((c) => d.quote(c)).join(', ')
  const single = SINGLE.has(dialect)
  const perStmt = single ? 1 : Math.max(1, Math.min(MAX_ROWS[dialect] || 5000, Math.floor((MAX_PARAMS[dialect] || 10000) / Math.max(1, columns.length))))

  async function insertChunk(rows: readonly (readonly unknown[])[]) {
    const params: Portable[] = []
    const tuples = rows.map((row) => '(' + columns.map((_, i) => (params.push(portable(row[i], dialect)), d.placeholder(params.length))).join(', ') + ')')
    await d.execute(`insert into ${target} (${cols}) values ${tuples.join(', ')}`, params)
  }

  return {
    async write(rows) {
      for (let i = 0; i < rows.length; i += perStmt) await insertChunk(rows.slice(i, i + perStmt))
      return rows.length
    },
  }
}

// Run fn in one transaction on a job connection when the engine has them;
// otherwise as is (ClickHouse, Trino…). `atomic: false` commits as it goes.
export async function inTransaction<T>(d: Driver, atomic: boolean | undefined, fn: () => Promise<T>): Promise<T> {
  if (!atomic || d.caps?.transactions === false || !d.transaction) return fn()
  return d.transaction(fn)
}
