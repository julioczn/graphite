// Readers for data files: CSV / TSV, JSON (array), JSON Lines and Excel
// (.xlsx). Each one yields batches of rows (arrays of strings / numbers /
// null) after a header, so the import streams files of any size (XLSX is
// read whole: it's a zip).
//
//   open(file, opts) -> { format, fields, sheets?, delimiter?, size, rows(): AsyncIterator<{ rows, bytes }> }
//   opts: { format?, delimiter?, header = true, sheet?, encoding = 'utf8' }
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { t } from '../../shared/i18n.mts'

export interface OpenOptions {
  format?: string
  delimiter?: string
  header?: boolean
  sheet?: string
  encoding?: BufferEncoding
}

/** Rows read so far and how far into the file that is. */
export interface RowBatch {
  rows: unknown[][]
  bytes: number
}

export interface DataFile {
  format: string
  fields: string[]
  delimiter?: string
  sheets?: (string | null)[]
  sheet?: string | null
  size: number
  rows(): AsyncGenerator<RowBatch>
}

export interface CsvParser {
  push(chunk: string): void
  end(): void
}

type DateKind = 'date' | 'time' | 'datetime'

const BATCH = 1000

function formatOf(file: string, wanted: string | undefined): string {
  if (wanted && wanted !== 'auto') return wanted
  const ext = path.extname(file).toLowerCase()
  if (ext === '.xlsx' || ext === '.xlsm') return 'xlsx'
  if (ext === '.json') return 'json'
  if (ext === '.jsonl' || ext === '.ndjson') return 'jsonl'
  if (ext === '.tsv' || ext === '.tab') return 'tsv'
  if (ext === '.xls') throw new Error(t('Arquivos .xls (Excel 97–2003) não são suportados: salve como .xlsx ou CSV'))
  return 'csv'
}

// --- CSV ------------------------------------------------------------------------------
// The delimiter that splits the first lines into the same, largest number of fields.
function sniffDelimiter(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 10)
  let best = ','
  let bestScore = 0
  for (const d of [',', ';', '\t', '|']) {
    const counts = lines.map((l) => splitLine(l, d).length)
    if (!counts.length || counts[0] < 2) continue
    const consistent = counts.filter((c) => c === counts[0]).length
    const score = consistent * 10 + counts[0]
    if (score > bestScore) (bestScore = score), (best = d)
  }
  return best
}
const splitLine = (line: string, d: string) => {
  const out: string[] = []
  const p = csvParser(d, (row) => out.push(...row))
  p.push(line + '\n')
  p.end()
  return out
}

// Incremental RFC 4180 parser: push() text chunks, rows come out through onRow.
function csvParser(delim: string, onRow: (row: string[]) => void): CsvParser {
  let field = ''
  let row: string[] = []
  let quoted = false // inside quotes
  let wasQuoted = false
  let pendingQuote = false // saw a quote inside quotes: closing or escaped ""
  const endField = () => {
    row.push(wasQuoted ? field : field)
    field = ''
    wasQuoted = false
  }
  const endRow = () => {
    endField()
    if (!(row.length === 1 && row[0] === '' && !wasQuoted)) onRow(row)
    row = []
  }
  return {
    push(chunk) {
      for (let i = 0; i < chunk.length; i++) {
        const c = chunk[i]
        if (quoted) {
          if (pendingQuote) {
            pendingQuote = false
            if (c === '"') {
              field += '"'
              continue
            }
            quoted = false
            // fall through: c is the char after the closing quote
          } else if (c === '"') {
            pendingQuote = true
            continue
          } else {
            field += c
            continue
          }
        }
        if (c === '"' && field === '') {
          quoted = true
          wasQuoted = true
        } else if (c === delim) endField()
        else if (c === '\n') endRow()
        else if (c === '\r') {
          if (chunk[i + 1] === '\n') continue
          if (i + 1 < chunk.length) endRow()
        } else field += c
      }
    },
    end() {
      if (pendingQuote) quoted = false
      if (field !== '' || row.length) endRow()
    },
  }
}

async function openCsv(file: string, { delimiter, header = true, encoding = 'utf8' }: OpenOptions, tab: boolean): Promise<DataFile> {
  const size = fs.statSync(file).size
  const head = await readHead(file, 64 * 1024, encoding)
  const delim = tab ? '\t' : delimiter && delimiter !== 'auto' ? delimiter : sniffDelimiter(head)
  // The header: the first record of the file.
  const first: string[][] = []
  const p = csvParser(delim, (r) => first.length < 1 && first.push(r))
  p.push(head)
  p.end()
  const firstRow = first[0] || []
  const fields = header ? firstRow.map((f, i) => f.trim() || `col${i + 1}`) : firstRow.map((_, i) => `col${i + 1}`)
  return {
    format: tab ? 'tsv' : 'csv',
    delimiter: delim,
    fields,
    size,
    async *rows() {
      const stream = fs.createReadStream(file, { encoding, highWaterMark: 256 * 1024 })
      let out: string[][] = []
      let skip = header
      let start = true
      const parser = csvParser(delim, (r) => {
        if (skip) return void (skip = false)
        out.push(r)
      })
      for await (let chunk of stream) {
        if (start) {
          chunk = chunk.replace(/^﻿/, '')
          start = false
        }
        parser.push(chunk)
        if (out.length >= BATCH) {
          const rows = out
          out = []
          yield { rows, bytes: stream.bytesRead }
        }
      }
      parser.end()
      yield { rows: out, bytes: size }
    },
  }
}

async function readHead(file: string, n: number, encoding: BufferEncoding = 'utf8'): Promise<string> {
  const fd = await fs.promises.open(file, 'r')
  try {
    const buf = Buffer.alloc(n)
    const { bytesRead } = await fd.read(buf, 0, n, 0)
    let s = buf.subarray(0, bytesRead).toString(encoding).replace(/^﻿/, '')
    // Drop a possibly cut last line.
    if (bytesRead === n) s = s.slice(0, Math.max(s.lastIndexOf('\n'), 0) + 1)
    return s
  } finally {
    await fd.close()
  }
}

// --- JSON / JSON Lines ---------------------------------------------------------------
const cellOf = (v: unknown) => (v === undefined ? null : v !== null && typeof v === 'object' ? JSON.stringify(v) : v)

function fieldsOf(objs: unknown[]): string[] {
  const seen = new Set<string>()
  for (const o of objs) if (o && typeof o === 'object' && !Array.isArray(o)) for (const k of Object.keys(o)) seen.add(k)
  return [...seen]
}

async function openJson(file: string): Promise<DataFile> {
  const size = fs.statSync(file).size
  let doc: unknown = JSON.parse((await fs.promises.readFile(file, 'utf8')).replace(/^﻿/, ''))
  // { "data": [...] } and similar wrappers: the first array property.
  if (!Array.isArray(doc) && doc && typeof doc === 'object') doc = Object.values(doc).find(Array.isArray) || [doc]
  if (!Array.isArray(doc)) throw new Error(t('O JSON precisa ser uma lista de objetos'))
  const arrays = Array.isArray(doc[0])
  const fields: string[] = arrays ? doc[0].map((_: unknown, i: number) => `col${i + 1}`) : fieldsOf(doc.slice(0, 1000))
  return {
    format: 'json',
    fields,
    size,
    async *rows() {
      for (let i = 0; i < doc.length; i += BATCH) {
        const part = doc.slice(i, i + BATCH)
        yield { rows: part.map((o) => (arrays ? o.map(cellOf) : fields.map((f) => cellOf(o?.[f])))), bytes: Math.round(((i + part.length) / doc.length) * size) }
      }
    },
  }
}

async function openJsonl(file: string): Promise<DataFile> {
  const size = fs.statSync(file).size
  const head = await readHead(file, 256 * 1024)
  const sample = head.split('\n').filter((l) => l.trim()).slice(0, 500).map((l) => JSON.parse(l))
  const fields = fieldsOf(sample)
  return {
    format: 'jsonl',
    fields,
    size,
    async *rows() {
      const stream = fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 256 * 1024 })
      let rest = ''
      let out: unknown[][] = []
      let line = 0
      for await (const chunk of stream) {
        const parts = (rest + chunk).split('\n')
        rest = parts.pop()!
        for (const l of parts) {
          line++
          if (!l.trim()) continue
          let o: any
          try {
            o = JSON.parse(l)
          } catch (e) {
            throw new Error(t('Linha {line}: JSON inválido ({error})', { line, error: e.message }))
          }
          out.push(fields.map((f) => cellOf(o?.[f])))
        }
        if (out.length >= BATCH) {
          yield { rows: out, bytes: stream.bytesRead }
          out = []
        }
      }
      if (rest.trim()) out.push(fields.map((f) => cellOf(JSON.parse(rest)?.[f])))
      yield { rows: out, bytes: size }
    },
  }
}

// --- XLSX -----------------------------------------------------------------------------
// A .xlsx is a zip of XML parts; read the central directory and inflate entries.
function unzip(buf: Buffer): (name: string) => string | null {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error(t('Arquivo .xlsx inválido'))
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const entries = new Map<string, { method: number, csize: number, local: number }>()
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break
    const method = buf.readUInt16LE(p + 10)
    const csize = buf.readUInt32LE(p + 20)
    const nlen = buf.readUInt16LE(p + 28)
    const xlen = buf.readUInt16LE(p + 30)
    const clen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nlen)
    entries.set(name, { method, csize, local })
    p += 46 + nlen + xlen + clen
  }
  return (name) => {
    const e = entries.get(name)
    if (!e) return null
    const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28)
    const data = buf.subarray(start, start + e.csize)
    return (e.method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8')
  }
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const xmlText = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e] ?? m))
const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)
  return m ? xmlText(m[1]) : null
}
const colIndex = (ref: string) => {
  let n = 0
  for (const ch of /^[A-Z]+/.exec(ref)![0]) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57])
function dateStyles(read: (name: string) => string | null): (DateKind | null)[] {
  const xml = read('xl/styles.xml')
  if (!xml) return []
  const custom = new Map<number, string>()
  for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) custom.set(Number(attr(m[0], 'numFmtId')), attr(m[0], 'formatCode') || '')
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] || ''
  return [...xfs.matchAll(/<xf\b[^>]*\/?>/g)].map((m): DateKind | null => {
    const id = Number(attr(m[0], 'numFmtId') || 0)
    if (BUILTIN_DATES.has(id)) return id === 18 || id === 19 || id === 20 || id === 21 || id === 45 || id === 46 || id === 47 ? 'time' : id === 22 ? 'datetime' : 'date'
    const code = (custom.get(id) || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')
    if (!/[dy]/i.test(code) && !/h/i.test(code)) return null
    return /[dy]/i.test(code) ? (/h/i.test(code) ? 'datetime' : 'date') : 'time'
  })
}

// Excel serial date → ISO text (1900 system, with its 1900-02-29 bug).
function excelDate(serial: number, kind: string): string {
  const ms = Math.round((serial - 25569) * 86400000)
  const iso = new Date(ms).toISOString()
  if (kind === 'date') return iso.slice(0, 10)
  if (kind === 'time') return iso.slice(11, 19)
  return iso.slice(0, 19).replace('T', ' ')
}

function openXlsx(file: string, { sheet, header = true }: OpenOptions): DataFile {
  const size = fs.statSync(file).size
  const read = unzip(fs.readFileSync(file))
  const wb = read('xl/workbook.xml') || ''
  const rels = read('xl/_rels/workbook.xml.rels') || ''
  const targets = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]))
  const sheets = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => {
    const target = targets.get(attr(m[0], 'r:id')) || ''
    return { name: attr(m[0], 'name'), path: target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '') }
  })
  if (!sheets.length) throw new Error(t('A planilha não tem abas'))
  const chosen = sheets.find((s) => s.name === sheet) || sheets[0]
  const shared: string[] = []
  const ss = read('xl/sharedStrings.xml') || ''
  for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(xmlText([...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join('')))
  const styles = dateStyles(read)
  const xml = read(chosen.path) || ''

  const all: unknown[][] = []
  for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
    const row: unknown[] = []
    for (const c of (r[1] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = `<c ${c[1]}>`
      const ref = attr(tag, 'r')
      const type = attr(tag, 't')
      const style = Number(attr(tag, 's') || 0)
      const inner = c[2] || ''
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1]
      let value: string | number | boolean | null = null
      if (type === 's') value = v !== undefined ? shared[Number(v)] ?? null : null
      else if (type === 'inlineStr') value = xmlText([...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(''))
      else if (type === 'str' || type === 'e') value = v !== undefined ? xmlText(v) : null
      else if (type === 'b') value = v === '1'
      else if (v !== undefined) {
        const n = Number(v)
        value = styles[style] && !isNaN(n) ? excelDate(n, styles[style]) : n
      }
      row[ref ? colIndex(ref) : row.length] = value
    }
    const at = attr(r[0], 'r')
    if (at) all[Number(at) - 1] = row
    else all.push(row)
  }
  const rows = Array.from(all, (r) => (r ? Array.from(r, (v) => (v === undefined ? null : v)) : []))
  while (rows.length && rows.at(-1)!.every((v) => v === null || v === '')) rows.pop()
  const width = Math.max(0, ...rows.map((r) => r.length))
  const head = header ? rows.shift() || [] : []
  const fields = Array.from({ length: width }, (_, i) => (header && head[i] != null && String(head[i]).trim() ? String(head[i]).trim() : `col${i + 1}`))
  return {
    format: 'xlsx',
    sheets: sheets.map((s) => s.name),
    sheet: chosen.name,
    fields,
    size,
    async *rows() {
      for (let i = 0; i < rows.length; i += BATCH) {
        const part = rows.slice(i, i + BATCH).map((r) => Array.from({ length: width }, (_, j) => r[j] ?? null))
        yield { rows: part, bytes: Math.round(((i + part.length) / Math.max(rows.length, 1)) * size) }
      }
    },
  }
}

async function open(file: string, opts: OpenOptions = {}): Promise<DataFile> {
  const format = formatOf(file, opts.format)
  if (format === 'xlsx') return openXlsx(file, opts)
  if (format === 'json') return openJson(file)
  if (format === 'jsonl') return openJsonl(file)
  return openCsv(file, opts, format === 'tsv')
}

// First rows of a file for the import dialog.
async function preview(file: string, opts: OpenOptions = {}, limit = 50) {
  const src = await open(file, opts)
  const rows: unknown[][] = []
  for await (const b of src.rows()) {
    rows.push(...b.rows.slice(0, limit - rows.length))
    if (rows.length >= limit) break
  }
  return { format: src.format, delimiter: src.delimiter, sheets: src.sheets, sheet: src.sheet, fields: src.fields, rows, size: src.size }
}

export { open, preview, csvParser, sniffDelimiter, excelDate }
