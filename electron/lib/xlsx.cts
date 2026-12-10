// Streaming .xlsx writer: no dependency, flat memory, any number of rows.
//
// A workbook is a zip of XML parts. Each sheet is deflated straight into the
// file as its rows arrive (zip entries with a data descriptor, so sizes and
// CRC come after the data); the small parts that need the final list of
// sheets are written at the end. Strings go inline (no shared-string table,
// which would have to stay in memory).
//
// Cell types follow the value, never a guess on text that would change it:
// numbers and booleans as such; dates (Date objects, and ISO date / date-time
// text without an offset) as Excel dates; decimal text from exact numeric
// types ("12.50") as numbers when Excel keeps every digit. Any other text
// stays text, so codes like 00123 keep their zeros.
import fs from 'node:fs'
import zlib from 'node:zlib'
import { once } from 'node:events'
import { t } from '../../shared/i18n.mts'

/** Excel's own limits. */
export const MAX_ROWS = 1_048_576
const MAX_COLS = 16_384
const MAX_TEXT = 32_767

// Cell styles (index into cellXfs in styles.xml).
const S_HEADER = 1
const S_DATE = 2
const S_DATETIME = 3

const DECIMAL = /^-?(0|[1-9]\d*)\.\d+$/
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
// (a trailing Z is UTC, which is what Date objects are written in too)
const ISO_DATETIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?Z?$/

// Characters XML 1.0 can't carry at all (control codes, lone surrogates…).
// eslint-disable-next-line no-control-regex
const BAD_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g
const esc = (s: string) => s.replace(BAD_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Column letters: 0 → A, 26 → AA. */
export function colName(i: number): string {
  let s = ''
  for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s
  return s
}

// Days since 1899-12-30 (Excel's 1900 date system, past the 1900 leap bug).
function serial(y: number, mo: number, d: number, h = 0, mi = 0, s = 0, ms = 0): number | null {
  if (y < 1900 || y > 9999 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null
  const utc = Date.UTC(y, mo - 1, d, h, mi, s, ms)
  const back = new Date(utc)
  if (back.getUTCDate() !== d) return null // 2023-02-30
  return utc / 86_400_000 + 25_569
}

// Significant digits Excel keeps (IEEE double, 15 digits).
const exactInExcel = (s: string) => s.replace(/^-?0*\.?0*/, '').replace('.', '').replace(/0+$/, '').length <= 15

type Cell = { kind: 'n', v: number, style?: number } | { kind: 'b', v: boolean } | { kind: 's', v: string, style?: number } | null

/** How one value is written. `cut` is set when text had to be shortened. */
export function cellOf(v: unknown, cut?: { n: number }): Cell {
  if (v === null || v === undefined) return null
  if (typeof v === 'number') return Number.isFinite(v) ? { kind: 'n', v } : { kind: 's', v: String(v) }
  if (typeof v === 'boolean') return { kind: 'b', v }
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? { kind: 'n', v: Number(v) } : { kind: 's', v: v.toString() }
  if (v instanceof Date) {
    if (isNaN(v as unknown as number)) return null
    const n = serial(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate(), v.getUTCHours(), v.getUTCMinutes(), v.getUTCSeconds(), v.getUTCMilliseconds())
    if (n === null) return { kind: 's', v: v.toISOString() }
    return { kind: 'n', v: n, style: n % 1 ? S_DATETIME : S_DATE }
  }
  let s: string
  if (v instanceof Uint8Array) s = '\\x' + Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('hex')
  else if (typeof v === 'object') s = JSON.stringify(v)
  else s = String(v)
  if (typeof v === 'string') {
    if (DECIMAL.test(s) && exactInExcel(s)) return { kind: 'n', v: Number(s) }
    let m = ISO_DATE.exec(s)
    if (m) {
      const n = serial(+m[1], +m[2], +m[3])
      if (n !== null) return { kind: 'n', v: n, style: S_DATE }
    }
    m = ISO_DATETIME.exec(s)
    if (m) {
      const n = serial(+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0), Math.round(Number(m[7] || 0) * 1000))
      if (n !== null) return { kind: 'n', v: n, style: S_DATETIME }
    }
  }
  if (s.length > MAX_TEXT) {
    s = s.slice(0, MAX_TEXT)
    if (cut) cut.n++
  }
  return { kind: 's', v: s }
}

function cellXml(ref: string, c: Cell): string {
  if (!c) return ''
  if (c.kind === 'n') return `<c r="${ref}"${c.style ? ` s="${c.style}"` : ''}><v>${c.v}</v></c>`
  if (c.kind === 'b') return `<c r="${ref}" t="b"><v>${c.v ? 1 : 0}</v></c>`
  const text = esc(c.v)
  const keep = /^\s|\s$|\n/.test(text) ? ' xml:space="preserve"' : ''
  return `<c r="${ref}"${c.style ? ` s="${c.style}"` : ''} t="inlineStr"><is><t${keep}>${text}</t></is></c>`
}

/** A valid, unique sheet name (31 characters, none of []:*?/\). */
export function sheetName(want: string, taken: Set<string>): string {
  const base = (want.replace(/[[\]:*?/\\]/g, '_').replace(/^'+|'+$/g, '').trim() || 'Sheet').slice(0, 31)
  let name = base
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base.slice(0, 31 - ` (${i})`.length)} (${i})`
  taken.add(name.toLowerCase())
  return name
}

// --- zip ------------------------------------------------------------------------

interface Entry { name: Buffer, offset: number, crc: number, csize: number, usize: number }
const FLAGS = 0x0808 // data descriptor follows; names in UTF-8
const DOS_TIME = 0
const DOS_DATE = (2026 - 1980) << 9 | 1 << 5 | 1 // a fixed date: same rows, same file

class ZipWriter {
  private out: fs.WriteStream
  private error: Error | null = null
  private offset = 0
  private entries: Entry[] = []
  private current: { entry: Entry, deflate: zlib.Deflate, done: Promise<void> } | null = null

  constructor(file: string) {
    this.out = fs.createWriteStream(file)
    this.out.on('error', (e) => { this.error = e })
  }

  private async raw(b: Buffer) {
    if (this.error) throw this.error
    this.offset += b.length
    if (!this.out.write(b)) await Promise.race([once(this.out, 'drain'), once(this.out, 'error')])
    if (this.error) throw this.error
  }

  async begin(name: string) {
    const entry: Entry = { name: Buffer.from(name, 'utf8'), offset: this.offset, crc: 0, csize: 0, usize: 0 }
    const h = Buffer.alloc(30)
    h.writeUInt32LE(0x04034b50, 0)
    h.writeUInt16LE(20, 4)
    h.writeUInt16LE(FLAGS, 6)
    h.writeUInt16LE(8, 8) // deflate
    h.writeUInt16LE(DOS_TIME, 10)
    h.writeUInt16LE(DOS_DATE, 12)
    h.writeUInt16LE(entry.name.length, 26)
    await this.raw(Buffer.concat([h, entry.name]))
    const deflate = zlib.createDeflateRaw({ level: 6 })
    // Compressed bytes go to the file in order; backpressure is the deflate's.
    const done = (async () => {
      for await (const chunk of deflate) {
        entry.csize += chunk.length
        await this.raw(chunk)
      }
    })()
    done.catch(() => {})
    this.current = { entry, deflate, done }
  }

  async write(s: string) {
    const c = this.current!
    const b = Buffer.from(s, 'utf8')
    c.entry.crc = zlib.crc32(b, c.entry.crc)
    c.entry.usize += b.length
    if (!c.deflate.write(b)) await Promise.race([once(c.deflate, 'drain'), c.done])
    if (this.error) throw this.error
  }

  async end() {
    const c = this.current!
    this.current = null
    c.deflate.end()
    await c.done
    const { entry } = c
    if (entry.usize > 0xFFFFFFFF || entry.csize > 0xFFFFFFFF || this.offset > 0xFFFFFFFF)
      throw new Error(t('Dados demais para um arquivo .xlsx (mais de 4 GB): exporte em CSV'))
    const d = Buffer.alloc(16)
    d.writeUInt32LE(0x08074b50, 0)
    d.writeUInt32LE(entry.crc >>> 0, 4)
    d.writeUInt32LE(entry.csize, 8)
    d.writeUInt32LE(entry.usize, 12)
    await this.raw(d)
    this.entries.push(entry)
  }

  async file(name: string, content: string) {
    await this.begin(name)
    await this.write(content)
    await this.end()
  }

  async close() {
    const start = this.offset
    for (const e of this.entries) {
      const h = Buffer.alloc(46)
      h.writeUInt32LE(0x02014b50, 0)
      h.writeUInt16LE(20, 4)
      h.writeUInt16LE(20, 6)
      h.writeUInt16LE(FLAGS, 8)
      h.writeUInt16LE(8, 10)
      h.writeUInt16LE(DOS_TIME, 12)
      h.writeUInt16LE(DOS_DATE, 14)
      h.writeUInt32LE(e.crc >>> 0, 16)
      h.writeUInt32LE(e.csize, 20)
      h.writeUInt32LE(e.usize, 24)
      h.writeUInt16LE(e.name.length, 28)
      h.writeUInt32LE(e.offset, 42)
      await this.raw(Buffer.concat([h, e.name]))
    }
    const size = this.offset - start
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(this.entries.length, 8)
    end.writeUInt16LE(this.entries.length, 10)
    end.writeUInt32LE(size, 12)
    end.writeUInt32LE(start, 16)
    await this.raw(end)
    this.out.end()
    if (!this.out.closed) await once(this.out, 'close')
    if (this.error) throw this.error
  }

  async abort(file: string) {
    this.current?.deflate.destroy()
    this.out.destroy()
    await fs.promises.rm(file, { force: true })
  }
}

// --- workbook -------------------------------------------------------------------

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

const STYLES = `${XML}<styleSheet xmlns="${NS}">
<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

// Width of a column, in characters, from the header and the first rows.
function widthOf(c: Cell, fallback: string): number {
  if (!c) return 0
  if (c.kind === 'n' && c.style === S_DATE) return 10
  if (c.kind === 'n' && c.style === S_DATETIME) return 19
  const s = c.kind === 's' ? c.v.split('\n')[0] : String(c.v ?? fallback)
  return s.length
}

export interface XlsxSheetResult { name: string, rows: number }

/**
 * Writes a workbook sheet by sheet:
 *   const x = new XlsxWriter(file)
 *   await x.sheet('customers', fields); await x.rows(batch.rows) …; (next sheet)
 *   await x.close()
 * A sheet that passes Excel's row limit carries on in a new sheet ("name (2)").
 */
export class XlsxWriter {
  private zip: ZipWriter
  private taken = new Set<string>()
  private sheets: XlsxSheetResult[] = []
  private open: { base: string, fields: string[], header: boolean, row: number, cols: number, widths: number[] | null, pending: unknown[][] } | null = null
  /** Text cells shortened to Excel's 32,767 characters. */
  readonly cut = { n: 0 }
  /** Columns past Excel's 16,384 that were left out. */
  droppedColumns = 0

  private file: string

  constructor(file: string) {
    this.file = file
    this.zip = new ZipWriter(file)
  }

  /** Starts a sheet; the column header is its first row unless header is false. */
  async sheet(name: string, fields: string[], header = true) {
    if (this.open) await this.endSheet()
    if (fields.length > MAX_COLS) this.droppedColumns = Math.max(this.droppedColumns, fields.length - MAX_COLS)
    this.open = { base: name, fields: fields.slice(0, MAX_COLS), header: header && fields.length > 0, row: 0, cols: Math.min(fields.length, MAX_COLS), widths: null, pending: [] }
    await this.startPart()
  }

  private async startPart() {
    const o = this.open!
    // A continuation gets the next free name: "orders (2)".
    const name = sheetName(o.base, this.taken)
    this.sheets.push({ name, rows: 0 })
    o.row = 0
    o.widths = null
    await this.zip.begin(`xl/worksheets/sheet${this.sheets.length}.xml`)
  }

  // The part before <sheetData> needs column widths: taken from the first rows.
  private async head(sample: unknown[][]) {
    const o = this.open!
    const widths = o.fields.map((f, i) => {
      let w = o.header ? f.length + 2 : 0
      for (const r of sample.slice(0, 100)) w = Math.max(w, widthOf(cellOf(r[i]), ''))
      return Math.min(Math.max(w + 1, 6), 60)
    })
    o.widths = widths
    const cols = widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : ''
    const pane = o.header ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' : ''
    await this.zip.write(`${XML}<worksheet xmlns="${NS}" xmlns:r="${REL}"><sheetViews><sheetView workbookViewId="0"${this.sheets.length === 1 ? ' tabSelected="1"' : ''}>${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>`)
    if (o.header) await this.line(o.fields.map((f) => ({ kind: 's', v: f.slice(0, MAX_TEXT), style: S_HEADER }) as Cell))
  }

  private async line(cells: Cell[]) {
    const o = this.open!
    const r = ++o.row
    let xml = `<row r="${r}">`
    for (let i = 0; i < cells.length; i++) xml += cellXml(colName(i) + r, cells[i])
    await this.zip.write(xml + '</row>')
  }

  async rows(rows: unknown[][]) {
    const o = this.open!
    if (!o.widths) await this.head(rows)
    let xml = ''
    for (const row of rows) {
      if (o.row >= MAX_ROWS) {
        if (xml) await this.zip.write(xml)
        xml = ''
        await this.endPart()
        await this.startPart()
        await this.head([row])
      }
      const r = ++o.row
      xml += `<row r="${r}">`
      for (let i = 0; i < o.cols; i++) xml += cellXml(colName(i) + r, cellOf(row[i], this.cut))
      xml += '</row>'
      if (xml.length > 1 << 16) {
        await this.zip.write(xml)
        xml = ''
      }
    }
    if (xml) await this.zip.write(xml)
  }

  private async endPart() {
    const o = this.open!
    if (!o.widths) await this.head([])
    const last = this.sheets.at(-1)!
    last.rows = o.row - (o.header ? 1 : 0)
    const filter = o.header && o.cols ? `<autoFilter ref="A1:${colName(o.cols - 1)}${Math.max(o.row, 1)}"/>` : ''
    await this.zip.write(`</sheetData>${filter}<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`)
    await this.zip.end()
  }

  async endSheet() {
    if (!this.open) return
    await this.endPart()
    this.open = null
  }

  async close(): Promise<XlsxSheetResult[]> {
    await this.endSheet()
    if (!this.sheets.length) {
      await this.sheet('Sheet1', [], false)
      await this.endSheet()
    }
    const n = this.sheets.length
    const idx = Array.from({ length: n }, (_, i) => i + 1)
    await this.zip.file('[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${idx.map((i) => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`)
    await this.zip.file('_rels/.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="${REL}/extended-properties" Target="docProps/app.xml"/></Relationships>`)
    await this.zip.file('docProps/app.xml', `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Graphite</Application></Properties>`)
    await this.zip.file('xl/workbook.xml', `${XML}<workbook xmlns="${NS}" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets>${this.sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`)
    await this.zip.file('xl/_rels/workbook.xml.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${idx.map((i) => `<Relationship Id="rId${i}" Type="${REL}/worksheet" Target="worksheets/sheet${i}.xml"/>`).join('')}<Relationship Id="rId${n + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`)
    await this.zip.file('xl/styles.xml', STYLES)
    await this.zip.close()
    return this.sheets
  }

  async abort() {
    await this.zip.abort(this.file)
  }
}
