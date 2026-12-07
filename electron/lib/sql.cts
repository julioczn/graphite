// Value normalisation shared by every driver; statement splitting lives in shared/sql.mjs.

import { splitStatements, stripComments, commandOf } from '../../shared/sql.mts'
import type { Driver } from '../drivers/types.cts'

/** A cell after normalise(): safe for structured clone and easy to render. */
export type Cell = string | number | boolean | null

// Make a value safe to send through structured clone and easy to render.
function normalise(v: unknown): Cell {
  if (v === null || v === undefined) return null
  if (typeof v === 'bigint') return v.toString()
  // isNaN coerces the Date to its time value.
  if (v instanceof Date) return isNaN(v as unknown as number) ? String(v) : v.toISOString()
  if (v instanceof Uint8Array) {
    const hex = Buffer.from(v.subarray(0, 64)).toString('hex')
    return `\\x${hex}${v.length > 64 ? '…' : ''} (${v.length} bytes)`
  }
  if (typeof v === 'object') return JSON.stringify(v)
  // Drivers only hand over strings, numbers and booleans here.
  return v as Cell
}

// `binary`, when given, collects the indexes of columns holding raw bytes:
// those are shown as a preview string and must never be written back.
function normaliseRows(rows: readonly (readonly unknown[] | object)[], fields: readonly string[], binary?: Set<number>): Cell[][] {
  return rows.map((r) => fields.map((f, i) => {
    const v = Array.isArray(r) ? r[i] : (r as Record<string, unknown>)[f]
    if (binary && v instanceof Uint8Array) binary.add(i)
    return normalise(v)
  }))
}

/** A flat column row erFrom() takes: one per table column. */
export interface ErColumnRow {
  table: string
  kind: string
  name: string
  type: string
  nullable?: unknown
  primary?: unknown
}

/** A foreign key as erFrom() takes it. */
export interface ErForeignKey {
  name?: string
  table: string
  columns: string[]
  refSchema?: string | null
  refTable: string
  refColumns: string[]
}

export interface ErFromTable {
  name: string
  schema: string | null | undefined
  type: string
  columns: { name: string, type: string, nullable: boolean, primary: boolean }[]
}

export interface ErFromRelation {
  name: string | undefined
  from: { table: string, columns: string[] }
  to: { table: string, columns: string[] }
}

/** The ER model the renderer draws (ErTab.vue). */
export interface ErFromModel {
  schema: string | null | undefined
  tables: ErFromTable[]
  relations: ErFromRelation[]
}

// Build the ER model from flat column rows ({table, kind, name, type, nullable,
// primary}) and foreign keys. Relations to tables outside the model are dropped.
function erFrom(schema: string | null | undefined, cols: readonly ErColumnRow[], fks: readonly ErForeignKey[]): ErFromModel {
  const tables = new Map<string, ErFromTable>()
  for (const c of cols) {
    if (!tables.has(c.table)) tables.set(c.table, { name: c.table, schema, type: c.kind, columns: [] })
    tables.get(c.table)!.columns.push({ name: c.name, type: c.type, nullable: !!c.nullable, primary: !!c.primary })
  }
  const relations = fks
    .filter((f) => tables.has(f.table) && tables.has(f.refTable) && (!f.refSchema || !schema || f.refSchema === schema))
    .map((f) => ({ name: f.name, from: { table: f.table, columns: f.columns }, to: { table: f.refTable, columns: f.refColumns } }))
  return { schema, tables: [...tables.values()], relations }
}

// Rows of a catalog query as objects with lower-case keys (Oracle and
// Firebird answer in upper case). Placeholders follow the driver's syntax.
// T: the row shape the caller expects (catalog rows are untyped).
async function rowsOf<T = Record<string, any>>(d: Pick<Driver, 'execute'>, sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await d.execute(sql, params)
  if (!r.fields) return []
  const keys = r.fields.map((f: unknown) => String(f).toLowerCase())
  return r.rows.map((row: unknown[]) => Object.fromEntries(keys.map((k: string, i: number) => [k, row[i]])) as T)
}

export { splitStatements, stripComments, commandOf, normalise, normaliseRows, erFrom, rowsOf }
