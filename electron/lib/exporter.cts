// Export whole tables or a whole query result to CSV / JSON / JSON Lines / SQL / Excel.
// Rows are streamed from a cursor, so there is no row limit and memory stays flat.
import path from 'node:path'
import fs from 'node:fs'
import { createWriter, writeRows } from './dump.cts'
import type { Job, Writer } from './dump.cts'
import { t } from '../../shared/i18n.mts'
import { XlsxWriter } from './xlsx.cts'
import type { Driver, RowsResult } from '../drivers/types.cts'

// opts.tables entries.
export interface ExportTable {
  name: string
  schema?: string | null
  where?: string
}

export interface CsvOptions {
  delimiter: string
  header: boolean
  nullAs: string
  bom: boolean
}

export interface ExportOptions {
  format: string
  file?: string
  dir?: string
  tables?: ExportTable[]
  query?: string
  sqlTable?: string
  csv?: Partial<CsvOptions>
}

export interface ExportResult {
  files: string[]
  rows: number
  dir: string | null
  file: string | null
  /** What the file couldn't hold as is (Excel's limits). */
  notes?: string[]
}

type Format = CsvOptions & { format: string }

// One file to write: a query, or a table (read through the driver's own API when it has one).
interface Source {
  iter?: (() => AsyncIterable<RowsResult>) | null
  name: string
  sql: string
  target: string
  file: string
}

// Drivers that list a table's columns themselves (see exportData).
type ExportDriver = Driver & { selectList?(table: string, schema?: string | null): Promise<string> }

const EXT: Record<string, string> = { csv: 'csv', json: 'json', jsonl: 'jsonl', sql: 'sql', xlsx: 'xlsx' }

// Driver values -> something JSON can carry without losing information.
function plain(v: unknown): unknown {
  if (v === null || v === undefined) return null
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString()
  if (v instanceof Uint8Array) return '\\x' + Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('hex')
  // isNaN coerces the Date to its time value.
  if (v instanceof Date) return isNaN(v as unknown as number) ? null : v.toISOString()
  return v
}

function csvCell(v: unknown, o: Format): string {
  const p = plain(v)
  if (p === null) return o.nullAs
  const s = typeof p === 'object' ? JSON.stringify(p) : String(p)
  return s.includes(o.delimiter) || /["\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

async function writeOne(d: Driver, out: Writer, job: Job, source: Source, o: Format) {
  if (o.format === 'sql') {
    // Literal values exactly as the server prints them.
    await writeRows(d, out, job, { from: `(${source.sql.replace(/[\s;]+$/, '')}) graphite_export`, target: source.target }, job.rows)
    return
  }
  let first = true
  let fields: string[] | null = null
  // Non-SQL engines stream a table through their own API.
  const rows = source.iter ? source.iter() : d.stream(source.sql, { batch: 1000, raw: true })
  for await (const batch of rows) {
    job.check()
    if (!fields) {
      fields = batch.fields
      if (o.format === 'csv') {
        if (o.bom) await out.write('﻿')
        if (o.header) await out.write(fields.map((f) => csvCell(f, o)).join(o.delimiter) + '\r\n')
      }
      if (o.format === 'json') await out.write('[')
    }
    let chunk = ''
    for (const row of batch.rows) {
      if (o.format === 'csv') chunk += row.map((v) => csvCell(v, o)).join(o.delimiter) + '\r\n'
      else {
        const obj: Record<string, unknown> = {}
        fields.forEach((f, i) => { obj[f] = plain(row[i]) })
        const json = JSON.stringify(obj)
        chunk += o.format === 'jsonl' ? json + '\n' : `${first ? '\n  ' : ',\n  '}${json}`
        first = false
      }
    }
    if (chunk) await out.write(chunk)
    job.rows(batch.rows.length)
  }
  if (o.format === 'json') await out.write(first ? ']\n' : '\n]\n')
}

// Excel: one workbook, one sheet per source (a sheet past Excel's row limit
// carries on in the next one).
async function writeXlsx(d: Driver, job: Job, sources: Source[], file: string): Promise<ExportResult> {
  const x = new XlsxWriter(file)
  try {
    for (const src of sources) {
      job.table(src.name)
      let started = false
      const rows = src.iter ? src.iter() : d.stream(src.sql, { batch: 1000, raw: true })
      for await (const batch of rows) {
        job.check()
        if (!started) await x.sheet(src.name, batch.fields)
        started = true
        await x.rows(batch.rows as unknown[][])
        job.rows(batch.rows.length)
      }
      if (!started) await x.sheet(src.name, [])
    }
    const sheets = await x.close()
    const notes: string[] = []
    if (sheets.length > sources.length) notes.push(t('Mais de 1.048.576 linhas: uma aba do Excel não comporta tudo, o resto continua nas abas seguintes.'))
    if (x.cut.n) notes.push(t('{n} texto passou de 32.767 caracteres (o máximo de uma célula do Excel) e foi cortado.|{n} textos passaram de 32.767 caracteres (o máximo de uma célula do Excel) e foram cortados.', { n: x.cut.n }))
    if (x.droppedColumns) notes.push(t('{n} coluna além da 16.384ª ficou de fora (limite do Excel).|{n} colunas além da 16.384ª ficaram de fora (limite do Excel).', { n: x.droppedColumns }))
    return { files: [file], rows: job.totalRows, dir: null, file, ...(notes.length && { notes }) }
  } catch (e) {
    await x.abort().catch(() => {})
    throw e
  }
}

// opts: { format, file | dir, tables: [{ name, schema, where }] | query, sqlTable,
//         csv: { delimiter, header, nullAs, bom } }
async function exportData(d: ExportDriver, opts: ExportOptions, job: Job): Promise<ExportResult> {
  const o: Format = { format: opts.format, delimiter: ',', header: true, nullAs: '', bom: false, ...(opts.csv || {}) }
  if (!EXT[o.format]) throw new Error(t('Formato desconhecido: {format}', { format: o.format }))
  if (d.beginSnapshot) await d.beginSnapshot()

  // selectList: drivers that must read some column types as text to keep
  // them exact (SQL Server decimals) list the columns themselves.
  const tableSources: (ExportTable & { cols: string })[] = []
  for (const t of opts.tables || []) tableSources.push({ ...t, cols: d.selectList ? await d.selectList(t.name, t.schema) : '*' })
  const sources: Source[] = opts.query
    ? [{ name: path.basename(opts.file!), sql: opts.query, target: d.quote(opts.sqlTable || 'resultado'), file: opts.file! }]
    : tableSources.map((t) => ({
      iter: d.streamTable ? () => d.streamTable!(t.name, t.schema, t.where?.trim() || '') : null,
      name: t.name,
      sql: `select ${t.cols} from ${d.qualified(t.name, t.schema)}${t.where?.trim() ? ` where ${t.where}` : ''}`,
      target: d.qualified(t.name, d.dialect === 'postgres' ? t.schema : null),
      // (Excel: every table goes to the one workbook)
      file: (opts.tables!.length === 1 || o.format === 'xlsx') && opts.file ? opts.file : path.join(opts.dir!, `${t.name}.${EXT[o.format]}`),
    }))
  if (o.format === 'xlsx') {
    job.plan(sources, {})
    return writeXlsx(d, job, sources, opts.file!)
  }
  if (opts.dir) await fs.promises.mkdir(opts.dir, { recursive: true })
  job.plan(sources, {})

  const files: string[] = []
  for (const src of sources) {
    job.table(src.name)
    const out = createWriter(src.file, false)
    try {
      await writeOne(d, out, job, src, o)
      await out.close()
    } catch (e) {
      await out.abort().catch(() => {})
      throw e
    }
    files.push(src.file)
  }
  return { files, rows: job.totalRows, dir: opts.dir || null, file: files.length === 1 ? files[0] : null }
}

export { exportData }
