// Editor tools that work on SQL text: formatting (sql-formatter), lint
// warnings shown in the editor, and finding every use of an identifier for
// "rename symbol". All of them skip strings and comments.
import { format } from 'sql-formatter'
import type { KeywordCase, SqlLanguage } from 'sql-formatter'
import type { Diagnostic } from '@codemirror/lint'
import { splitStatements, commandOf } from '../../shared/sql.mts'
import { t } from './i18n'

const FORMATTER: Record<string, SqlLanguage> = {
  postgres: 'postgresql', mysql: 'mysql', sqlite: 'sqlite', mssql: 'tsql', oracle: 'plsql', clickhouse: 'clickhouse',
  duckdb: 'duckdb', trino: 'trino', snowflake: 'snowflake', bigquery: 'bigquery', firebird: 'sql', cql: 'sql',
}

// Format a script statement by statement, so one the formatter doesn't
// understand (PL/SQL blocks, engine extensions) stays as written.
export function formatSql(text: string, dialect: string | null | undefined, { keywordCase = 'preserve', indent = 2 }: { keywordCase?: KeywordCase; indent?: number } = {}) {
  const language = FORMATTER[dialect as string] || 'sql' // (no dialect: no entry)
  const parts = splitStatements(text, dialect)
  if (!parts.length) return { text, failed: 0 }
  const sep = dialect === 'mssql' && /^\s*go\s*$/im.test(text) ? '\nGO\n\n' : dialect === 'oracle' && /^\s*\/\s*$/m.test(text) ? '\n/\n\n' : ';\n\n'
  let failed = 0
  const out = parts.map((p) => {
    const body = p.text.replace(/;\s*$/, '')
    try {
      return format(body, { language, keywordCase, tabWidth: indent, linesBetweenQueries: 1, paramTypes: dialect === 'clickhouse' ? { custom: [{ regex: String.raw`\{[^{}]+\}` }] } : undefined })
    } catch {
      failed++
      return body.trim()
    }
  })
  return { text: out.join(sep).trimEnd() + (sep.startsWith(';') ? ';\n' : '\n'), failed }
}

// The script with strings, quoted identifiers and comments blanked (same
// length, so positions still match the original).
export function mask(sql: string) {
  let out = ''
  let i = 0
  const n = sql.length
  const blank = (s: string) => s.replace(/[^\n]/g, ' ')
  while (i < n) {
    const c = sql[i]
    const next = sql[i + 1]
    if (c === '-' && next === '-') {
      const end = sql.indexOf('\n', i)
      const j = end === -1 ? n : end
      out += blank(sql.slice(i, j))
      i = j
    } else if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2)
      const j = end === -1 ? n : end + 2
      out += blank(sql.slice(i, j))
      i = j
    } else if (c === "'") {
      let j = i + 1
      while (j < n && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1
      out += "'" + blank(sql.slice(i + 1, j)) + (j < n ? "'" : '')
      i = j + 1
    } else if (c === '$' && /^\$[A-Za-z_]*\$/.test(sql.slice(i, i + 40))) {
      // Dollar-quoted bodies (functions) are code: keep them.
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))![0]
      out += tag
      i += tag.length
    } else {
      out += c
      i++
    }
  }
  return out
}

// --- lint ------------------------------------------------------------------------------
const TABLE_AFTER = /\b(from|join|update|into)\s+((?:[A-Za-z_][\w$]*|"[^"]+"|`[^`]+`|\[[^\]]+\])(?:\s*\.\s*(?:[A-Za-z_][\w$]*|"[^"]+"|`[^`]+`|\[[^\]]+\]))*)/gi
const unquote = (s: string) => s.replace(/^["`[]|["`\]]$/g, '')

// Diagnostics for CodeMirror's linter: [{ from, to, severity, message }].
// schemaMap (table -> columns) enables "unknown table"; empty map skips it.
export function lintSql(text: string, dialect: string | null | undefined, schemaMap: Record<string, unknown> | null = {}) {
  const out: Diagnostic[] = []
  if (!text.trim() || dialect === 'redis') return out
  const masked = mask(text)
  const known = new Set(Object.keys(schemaMap || {}).map((k) => k.toLowerCase()))
  const knownBare = new Set([...known].map((k) => k.split('.').pop()))
  for (const st of splitStatements(masked, dialect)) {
    const body = masked.slice(st.start, st.end)
    const base = st.start
    const lead = body.search(/\S/)
    const cmd = commandOf(body)
    const at = (re: string, flags = 'gi') => [...body.matchAll(new RegExp(re, flags))]
    const head = { from: base + lead, to: base + lead + cmd.length }

    // Whole-table writes.
    if ((cmd === 'UPDATE' || cmd === 'DELETE') && !/\bwhere\b/i.test(body) && !/\bcurrent\s+of\b/i.test(body))
      out.push({ ...head, severity: 'warning', message: cmd === 'UPDATE' ? t('UPDATE sem WHERE altera todas as linhas da tabela') : t('DELETE sem WHERE apaga todas as linhas da tabela') })

    // x = NULL is never true.
    for (const m of at(String.raw`(!=|<>|=)\s*null\b`)) {
      // SET col = NULL in an UPDATE is an assignment.
      const before = body.slice(0, m.index)
      if (m[1] === '=' && cmd === 'UPDATE' && !/\bwhere\b/i.test(before)) continue
      if (m[1] === '=' && /\bset\s+[^;]*$/i.test(before) && !/\bwhere\b/i.test(before.slice(before.search(/\bset\b/i)))) continue
      out.push({ from: base + m.index, to: base + m.index + m[0].length, severity: 'warning', message: m[1] === '=' ? t('= NULL nunca é verdadeiro: use IS NULL') : t('<> NULL nunca é verdadeiro: use IS NOT NULL') })
    }

    // SELECT * (in the outer query, not count(*)).
    for (const m of at(String.raw`\bselect\s+(distinct\s+)?\*`)) {
      const star = m.index + m[0].length - 1
      out.push({ from: base + star, to: base + star + 1, severity: 'info', message: t('SELECT * traz colunas que talvez não precise e quebra se a tabela mudar') })
      break
    }

    // JOIN without ON / USING: a cross product.
    for (const m of at(String.raw`\b(inner\s+|left\s+(outer\s+)?|right\s+(outer\s+)?|full\s+(outer\s+)?)?join\s+[^\s(]+(\s+(as\s+)?\w+)?`)) {
      if (/\b(cross|natural)\s+$/i.test(body.slice(0, m.index))) continue
      let rest = body.slice(m.index + m[0].length)
      // A function or subquery as the joined table: skip its parentheses.
      if (/^\s*\(/.test(rest)) {
        let depth = 0
        let i = rest.indexOf('(')
        for (; i < rest.length; i++) {
          if (rest[i] === '(') depth++
          else if (rest[i] === ')' && --depth === 0) break
        }
        rest = rest.slice(i + 1)
      }
      const next = rest.search(/\b(join|where|group|order|limit|having|union|window|left|right|inner|full|cross|natural)\b|\)|$/i)
      if (!/\b(on|using)\b/i.test(rest.slice(0, next < 0 ? undefined : next)))
        out.push({ from: base + m.index, to: base + m.index + m[0].length, severity: 'warning', message: t('JOIN sem ON: cruza todas as linhas das duas tabelas') })
    }

    // Tables that don't exist in this database (only for DML / queries).
    if (known.size && ['SELECT', 'WITH', 'UPDATE', 'DELETE', 'INSERT'].includes(cmd)) {
      const ctes = new Set(at(String.raw`(?:\bwith\s+(?:recursive\s+)?|,\s*)([A-Za-z_][\w$]*)\s*(\([^)]*\)\s*)?as\s*(not\s+)?(materialized\s+)?\(`).map((m) => m[1].toLowerCase()))
      for (const m of body.matchAll(TABLE_AFTER)) {
        const name = m[2]
        const after = body.slice(m.index + m[0].length)
        if (/^\s*\(/.test(after)) continue // a function: generate_series(…), unnest(…)
        const parts = name.split(/\s*\.\s*/).map(unquote)
        const full = parts.join('.').toLowerCase()
        const bare = parts.at(-1)!.toLowerCase()
        if (ctes.has(bare) || known.has(full) || (parts.length === 1 && knownBare.has(bare))) continue
        if (parts.length > 1 && (knownBare.has(bare) || parts.length > 2)) continue // other schema / database: not mapped
        if (/^(dual|lateral|unnest|values|select|only)$/i.test(bare)) continue
        const from = base + m.index + m[0].length - name.length
        out.push({ from, to: from + name.length, severity: 'error', message: t('Tabela {name} não encontrada neste banco', { name: parts.join('.') }) })
      }
    }
  }
  return out
}

// --- rename symbol -----------------------------------------------------------------------
const WORD = /[A-Za-z_À-ɏ][\w$À-ɏ]*/y

// The identifier at `pos` and every occurrence of it in the script (outside
// strings and comments): [{ from, to }], or null when pos isn't on one.
// Unquoted names match case-insensitively; "Quoted" ones exactly.
export function occurrences(text: string, pos: number) {
  const masked = mask(text)
  const isWord = (ch: string | undefined) => ch && /[\w$À-ɏ]/.test(ch)
  let from = pos
  while (from > 0 && isWord(masked[from - 1])) from--
  let to = pos
  while (to < masked.length && isWord(masked[to])) to++
  let quoted = false
  // Inside "quoted" / `quoted` / [quoted] identifiers: mask() keeps them.
  if (from === to || /\d/.test(masked[from])) {
    const q = /("[^"\n]+"|`[^`\n]+`|\[[^\]\n]+\])/g
    let m: RegExpExecArray | null
    while ((m = q.exec(masked))) if (pos >= m.index && pos <= m.index + m[0].length) { from = m.index; to = m.index + m[0].length; quoted = true; break }
    if (!quoted) return null
  }
  // Unquoted names fold to lower case; "foo" and foo are the same name, "Foo" isn't.
  const key = (v: string, isQ: boolean) => (isQ ? v.slice(1, -1) : v.toLowerCase())
  const target = key(masked.slice(from, to), quoted)
  const out: { from: number; to: number }[] = []
  const re = /("[^"\n]+"|`[^`\n]+`|\[[^\]\n]+\])|[A-Za-z_\u00C0-\u024F][\w$\u00C0-\u024F]*/g
  let m: RegExpExecArray | null
  while ((m = re.exec(masked))) if (key(m[0], !!m[1]) === target) out.push({ from: m.index, to: m.index + m[0].length })
  return out.length ? out : null
}

// UPDATE / DELETE statements with no WHERE: asked about before running.
export function unsafeWrites(text: string, dialect: string | null | undefined) {
  const masked = mask(text)
  return splitStatements(masked, dialect)
    .filter((st) => ['UPDATE', 'DELETE'].includes(commandOf(st.text)) && !/\bwhere\b|\bcurrent\s+of\b/i.test(st.text))
    .map((st) => text.slice(st.start, st.end).trim())
}

// Line diff (LCS) between two texts: [{ op: '=' | '+' | '-', text }].
export type DiffLine = { op: '=' | '+' | '-'; text: string }

export function lineDiff(a: string, b: string): DiffLine[] {
  const x = a.split('\n')
  const y = b.split('\n')
  // Very long scripts: compare without the DP table (just show both).
  if (x.length * y.length > 4_000_000) return [...x.map((text) => ({ op: '-' as const, text })), ...y.map((text) => ({ op: '+' as const, text }))]
  const n = x.length
  const m = y.length
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (x[i] === y[j]) out.push({ op: '=', text: x[i++] }), j++
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ op: '-', text: x[i++] })
    else out.push({ op: '+', text: y[j++] })
  }
  while (i < n) out.push({ op: '-', text: x[i++] })
  while (j < m) out.push({ op: '+', text: y[j++] })
  return out
}
