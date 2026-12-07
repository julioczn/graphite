// Import a data file (CSV, TSV, JSON, JSON Lines, XLSX) into a table, as a
// job on its own connection. The table exists already or is created from the
// mapping; values are converted to what each target column expects.
//
// args: { file, format, delimiter, header, sheet, encoding,
//         table, schema, create: bool, mapping: [{ source: index, target: name, type? }],
//         mode: 'append' | 'truncate', emptyAsNull, nullText, decimal: '.' | ',', dates: 'ymd' | 'dmy' | 'mdy',
//         atomic: bool, skipErrors: bool }
import * as fileread from './fileread.cts'
import { writer, inTransaction } from './writer.cts'
import { canonicalType } from '../../shared/ddl.mts'
import * as ddl from '../../shared/ddl.mts'
import type { CanonicalType } from '../../shared/ddl.mts'
import { t } from '../../shared/i18n.mts'
import type { Driver } from '../drivers/types.cts'
import type { Job } from './jobs.cts'

/** How the file is read (format, delimiter, header, sheet, encoding): see fileread.cts. */
export type ReadOptions = NonNullable<Parameters<typeof fileread.open>[1]>

/** How text values become what a column expects. */
export interface ConvertOptions {
  emptyAsNull?: boolean
  nullText?: string | null
  decimal?: string
  dates?: string
}

export interface ImportMapping {
  /** Index of the file's column. */
  source: number | null | undefined
  target: string
  type?: string
}

export type ImportArgs = ReadOptions & ConvertOptions & {
  file: string
  table: string
  schema?: string | null
  create?: boolean
  mapping: ImportMapping[]
  mode?: 'append' | 'truncate' | string
  atomic?: boolean
  skipErrors?: boolean
}

export interface ImportRowError {
  line: number
  message: string
}

export type Converter = (v: unknown) => unknown

const TRUE = new Set(['true', 't', '1', 'yes', 'y', 'sim', 's', 'verdadeiro', 'x', 'on'])
const FALSE = new Set(['false', 'f', '0', 'no', 'n', 'não', 'nao', 'falso', '', 'off'])

// "1.234,56" / "1,234.56" → "1234.56" following the chosen decimal mark.
function number(v: unknown, decimal: string | undefined): string {
  let s = String(v).trim().replace(/\s/g, '')
  if (decimal === ',') s = s.replace(/\./g, '').replace(',', '.')
  else s = s.replace(/,/g, '')
  return s
}

// 31/12/2024 [10:00] → 2024-12-31 [10:00] for dmy / mdy files.
function date(v: string, order: string | undefined): string {
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(.*)$/.exec(String(v).trim())
  if (!m || order === 'ymd') return v
  const [d, mo] = order === 'dmy' ? [m[1], m[2]] : [m[2], m[1]]
  return `${m[3]}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}${m[4] ? ' ' + m[4].trim() : ''}`
}

// A converter per target column, from its type.
function converter(type: string | null | undefined, opts: ConvertOptions): Converter {
  const kind = canonicalType(type).kind
  return (v) => {
    if (v === null || v === undefined) return null
    if (typeof v === 'string') {
      if (opts.nullText && v === opts.nullText) return null
      if (v === '' && (opts.emptyAsNull || !['text', 'varchar', 'char'].includes(kind))) return null
    }
    switch (kind) {
      case 'bool': {
        if (typeof v === 'boolean') return v
        const s = String(v).trim().toLowerCase()
        if (TRUE.has(s)) return true
        if (FALSE.has(s)) return false
        throw new Error(t('"{value}" não é um valor booleano', { value: v }))
      }
      case 'smallint':
      case 'int':
      case 'bigint':
      case 'decimal':
      case 'float': {
        if (typeof v === 'number') return v
        const s = number(v, opts.decimal)
        if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) throw new Error(t('"{value}" não é um número', { value: v }))
        return s
      }
      case 'date':
      case 'timestamp':
      case 'timestamptz':
        return typeof v === 'string' ? date(v, opts.dates) : v
      default:
        return typeof v === 'number' || typeof v === 'boolean' ? String(v) : v
    }
  }
}

// Guess column types from sample values (for "create table").
function inferTypes(fields: readonly unknown[], rows: readonly (readonly unknown[])[], opts: { decimal?: string } = {}): CanonicalType[] {
  return fields.map((_, i): CanonicalType => {
    const values = rows.map((r) => r[i]).filter((v) => v !== null && v !== undefined && v !== '')
    if (!values.length) return { kind: 'text' }
    // Text patterns only: a number from JSON or Excel never matches one.
    const all = (re: RegExp) => values.every((v) => typeof v !== 'number' && re.test(String(v).trim()))
    if (values.every((v) => typeof v === 'boolean') || all(/^(true|false|t|f|yes|no|sim|não)$/i)) return { kind: 'bool' }
    const nums = values.map((v) => (typeof v === 'number' ? String(v) : number(v, opts.decimal)))
    if (nums.every((s) => /^[-+]?\d+$/.test(s))) {
      const max = Math.max(...nums.map((s) => Math.abs(Number(s))))
      // Leading zeros (CEP, codes) are text.
      if (values.some((v) => typeof v === 'string' && /^0\d/.test(v.trim()))) return { kind: 'varchar', size: Math.max(...values.map((v) => String(v).length)) }
      return { kind: max > 2147483647 ? 'bigint' : 'int' }
    }
    if (nums.every((s) => /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s))) {
      const scale = Math.max(...nums.map((s) => (s.split('.')[1] || '').length))
      const digits = Math.max(...nums.map((s) => s.replace(/[-+.]/g, '').length))
      return scale <= 6 && !nums.some((s) => /e/i.test(s)) ? { kind: 'decimal', size: Math.min(38, Math.max(digits + 2, 12)), scale } : { kind: 'float' }
    }
    if (all(/^\d{4}-\d{2}-\d{2}$/) || all(/^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$/)) return { kind: 'date' }
    if (all(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/) || all(/^\d{1,2}[/.-]\d{1,2}[/.-]\d{4} \d{2}:\d{2}(:\d{2})?$/)) return { kind: 'timestamp' }
    if (all(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/)) return { kind: 'timestamptz' }
    if (all(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)) return { kind: 'uuid' }
    const len = Math.max(...values.map((v) => String(v).length))
    return len <= 255 ? { kind: 'varchar', size: len <= 50 ? 50 : 255 } : { kind: 'text' }
  })
}

// Decimal mark and date order the file seems to use (1.234,56 and 31/12/2024
// in Brazil, 1,234.56 and 12/31/2024 in the US).
function detectLocale(rows: readonly (readonly unknown[])[]): { decimal: ',' | '.'; dates: 'ymd' | 'dmy' | 'mdy' } {
  let comma = 0
  let dot = 0
  let dmy = 0
  let mdy = 0
  let slashDates = 0
  for (const r of rows)
    for (const v of r) {
      if (typeof v !== 'string') continue
      const s = v.trim()
      if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$|^-?\d+,\d+$/.test(s)) comma++
      else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$|^-?\d+\.\d+$/.test(s)) dot++
      const m = /^(\d{1,2})[/.-](\d{1,2})[/.-]\d{4}/.exec(s)
      if (m) {
        slashDates++
        if (Number(m[1]) > 12) dmy++
        else if (Number(m[2]) > 12) mdy++
      }
    }
  const decimal = comma > dot ? ',' : '.'
  const dates = !slashDates ? 'ymd' : dmy > mdy ? 'dmy' : mdy > dmy ? 'mdy' : decimal === ',' ? 'dmy' : 'mdy'
  return { decimal, dates }
}

async function preview(file: string, opts: ReadOptions & { decimal?: string; dates?: string }) {
  const p = await fileread.preview(file, opts, 200)
  const loc = detectLocale(p.rows)
  const decimal = opts.decimal && opts.decimal !== 'auto' ? opts.decimal : loc.decimal
  return { ...p, decimal, dates: opts.dates && opts.dates !== 'auto' ? opts.dates : loc.dates, types: inferTypes(p.fields, p.rows, { decimal }), rows: p.rows.slice(0, 50) }
}

async function importFile(d: Driver, args: ImportArgs, job: Job): Promise<{ rows: number; errors: ImportRowError[]; table: string }> {
  const src = await fileread.open(args.file, args)
  const mapping = args.mapping.filter((m) => m.target && m.source !== null && m.source !== undefined)
  if (!mapping.length) throw new Error(t('Nenhuma coluna mapeada'))
  const target = d.qualified(args.table, args.schema)

  if (args.create) {
    const columns = mapping.map((m) => ({ name: m.target, type: m.type || 'text', nullable: true }))
    for (const sql of ddl.createTable(d.dialect, { name: args.table, schema: args.schema, columns })) await d.execute(sql.replace(/;$/, ''))
  }
  const cols = await d.listColumns(args.table, args.schema || undefined)
  const typeOf = new Map<string, string>(cols.map((c) => [c.name, c.type]))
  for (const m of mapping) if (!typeOf.has(m.target)) throw new Error(t('A coluna {column} não existe em {table}', { column: m.target, table: args.table }))
  const convert = mapping.map((m) => converter(m.type && args.create ? m.type : typeOf.get(m.target), args))
  const w = writer(d, { table: args.table, schema: args.schema, columns: mapping.map((m) => m.target) })

  const errors: ImportRowError[] = []
  let line = args.header === false ? 0 : 1
  let written = 0
  job.plan([args.table], { [args.table]: 0 })
  job.table(args.table)

  await inTransaction(d, args.atomic !== false, async () => {
    if (args.mode === 'truncate') await d.execute(`delete from ${target}`)
    for await (const batch of src.rows()) {
      job.check()
      const rows: unknown[][] = []
      const lines: number[] = []
      for (const raw of batch.rows) {
        line++
        if (raw.every((v: unknown) => v === null || v === '')) continue
        try {
          rows.push(mapping.map((m, i) => convert[i](raw[m.source!])))
          lines.push(line)
        } catch (e) {
          if (!args.skipErrors) throw new Error(t('Linha {line}: {error}', { line, error: e.message }))
          if (errors.length < 200) errors.push({ line, message: e.message })
        }
      }
      try {
        await w.write(rows)
        written += rows.length
      } catch (e) {
        if (!args.skipErrors || args.atomic !== false) throw new Error(t('Entre as linhas {from} e {to}: {error}', { from: lines[0], to: lines.at(-1), error: e.message }))
        // Row by row to find the bad ones; the rest still goes in.
        for (let i = 0; i < rows.length; i++) {
          try {
            await w.write([rows[i]])
            written++
          } catch (err) {
            if (errors.length < 200) errors.push({ line: lines[i], message: err.message })
          }
        }
      }
      job.rows(rows.length)
      job.progress({ done: batch.bytes, total: src.size })
    }
  })
  return { rows: written, errors, table: args.table }
}

export { preview, importFile, inferTypes, converter }
