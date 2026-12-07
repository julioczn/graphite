// Test data: fill a table with plausible rows. Each column gets a generator,
// suggested from its name and type (email, city, price…) and editable in the
// dialog; foreign keys pick existing values from the referenced table, keys
// and unique columns stay unique.
//
// plan(d, table, schema)          -> { columns: [{ name, type, nullable, primary, unique, references, gen }], sample }
// generate(d, args, job)          args: { table, schema, count, nullRate, columns: [{ name, gen: Spec }] }
// Spec = { kind, min?, max?, values?, value?, decimals? }
import crypto from 'node:crypto'
import { rowsOf } from './sql.cts'
import { writer, inTransaction } from './writer.cts'
import { canonicalType } from '../../shared/ddl.mts'
import { t } from '../../shared/i18n.mts'
import type { Driver } from '../drivers/types.cts'
import type { Job } from './jobs.cts'

/** How to generate one column's values. */
export interface GenSpec {
  kind: string
  min?: number
  max?: number
  values?: string[]
  value?: unknown
  decimals?: number
}

/** A column of the target table, as the dialog shows it. */
export interface MockColumn {
  name: string
  type: string
  nullable: boolean
  primary: boolean
  auto: boolean
  unique: boolean | undefined
  references: string | null
  refSchema: string | null
  size: number | undefined
  gen?: GenSpec
}

/** Generator state for one column: fk values to pick from, sequence start, max length, uniqueness. */
export interface GenContext {
  fk?: unknown[]
  start?: number
  size?: number
  unique?: boolean
}

export interface ColumnSpec {
  name: string
  gen: GenSpec
}

export interface MockArgs {
  table: string
  schema?: string | null
  count?: number | string
  nullRate?: number
  atomic?: boolean
  columns: ColumnSpec[]
}

export interface MockSample {
  fields: string[]
  rows: unknown[][]
  error?: string
}

const FIRST = ['Ana', 'Bruno', 'Carla', 'Diego', 'Eduarda', 'Felipe', 'Gabriela', 'Henrique', 'Isabela', 'João', 'Larissa', 'Marcos', 'Natália', 'Otávio', 'Paula', 'Rafael', 'Sofia', 'Thiago', 'Valentina', 'William', 'Alice', 'Lucas', 'Mariana', 'Pedro', 'Julia', 'Gustavo', 'Beatriz', 'Mateus', 'Laura', 'Daniel', 'Emma', 'Liam', 'Olivia', 'Noah', 'Mia', 'Ethan']
const LAST = ['Silva', 'Santos', 'Oliveira', 'Souza', 'Rodrigues', 'Ferreira', 'Alves', 'Pereira', 'Lima', 'Gomes', 'Costa', 'Ribeiro', 'Martins', 'Carvalho', 'Almeida', 'Lopes', 'Soares', 'Fernandes', 'Vieira', 'Barbosa', 'Smith', 'Johnson', 'Brown', 'Garcia', 'Miller', 'Davis', 'Martinez', 'Lopez']
const CITIES = ['São Paulo', 'Rio de Janeiro', 'Belo Horizonte', 'Curitiba', 'Porto Alegre', 'Salvador', 'Recife', 'Fortaleza', 'Brasília', 'Florianópolis', 'Manaus', 'Goiânia', 'Campinas', 'Lisboa', 'Porto', 'Buenos Aires', 'Madrid', 'New York', 'London', 'Berlin']
const STATES = ['SP', 'RJ', 'MG', 'PR', 'RS', 'BA', 'PE', 'CE', 'DF', 'SC', 'AM', 'GO']
const COUNTRIES = ['Brasil', 'Portugal', 'Argentina', 'Chile', 'Uruguai', 'México', 'España', 'United States', 'Canada', 'Germany']
const STREETS = ['Rua das Flores', 'Avenida Paulista', 'Rua XV de Novembro', 'Avenida Brasil', 'Rua Augusta', 'Rua da Consolação', 'Avenida Atlântica', 'Rua Oscar Freire', 'Main Street', 'Oak Avenue']
const COMPANIES = ['Acme', 'Globex', 'Initech', 'Umbrella', 'Stark', 'Wayne', 'Hooli', 'Vandelay', 'Soylent', 'Tyrell', 'Cyberdyne', 'Wonka']
const SUFFIX = ['Ltda', 'S.A.', 'Tecnologia', 'Comércio', 'Serviços', 'Inc', 'Group']
const DOMAINS = ['example.com', 'example.org', 'mail.test', 'empresa.test']
const WORDS = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat'.split(' ')
const STATUS = ['ativo', 'inativo', 'pendente', 'cancelado', 'concluído']

const isArray = (type: unknown): boolean => /\[\]$/.test(String(type || ''))
const rand = (n: number): number => Math.floor(Math.random() * n)
const pick = <T,>(a: readonly T[]): T => a[rand(a.length)]
const between = (a: number, b: number): number => a + Math.random() * (b - a)
const slug = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '.')
const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
const lorem = (n: number): string => Array.from({ length: n }, () => pick(WORDS)).join(' ')
const sentence = (n = 6 + rand(8)): string => {
  const s = lorem(n)
  return s[0].toUpperCase() + s.slice(1) + '.'
}

// Kind from a column's name (its words: customer_id → customer, id), then its type.
const BY_NAME: [RegExp, string][] = [
  [/^e?-?mail$/, 'email'],
  [/^(firstname|givenname|primeironome)$/, 'firstName'],
  [/^(lastname|surname|sobrenome|familyname)$/, 'lastName'],
  [/^(name|fullname|nome|cliente|contato|contact|customer)$/, 'fullName'],
  [/^(phone|telefone|celular|mobile|fone|whatsapp|tel)$/, 'phone'],
  [/^(city|cidade|municipio)$/, 'city'],
  [/^(state|uf|estado|province)$/, 'state'],
  [/^(country|pais|país)$/, 'country'],
  [/^(zip|cep|postal|zipcode|postcode)$/, 'zip'],
  [/^(address|endereco|endereço|street|rua|logradouro)$/, 'address'],
  [/^(company|empresa|fornecedor|supplier|vendor)$/, 'company'],
  [/^(url|site|website|link|homepage)$/, 'url'],
  [/^(username|login|apelido|nickname|handle|user)$/, 'username'],
  [/^(password|senha|hash|token|secret)$/, 'hash'],
  [/^(description|descricao|descrição|obs|observacao|observação|notes?|comment|comentario|bio|resumo|summary)$/, 'paragraph'],
  [/^(title|titulo|título|subject|assunto)$/, 'sentence'],
  [/^(price|preco|preço|valor|amount|total|subtotal|cost|custo|salary|salario|balance|saldo)$/, 'money'],
  [/^(qty|quantity|quantidade|qtd|qtde|stock|estoque|count)$/, 'qty'],
  [/^(status|situacao|situação)$/, 'status'],
  [/^cpf$/, 'cpf'],
  [/^(color|cor)$/, 'color'],
]
const words = (name: unknown): string[] => String(name).split(/[^\p{L}\p{N}]+|(?<=\p{Ll})(?=\p{Lu})/u).filter(Boolean).map((w) => w.toLowerCase())

function suggest(col: { name: string; type: string; auto?: boolean; references?: string | null; primary?: boolean }, unique?: boolean): GenSpec {
  if (col.auto) return { kind: 'skip' }
  if (col.references) return { kind: 'fk' }
  const c = canonicalType(col.type)
  if (col.primary && ['int', 'bigint', 'smallint'].includes(c.kind)) return { kind: 'sequence' }
  if (c.kind === 'uuid') return { kind: 'uuid' }
  if (isArray(col.type)) return { kind: canonicalType(col.type.replace(/\[\]$/, '')).kind === 'int' ? 'int' : 'word' }
  const text = ['varchar', 'text', 'char'].includes(c.kind)
  const ws = words(col.name)
  // The last word says what it is (customer_name → name); a lone "id" says nothing.
  const head = ws.at(-1) === 'id' ? null : ws.at(-1)
  for (const [re, kind] of BY_NAME) {
    if (!head || !(re.test(head) || (ws.length > 1 && re.test(ws.join(''))))) continue
    if (['money', 'qty'].includes(kind) && text) continue
    if (!['money', 'qty'].includes(kind) && !text) continue
    return kind === 'money' ? { kind: 'decimal', min: 1, max: 1000, decimals: c.scale ?? 2 } : kind === 'qty' ? { kind: 'int', min: 1, max: 100 } : { kind }
  }
  switch (c.kind) {
    case 'smallint': return { kind: 'int', min: 0, max: 1000 }
    case 'int':
    case 'bigint': return unique ? { kind: 'sequence' } : { kind: 'int', min: 1, max: 100000 }
    case 'decimal': return { kind: 'decimal', min: 0, max: 1000, decimals: c.scale ?? 2 }
    case 'float': return { kind: 'decimal', min: 0, max: 1000, decimals: 4 }
    case 'bool': return { kind: 'bool' }
    case 'date': return { kind: 'date' }
    case 'timestamp':
    case 'timestamptz': return { kind: 'timestamp' }
    case 'time': return { kind: 'time' }
    case 'json': return { kind: 'json' }
    case 'binary': return { kind: 'bytes' }
    case 'char': return { kind: 'chars' }
  }
  return { kind: c.size && c.size < 30 ? 'word' : 'sentence' }
}

// A value generator for one column. ctx: { fk: values[], start, size, unique }
function makeGen(spec: GenSpec, ctx: GenContext): () => unknown {
  const max = ctx.size || 0
  const fit = (s: string) => (max && s.length > max ? s.slice(0, max) : s)
  let seq = ctx.start || 1
  let n = 0
  const uniq = (s: string) => (ctx.unique ? fit(`${s}${++n}`) : fit(s))
  const days = (spec.max ?? 0) - (spec.min ?? -1095)
  const dayOffset = () => (spec.min ?? -1095) + rand(Math.max(days, 1))
  const dt = () => new Date(Date.now() + dayOffset() * 86400000 + rand(86400000))
  const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const G: Record<string, () => unknown> = {
    skip: () => undefined,
    null: () => null,
    fixed: () => spec.value ?? null,
    list: () => pick(spec.values?.length ? spec.values : ['a', 'b', 'c']),
    fk: () => (ctx.fk?.length ? pick(ctx.fk) : null),
    sequence: () => seq++,
    int: () => Math.floor(between(spec.min ?? 0, (spec.max ?? 1000) + 1)),
    decimal: () => between(spec.min ?? 0, spec.max ?? 1000).toFixed(spec.decimals ?? 2),
    bool: () => Math.random() < 0.5,
    date: () => iso(dt()),
    timestamp: () => { const d = dt(); return `${iso(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` },
    time: () => `${pad(rand(24))}:${pad(rand(60))}:${pad(rand(60))}`,
    uuid: () => crypto.randomUUID(),
    email: () => { const f = pick(FIRST); const l = pick(LAST); return fit(`${slug(f)}.${slug(l)}${ctx.unique ? ++n : rand(100)}@${pick(DOMAINS)}`) },
    firstName: () => uniq(pick(FIRST)),
    lastName: () => uniq(pick(LAST)),
    fullName: () => uniq(`${pick(FIRST)} ${pick(LAST)}`),
    phone: () => fit(`+55 ${10 + rand(89)} 9${1000 + rand(8999)}-${1000 + rand(8999)}`),
    city: () => uniq(pick(CITIES)),
    state: () => fit(pick(STATES)),
    country: () => uniq(pick(COUNTRIES)),
    zip: () => fit(`${10000 + rand(89999)}-${pad(rand(999), 3)}`),
    address: () => uniq(`${pick(STREETS)}, ${1 + rand(2500)}`),
    company: () => uniq(`${pick(COMPANIES)} ${pick(SUFFIX)}`),
    url: () => fit(`https://${slug(pick(COMPANIES))}${ctx.unique ? ++n : ''}.example.com/${pick(WORDS)}`),
    username: () => fit(`${slug(pick(FIRST))}${ctx.unique ? ++n : rand(1000)}`),
    hash: () => fit(crypto.randomBytes(32).toString('hex')),
    word: () => uniq(pick(WORDS)),
    sentence: () => uniq(sentence()),
    paragraph: () => uniq(Array.from({ length: 2 + rand(3) }, () => sentence()).join(' ')),
    status: () => fit(pick(spec.values?.length ? spec.values : STATUS)),
    cpf: () => uniq(`${pad(rand(1000), 3)}.${pad(rand(1000), 3)}.${pad(rand(1000), 3)}-${pad(rand(100))}`),
    color: () => fit(pick(['vermelho', 'azul', 'verde', 'preto', 'branco', 'amarelo'])),
    json: () => JSON.stringify({ id: rand(1000), tag: pick(WORDS), ok: Math.random() < 0.5 }),
    bytes: () => crypto.randomBytes(16),
    chars: () => fit(Array.from({ length: max || 1 }, () => String.fromCharCode(65 + rand(26))).join('')),
  }
  return G[spec.kind] || G.sentence
}

async function columnsOf(d: Driver, table: string, schema?: string | null): Promise<MockColumn[]> {
  const cols = await d.listColumns(table, schema ?? undefined)
  const idx = await d.listIndexes(table, schema ?? undefined).catch(() => [])
  const uniqueCols = new Set(idx.filter((i) => (i.unique || i.primary) && i.columns.length === 1).map((i) => i.columns[0]))
  return cols.map((c) => ({
    name: c.name, type: c.type, nullable: !!c.nullable, primary: !!c.primary, auto: !!c.auto,
    unique: uniqueCols.has(c.name) || (c.primary && cols.filter((x) => x.primary).length === 1),
    references: c.references || null, refSchema: c.refSchema || null,
    size: canonicalType(c.type).size,
  }))
}

// Values of a referenced column (a sample is enough to pick from).
async function fkValues(d: Driver, col: { references?: string | null; refSchema?: string | null }, schema?: string | null): Promise<unknown[]> {
  const m = /^(.+)\((.+)\)$/.exec(col.references || '')
  if (!m) return []
  const sql = `select distinct ${d.quote(m[2])} from ${d.qualified(m[1], col.refSchema ?? schema)} where ${d.quote(m[2])} is not null`
  const limited = d.firstRows ? null : `${sql} limit 5000`
  const r = limited ? await d.execute(limited, [], { raw: true }) : await d.firstRows!(sql, 5000)
  return r.rows.map((x: unknown[]) => x[0])
}

async function startOf(d: Driver, table: string, schema: string | null | undefined, col: string): Promise<number> {
  const r = await rowsOf(d, `select max(${d.quote(col)}) as m from ${d.qualified(table, schema)}`).catch(() => [])
  return (Number(r[0]?.m) || 0) + 1
}

async function plan(d: Driver, table: string, schema?: string | null): Promise<{ columns: MockColumn[]; sample: MockSample }> {
  const cols = await columnsOf(d, table, schema)
  for (const c of cols) c.gen = suggest(c, c.unique)
  const specs = cols.map((c) => ({ name: c.name, gen: c.gen! }))
  const sample: MockSample = await sampleRows(d, { table, schema, columns: specs }, cols).catch((e) => ({ fields: [], rows: [], error: e.message }))
  return { columns: cols, sample }
}

// One generator per column; they keep their state (sequences, unique
// counters) across batches.
async function buildGens(d: Driver, args: MockArgs, specs: ColumnSpec[], cols: MockColumn[]): Promise<(() => unknown)[]> {
  const nullRate = args.nullRate ?? 0.05
  const out: (() => unknown)[] = []
  for (const s of specs) {
    const col: Partial<MockColumn> = cols.find((c) => c.name === s.name) || {}
    const ctx: GenContext = { size: col.size, unique: col.unique }
    if (s.gen.kind === 'fk') {
      ctx.fk = await fkValues(d, col, args.schema).catch(() => [])
      if (!ctx.fk.length && !col.nullable) throw new Error(t('{column} referencia {target}, que está vazia: gere dados lá primeiro', { column: col.name, target: col.references }))
    }
    if (s.gen.kind === 'sequence') ctx.start = await startOf(d, args.table, args.schema, s.name)
    const one = makeGen(s.gen, ctx)
    // Array columns (text[], integer[]…) get one to three values.
    const g = isArray(col.type) && !['null', 'skip', 'fixed'].includes(s.gen.kind) ? () => Array.from({ length: 1 + rand(3) }, one) : one
    const nullable = col.nullable && !col.primary && !col.unique && !['fixed', 'null', 'sequence'].includes(s.gen.kind)
    out.push(() => (nullable && Math.random() < nullRate ? null : g()))
  }
  return out
}

async function sampleRows(d: Driver, args: MockArgs, cols?: MockColumn[]): Promise<MockSample> {
  cols ||= await columnsOf(d, args.table, args.schema)
  const specs = args.columns.filter((s) => s.gen && s.gen.kind !== 'skip')
  const gens = await buildGens(d, args, specs, cols)
  const show = (v: unknown) => (v instanceof Uint8Array ? `\\x${Buffer.from(v).toString('hex')}` : v)
  return { fields: specs.map((s) => s.name), rows: Array.from({ length: 8 }, () => gens.map((g) => show(g()))) }
}

async function generate(d: Driver, args: MockArgs, job: Job): Promise<{ rows: number; table: string }> {
  const count = Math.max(1, Math.min(10_000_000, Math.floor(Number(args.count) || 0)))
  const cols = await columnsOf(d, args.table, args.schema)
  const specs = args.columns.filter((s) => s.gen && s.gen.kind !== 'skip')
  if (!specs.length) throw new Error(t('Nenhuma coluna para gerar'))
  job.plan([args.table], { [args.table]: count })
  job.table(args.table)
  const w = writer(d, { table: args.table, schema: args.schema, columns: specs.map((s) => s.name) })
  const gens = await buildGens(d, args, specs, cols)
  await inTransaction(d, args.atomic !== false, async () => {
    for (let done = 0; done < count; ) {
      job.check()
      const n = Math.min(1000, count - done)
      await w.write(Array.from({ length: n }, () => gens.map((g) => g())))
      done += n
      job.rows(n)
    }
  })
  return { rows: count, table: args.table }
}

// Sample rows for the dialog's preview with the user's choices.
const preview = (d: Driver, args: MockArgs): Promise<MockSample> => sampleRows(d, args)

export { plan, preview, generate, suggest, makeGen }
