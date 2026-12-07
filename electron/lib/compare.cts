// Compare two schemas (tables, columns, keys, indexes, foreign keys) and two
// tables' data, on the same or different connections, and write the script
// that makes the target look like the source.
import * as ddl from '../../shared/ddl.mts'
import { literal } from './dump.cts'
import type { Job } from './dump.cts'
import { t } from '../../shared/i18n.mts'
import type { Driver, Row } from '../drivers/types.cts'

// A table as compared: what model() reads, and what desired() asks the target to become.
interface CmpColumn {
  name: string
  type: string
  nullable: boolean
  default: string | null
  primary: boolean
  auto: boolean
  orig?: string
}
interface CmpIndex {
  name: string
  columns: string[]
  unique: boolean
}
interface CmpForeignKey {
  name?: string
  columns: string[]
  refTable: string
  refColumns: string[]
}
interface CmpTable {
  name: string
  schema: string | null
  columns: CmpColumn[]
  indexes: CmpIndex[]
  pkName?: string
  foreignKeys: CmpForeignKey[]
}

export interface Change {
  on: 'column' | 'key' | 'index' | 'fk'
  kind: 'added' | 'changed' | 'removed'
  what: string
  detail: string
}

export interface TableDiff {
  name: string
  status: 'changed' | 'added' | 'removed' | 'same'
  changes: Change[]
  statements: string[]
  warnings?: string[]
}

export interface SchemaComparison {
  cross: boolean
  dialect: string
  tables: TableDiff[]
}

export interface TableSide {
  table: string
  schema?: string | null
}

export interface CompareDataArgs {
  source: TableSide
  target: TableSide
  key?: string[]
  columns?: string[]
}

export interface DataComparison {
  key: string[]
  columns: string[]
  same: number
  different: number
  onlyInSource: number
  onlyInTarget: number
  samples: {
    different: { key: unknown[], changes: { column: string, source: unknown, target: unknown }[] }[]
    onlyInSource: unknown[][]
    onlyInTarget: unknown[][]
  }
  script: string[]
  scriptTruncated: boolean
  fields?: string[]
  rows?: number
}

// --- schema -------------------------------------------------------------------------
// A schema's tables with columns, indexes and foreign keys.
async function model(d: Driver, schema: string | null | undefined, onTable?: (name: string) => void): Promise<Map<string, CmpTable>> {
  const tables = (await d.listTables(schema ?? undefined)).filter((x) => x.type === 'table' && (!schema || !x.schema || x.schema === schema))
  const er = await d.erModel!(schema ?? (await d.currentSchema?.())).catch(() => ({ relations: [] }))
  const out = new Map<string, CmpTable>()
  for (const tb of tables) {
    onTable?.(tb.name)
    const [cols, idx] = await Promise.all([d.listColumns(tb.name, tb.schema ?? undefined), d.listIndexes(tb.name, tb.schema ?? undefined).catch(() => [])])
    out.set(tb.name.toLowerCase(), {
      name: tb.name,
      schema: tb.schema ?? null,
      columns: cols.map((c) => ({ name: c.name, type: c.type, nullable: !!c.nullable, default: c.default ?? null, primary: !!c.primary, auto: !!c.auto })),
      indexes: idx.filter((i) => !i.primary).map((i) => ({ name: i.name, columns: i.columns, unique: !!i.unique })),
      pkName: idx.find((i) => i.primary)?.name,
      foreignKeys: (er.relations || []).filter((r) => r.from.table === tb.name).map((r) => ({ name: r.name, columns: r.from.columns, refTable: r.to.table, refColumns: r.to.columns })),
    })
  }
  return out
}

// Across engines types are compared in the target's terms: a source
// varchar(120) and a SQLite TEXT are the same once mapped there.
const typeKey = (type: string, cross: boolean, target?: string) => {
  if (!cross) return String(type).replace(/\s+/g, '').toLowerCase()
  const mapped = target ? ddl.mapType(type, target) : type
  const c = ddl.canonicalType(mapped)
  // Text of any length is the same kind of column across engines: text vs
  // varchar(20) is how each engine spells it, not a change worth migrating.
  if (['text', 'varchar', 'char'].includes(c.kind)) return 'text'
  return JSON.stringify(c)
}

// The source table as it should be in the target engine: names matched to
// the target's columns (orig), types mapped when the engines differ.
function desired(src: CmpTable, dst: CmpTable | null | undefined, dialect: string, cross: boolean): CmpTable {
  const byName = new Map((dst?.columns || []).map((c) => [c.name.toLowerCase(), c]))
  return {
    name: dst?.name || src.name,
    schema: dst?.schema ?? null,
    pkName: dst?.pkName,
    columns: src.columns.map((c) => {
      const old = byName.get(c.name.toLowerCase())
      const sameType = old && typeKey(old.type, cross) === typeKey(c.type, cross, dialect)
      return {
        name: c.name,
        orig: old?.name,
        type: sameType ? old.type : cross ? ddl.mapType(c.type, dialect) : c.type,
        nullable: c.nullable,
        // Defaults are engine expressions: only compared within one engine.
        default: cross ? old?.default ?? null : c.default,
        primary: c.primary,
        auto: c.auto,
      }
    }),
    // MySQL keeps an index under every foreign key and won't drop it.
    indexes: [...src.indexes, ...(dst ? fkIndexes(dst, dialect).filter((i) => !src.indexes.some((x) => sameCols(x, i))) : [])],
    foreignKeys: src.foreignKeys,
  }
}

const sameCols = (a: CmpIndex, b: CmpIndex) => a.columns.join(',').toLowerCase() === b.columns.join(',').toLowerCase()
// Target indexes that back a foreign key (MySQL / MariaDB need them).
const fkIndexes = (dst: CmpTable, dialect: string) => (dialect === 'mysql'
  ? dst.indexes.filter((i) => !i.unique && dst.foreignKeys.some((f) => f.columns.slice(0, i.columns.length).join(',').toLowerCase() === i.columns.join(',').toLowerCase()))
  : [])

function tableChanges(src: CmpTable, dst: CmpTable, cross: boolean, dialect: string): Change[] {
  const changes: Change[] = []
  const s = new Map(src.columns.map((c) => [c.name.toLowerCase(), c]))
  const d = new Map(dst.columns.map((c) => [c.name.toLowerCase(), c]))
  for (const [k, c] of s) {
    const o = d.get(k)
    if (!o) changes.push({ on: 'column', kind: 'added', what: t('coluna {name}', { name: c.name }), detail: c.type })
    else {
      if (typeKey(o.type, cross) !== typeKey(c.type, cross, dialect)) changes.push({ on: 'column', kind: 'changed', what: t('coluna {name}', { name: c.name }), detail: `${o.type} → ${c.type}` })
      if (o.nullable !== c.nullable) changes.push({ on: 'column', kind: 'changed', what: t('coluna {name}', { name: c.name }), detail: c.nullable ? 'NOT NULL → NULL' : 'NULL → NOT NULL' })
      if (!cross && String(o.default ?? '') !== String(c.default ?? '')) changes.push({ on: 'column', kind: 'changed', what: t('coluna {name}', { name: c.name }), detail: `DEFAULT ${o.default ?? '—'} → ${c.default ?? '—'}` })
      if (o.primary !== c.primary) changes.push({ on: 'key', kind: 'changed', what: t('chave primária'), detail: c.name })
    }
  }
  for (const [k, o] of d) if (!s.has(k)) changes.push({ on: 'column', kind: 'removed', what: t('coluna {name}', { name: o.name }), detail: o.type })
  const ix = (list: CmpIndex[]) => new Map(list.map((i) => [`${i.unique ? 'u' : ''}(${i.columns.join(',').toLowerCase()})`, i]))
  const si = ix(src.indexes)
  const di = ix(dst.indexes)
  for (const [k, i] of si) if (!di.has(k)) changes.push({ on: 'index', kind: 'added', what: t('índice {name}', { name: i.name }), detail: `${i.unique ? 'UNIQUE ' : ''}(${i.columns.join(', ')})` })
  const keep = fkIndexes(dst, dialect)
  for (const [k, i] of di) if (!si.has(k) && !keep.includes(i)) changes.push({ on: 'index', kind: 'removed', what: t('índice {name}', { name: i.name }), detail: `(${i.columns.join(', ')})` })
  const fk = (list: CmpForeignKey[]) => new Map(list.map((f) => [`(${f.columns.join(',')})->${f.refTable}(${f.refColumns.join(',')})`.toLowerCase(), f]))
  const sf = fk(src.foreignKeys)
  const df = fk(dst.foreignKeys)
  for (const [k, f] of sf) if (!df.has(k)) changes.push({ on: 'fk', kind: 'added', what: t('chave estrangeira {name}', { name: f.name }), detail: `→ ${f.refTable}` })
  for (const [k, f] of df) if (!sf.has(k)) changes.push({ on: 'fk', kind: 'removed', what: t('chave estrangeira {name}', { name: f.name }), detail: `→ ${f.refTable}` })
  return changes
}

// Index and FK names must be unique per schema in some engines: compare them
// by columns, and keep the target's names where the definition matches.
function alignNames(want: CmpTable, dst: CmpTable | undefined): CmpTable {
  if (!dst) return want
  const ixKey = (i: CmpIndex) => `${i.unique ? 'u' : ''}(${i.columns.join(',').toLowerCase()})`
  const di = new Map(dst.indexes.map((i) => [ixKey(i), i]))
  const fkKey = (f: CmpForeignKey) => `(${f.columns.join(',')})->${f.refTable}(${f.refColumns.join(',')})`.toLowerCase()
  const df = new Map(dst.foreignKeys.map((f) => [fkKey(f), f]))
  return {
    ...want,
    indexes: want.indexes.map((i) => di.get(ixKey(i)) || i),
    foreignKeys: want.foreignKeys.map((f) => df.get(fkKey(f)) || { ...f }),
  }
}

async function compareSchemas(
  a: Driver, b: Driver,
  { schemaA, schemaB }: { schemaA?: string | null, schemaB?: string | null },
  onTable?: (name: string) => void,
): Promise<SchemaComparison> {
  const cross = a.dialect !== b.dialect
  const [ma, mb] = [await model(a, schemaA, onTable), await model(b, schemaB, onTable)]
  const dialect = b.dialect
  const tables: TableDiff[] = []
  for (const [k, src] of ma) {
    const dst = mb.get(k)
    if (!dst) {
      const want = desired(src, null, dialect, cross)
      want.schema = schemaB && dialect !== 'mysql' ? schemaB : null
      tables.push({ name: src.name, status: 'added', changes: [], statements: ddl.createTable(dialect, want) })
      continue
    }
    const changes = tableChanges(src, dst, cross, dialect)
    if (!changes.length) {
      tables.push({ name: src.name, status: 'same', changes, statements: [] })
      continue
    }
    const want = alignNames(desired(src, dst, dialect, cross), dst)
    const r = ddl.alterTable(dialect, dst, want)
    tables.push({ name: src.name, status: 'changed', changes, statements: r.statements, warnings: r.warnings })
  }
  for (const [k, dst] of mb) {
    if (ma.has(k)) continue
    tables.push({ name: dst.name, status: 'removed', changes: [], statements: [ddl.dropTable(dialect, dst)] })
  }
  const order = { changed: 0, added: 1, removed: 2, same: 3 }
  tables.sort((x, y) => order[x.status] - order[y.status] || x.name.localeCompare(y.name))
  return { cross, dialect, tables }
}

// --- data -----------------------------------------------------------------------------
// One spelling per value, so 10.50 = 10.5, true = 1 and a Date = its text.
function norm(v: unknown): string | null {
  if (v === null || v === undefined) return null
  if (typeof v === 'boolean') return v ? '1' : '0'
  if (typeof v === 'bigint') return v.toString()
  if (typeof v === 'number') return String(v)
  if (v instanceof Date) return v.toISOString().replace('T', ' ').replace(/\.000Z$|Z$/, '')
  if (v instanceof Uint8Array) return 'x' + Buffer.from(v).toString('hex')
  if (typeof v === 'object') return JSON.stringify(v)
  const s = String(v)
  if (/^-?\d+\.\d+$/.test(s)) return s.replace(/\.?0+$/, '')
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return s.replace('T', ' ').replace(/(\.\d*?)0+(Z|$)/, '$1$2').replace(/\.(Z|$)/, '$1').replace(/Z$/, '')
  return s
}

function sqlLiteral(dialect: string, v: unknown): string {
  if (typeof v === 'boolean' && ['mssql', 'oracle', 'sqlite', 'mysql', 'firebird'].includes(dialect)) return v ? '1' : '0'
  if (v instanceof Uint8Array) {
    const hex = Buffer.from(v).toString('hex')
    if (dialect === 'mssql') return '0x' + hex
    if (dialect === 'oracle') return `hextoraw('${hex}')`
    if (dialect === 'postgres') return `'\\x${hex}'::bytea`
  }
  const s = literal(dialect === 'mysql' ? 'mysql' : dialect === 'postgres' ? 'postgres' : 'other', v)
  return dialect === 'mssql' && s.startsWith("'") ? 'N' + s : s
}

const LOAD_LIMIT = 2_000_000
const SAMPLE = 300
const SCRIPT_LIMIT = 20000

// args: { source: { table, schema }, target: { table, schema }, key: [col], columns?: [col] }
async function compareData(a: Driver, b: Driver, args: CompareDataArgs, job: Job): Promise<DataComparison> {
  const S = args.source
  const T = args.target
  const [ca, cb] = await Promise.all([a.listColumns(S.table, S.schema ?? undefined), b.listColumns(T.table, T.schema ?? undefined)])
  const tcol = new Map(cb.map((c) => [c.name.toLowerCase(), c.name]))
  const common = ca.filter((c) => tcol.has(c.name.toLowerCase())).map((c) => c.name)
  const key = args.key?.length ? args.key : ca.filter((c) => c.primary).map((c) => c.name)
  if (!key.length) throw new Error(t('Escolha as colunas que identificam uma linha (a tabela não tem chave primária)'))
  for (const k of key) if (!tcol.has(k.toLowerCase())) throw new Error(t('A coluna {column} não existe no destino', { column: k }))
  const cols = (args.columns?.length ? args.columns : common).filter((c) => !key.includes(c))
  const srcCols = [...key, ...cols]
  const dstCols = srcCols.map((c) => tcol.get(c.toLowerCase())!)
  const select = (d: Driver, list: string[], tb: TableSide) => `select ${list.map((c) => d.quote(c)).join(', ')} from ${d.qualified(tb.table, tb.schema)}`

  if (b.beginSnapshot) await b.beginSnapshot()
  if (a.beginSnapshot) await a.beginSnapshot()
  job.plan(['target', 'source'], {})

  // Target rows by key.
  job.table(T.table)
  const target = new Map<string, Row>()
  for await (const batch of b.stream(select(b, dstCols, T), { batch: 2000, raw: true })) {
    job.check()
    for (const row of batch.rows) {
      const k = JSON.stringify(row.slice(0, key.length).map(norm))
      target.set(k, row)
    }
    job.rows(batch.rows.length)
    if (target.size > LOAD_LIMIT) throw new Error(t('O destino tem mais de {n} linhas: compare por partes com um filtro', { n: LOAD_LIMIT }))
  }

  job.table(S.table)
  const result: DataComparison = { key, columns: cols, same: 0, different: 0, onlyInSource: 0, onlyInTarget: 0, samples: { different: [], onlyInSource: [], onlyInTarget: [] }, script: [], scriptTruncated: false }
  const dq = (c: string) => b.quote(c)
  const tname = b.qualified(T.table, T.schema)
  const where = (row: Row) => key.map((k, i) => (row[i] === null ? `${dq(tcol.get(k.toLowerCase())!)} IS NULL` : `${dq(tcol.get(k.toLowerCase())!)} = ${sqlLiteral(b.dialect, row[i])}`)).join(' AND ')
  const push = (sql: string) => (result.script.length < SCRIPT_LIMIT ? result.script.push(sql) : (result.scriptTruncated = true))
  const show = (v: unknown) => (v instanceof Uint8Array ? '\\x' + Buffer.from(v).toString('hex').slice(0, 64) : v instanceof Date ? v.toISOString() : typeof v === 'object' && v !== null ? JSON.stringify(v) : typeof v === 'bigint' ? v.toString() : v)

  for await (const batch of a.stream(select(a, srcCols, S), { batch: 2000, raw: true })) {
    job.check()
    for (const row of batch.rows) {
      const k = JSON.stringify(row.slice(0, key.length).map(norm))
      const other = target.get(k)
      if (!other) {
        result.onlyInSource++
        if (result.samples.onlyInSource.length < SAMPLE) result.samples.onlyInSource.push(row.map(show))
        push(`INSERT INTO ${tname} (${dstCols.map(dq).join(', ')}) VALUES (${row.map((v) => sqlLiteral(b.dialect, v)).join(', ')});`)
        continue
      }
      target.delete(k)
      const diff: number[] = []
      for (let i = key.length; i < row.length; i++) if (norm(row[i]) !== norm(other[i])) diff.push(i)
      if (!diff.length) {
        result.same++
        continue
      }
      result.different++
      if (result.samples.different.length < SAMPLE) result.samples.different.push({ key: row.slice(0, key.length).map(show), changes: diff.map((i) => ({ column: srcCols[i], source: show(row[i]), target: show(other[i]) })) })
      push(`UPDATE ${tname} SET ${diff.map((i) => `${dq(dstCols[i])} = ${sqlLiteral(b.dialect, row[i])}`).join(', ')} WHERE ${where(row)};`)
    }
    job.rows(batch.rows.length)
  }
  for (const row of target.values()) {
    result.onlyInTarget++
    if (result.samples.onlyInTarget.length < SAMPLE) result.samples.onlyInTarget.push(row.map(show))
    push(`DELETE FROM ${tname} WHERE ${where(row)};`)
  }
  result.fields = srcCols
  result.rows = result.same + result.different + result.onlyInSource
  return result
}

export { compareSchemas, compareData, norm }
