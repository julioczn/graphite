<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import type { PropType } from 'vue'
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
  drawSelection, placeholder, Decoration, ViewPlugin,
} from '@codemirror/view'
import type { Command, DecorationSet, KeyBinding, ViewUpdate } from '@codemirror/view'
import { EditorState, EditorSelection, Compartment, Prec, RangeSetBuilder } from '@codemirror/state'
import type { Extension } from '@codemirror/state'
import { linter, lintGutter } from '@codemirror/lint'
import {
  defaultKeymap, history, historyKeymap, indentWithTab, toggleComment, lineComment, lineUncomment, deleteLine,
  moveLineUp, moveLineDown, copyLineUp, copyLineDown, redo, selectParentSyntax,
} from '@codemirror/commands'
import { sql, schemaCompletionSource, PostgreSQL, MySQL, SQLite, MSSQL, PLSQL } from '@codemirror/lang-sql'
import type { SQLDialect } from '@codemirror/lang-sql'
import { syntaxHighlighting, syntaxTree, HighlightStyle, bracketMatching, indentOnInput } from '@codemirror/language'
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap, insertBracket, snippet, snippetCompletion } from '@codemirror/autocomplete'
import type { CompletionContext } from '@codemirror/autocomplete'
import { searchKeymap, highlightSelectionMatches, openSearchPanel, findNext, selectNextOccurrence } from '@codemirror/search'
import { tags } from '@lezer/highlight'
import { splitStatements } from '../../shared/sql.mts'
import { isMac } from '../lib/keys'
import { ACTIONS, actionIds, bindings, currentAction, keyHint } from '../lib/keymaps'
import type { ActionId } from '../lib/keymaps'
import { snippetsFor, plain } from '../lib/snippets'
import { withTableAliases } from '../lib/sqlAlias'
import { activeWorkspace } from '../lib/workspaces'
import { t, i18n } from '../lib/i18n'
import { lintSql, formatSql, occurrences } from '../lib/sqlTools'
import { editorPrefs } from '../lib/editorPrefs'
import type { SchemaMap } from '../lib/store'

const props = defineProps({
  modelValue: String,
  dialect: String,
  schema: Object as PropType<SchemaMap>,
  readOnly: Boolean,
})
const emit = defineEmits<{ 'update:modelValue': [value: string]; run: []; runCurrent: []; runHere: []; save: []; explain: [] }>()

const host = ref<HTMLElement | null>(null)
let view: EditorView | undefined
const langConf = new Compartment()
const placeholderConf = new Compartment()
const vimConf = new Compartment()
const lintConf = new Compartment()
const highlightConf = new Compartment()
const mainKeysConf = new Compartment()
const profileKeysConf = new Compartment()

// Lint hints (lib/sqlTools.js): whole-table writes, = NULL, unknown tables…
function lintExt(): Extension {
  if (!editorPrefs.lint || props.readOnly) return []
  return [
    linter((v) => lintSql(v.state.doc.toString(), props.dialect, props.schema), { delay: 600 }),
    lintGutter(),
  ]
}

// Vim bindings load on demand (the package is only needed when turned on).
let vimMod: typeof import('@replit/codemirror-vim') | null = null
async function vimExt(): Promise<Extension> {
  if (!editorPrefs.vim) return []
  vimMod ||= await import('@replit/codemirror-vim')
  return vimMod.vim({ status: true })
}

// F2: select every use of the identifier under the cursor (outside strings
// and comments); typing then renames them all at once.
function renameSymbol(v: EditorView) {
  const doc = v.state.doc.toString()
  const head = v.state.selection.main.head
  const found = occurrences(doc, head)
  if (!found) return false
  const main = Math.max(0, found.findIndex((o) => head >= o.from && head <= o.to))
  v.dispatch({ selection: EditorSelection.create(found.map((o) => EditorSelection.range(o.from, o.to)), main), scrollIntoView: true })
  return true
}

// Format the selection, or the whole script.
function formatDoc() {
  if (!view) return null
  const sel = view.state.selection.main
  const from = sel.empty ? 0 : sel.from
  const to = sel.empty ? view.state.doc.length : sel.to
  const r = formatSql(view.state.sliceDoc(from, to), props.dialect)
  view.dispatch({ changes: { from, to, insert: r.text }, selection: { anchor: from + r.text.length } })
  return r
}

// To the start of the next statement, or of this one and then the previous.
function goToStatement(v: EditorView, dir: 1 | -1) {
  const doc = v.state.doc.toString()
  const head = v.state.selection.main.head
  const starts = splitStatements(doc, props.dialect).map((p) => p.start + Math.max(0, doc.slice(p.start, p.end).search(/\S/)))
  const pos = dir > 0 ? starts.find((s) => s > head) : starts.findLast((s) => s < head)
  if (pos !== undefined) v.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
  return true
}

// Option types a character on the Mac (US layout), and CodeMirror sees that one.
const OPTION_CHARS: Record<string, string> = { 'Alt-x': 'Alt-≈', 'Shift-Alt-t': 'Shift-Alt-ˇ' }
const bind = (keys: string[], run: Command): KeyBinding[] =>
  keys.flatMap((k) => (isMac && OPTION_CHARS[k] ? [k, OPTION_CHARS[k]] : [k])).map((key) => ({ key, run }))

const MAIN: { [A in ActionId]?: Command } = {
  run: () => (emit('run'), true),
  runCurrent: () => (emit('runCurrent'), true),
  runHere: () => (emit('runHere'), true),
  save: () => (emit('save'), true),
  rename: renameSymbol,
  format: () => (formatDoc(), true),
  explain: () => (emit('explain'), true),
}
const mainKeys = () => Prec.highest(keymap.of(
  Object.entries(MAIN).flatMap(([a, run]) => bind(bindings.value[a as ActionId].shown, run)),
))

// Only what the shortcut profile moves: the rest is in CodeMirror's keymaps.
// After Vim, which keeps its own keys.
const MOVED: { [A in ActionId]?: Command } = {
  comment: toggleComment,
  commentLines: lineComment,
  uncommentLines: lineUncomment,
  find: openSearchPanel,
  findNext,
  nextOccurrence: selectNextOccurrence,
  moveLineUp,
  moveLineDown,
  duplicateLineUp: copyLineUp,
  duplicateLineDown: copyLineDown,
  redo,
  deleteLine,
  expandSelection: selectParentSyntax,
  prevStatement: (v) => goToStatement(v, -1),
  nextStatement: (v) => goToStatement(v, 1),
}
const profileKeys = () => keymap.of([
  ...Object.entries(MOVED).flatMap(([a, run]) => bind(bindings.value[a as ActionId].own, run)),
  // Handled by the window: here they just mustn't do anything else (Alt+←).
  ...actionIds.filter((a) => ACTIONS[a].scope === 'app').flatMap((a) => bind(bindings.value[a].own, () => true)),
  // Keys the user took away: they no longer do what they used to.
  ...actionIds.flatMap((a) => bind(bindings.value[a].dropped, () => true)),
])

// ClickHouse has no dedicated CodeMirror dialect; MySQL's (backticks) is closest.
const DIALECTS: Record<string, SQLDialect> = { postgres: PostgreSQL, mysql: MySQL, sqlite: SQLite, mssql: MSSQL, oracle: PLSQL, clickhouse: MySQL, trino: PostgreSQL, firebird: PostgreSQL, duckdb: PostgreSQL, snowflake: PostgreSQL, bigquery: MySQL, cql: PostgreSQL }

// Monochrome syntax: hierarchy by weight, brightness and style instead of hue.
const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: '#ffffff', fontWeight: '600' },
  { tag: [tags.operatorKeyword, tags.modifier], color: '#e0e0e0', fontWeight: '600' },
  { tag: [tags.typeName, tags.standard(tags.name)], color: '#c8c8c8', fontStyle: 'italic' },
  { tag: [tags.string, tags.special(tags.string)], color: '#9e9e9e' },
  { tag: [tags.number, tags.bool, tags.null], color: '#d4d4d4' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: '#5e5e5e', fontStyle: 'italic' },
  { tag: [tags.operator, tags.punctuation, tags.bracket], color: '#8c8c8c' },
  { tag: [tags.name, tags.propertyName], color: '#cfcfcf' },
  { tag: tags.special(tags.name), color: '#bdbdbd', textDecoration: 'underline', textDecorationColor: '#4a4a4a' },
])

// The same hierarchy with hues, for who turns it on (editorPrefs.color). Muted,
// so it sits on the gray surfaces.
const colorHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: '#82aaff', fontWeight: '600' },
  { tag: [tags.operatorKeyword, tags.modifier], color: '#82aaff', fontWeight: '600' },
  { tag: [tags.typeName, tags.standard(tags.name)], color: '#c3a6ef', fontStyle: 'italic' },
  { tag: [tags.string, tags.special(tags.string)], color: '#a5c98b' },
  { tag: [tags.number, tags.bool, tags.null], color: '#e6b27a' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: '#6f7683', fontStyle: 'italic' },
  { tag: [tags.operator, tags.punctuation, tags.bracket], color: '#9aa3b2' },
  { tag: [tags.name, tags.propertyName], color: '#d9d9d9' },
  { tag: tags.special(tags.name), color: '#7fc8c2' },
])
const highlightExt = () => syntaxHighlighting(editorPrefs.color ? colorHighlight : highlight)

// closeBrackets() skips text that comes from a composition, and on layouts with
// dead keys (US International…) that is how quotes are typed. Once it ends, put
// the quote in again as if it had been typed. It may bring the next character
// along ('%).
const closeDeadKeyQuotes = EditorView.domEventHandlers({
  compositionend(e, v) {
    const text = e.data
    if (!/^['"`].?$/su.test(text)) return
    // After CodeMirror has read the change.
    setTimeout(() => {
      const { state } = v
      const { head, empty } = state.selection.main
      const from = head - text.length
      if (state.readOnly || !empty || state.selection.ranges.length > 1 || from < 0 || state.sliceDoc(from, head) !== text) return
      const without = state.update({ changes: { from, to: head }, userEvent: 'input.type' })
      const closed = insertBracket(without.state, text[0])
      if (!closed) return
      const rest = closed.state.update({ ...closed.state.replaceSelection(text.slice(1)), userEvent: 'input.type' })
      v.dispatch([without, closed, rest])
    })
  },
})

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'var(--surface-2)', color: '#d9d9d9', fontSize: '13px' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.6' },
  '.cm-content': { caretColor: '#fff', padding: '10px 0' },
  '.cm-cursor': { borderLeftColor: '#fff', borderLeftWidth: '2px' },
  '.cm-gutters': { backgroundColor: 'var(--surface-2)', color: '#4d4d4d', border: 'none', paddingLeft: '6px' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#a0a0a0' },
  '.cm-activeLine': { backgroundColor: 'rgba(255,255,255,0.025)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'rgba(255,255,255,0.16) !important' },
  '.cm-selectionMatch': { backgroundColor: 'rgba(255,255,255,0.07)' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'rgba(255,255,255,0.14)', outline: '1px solid #555' },
  '.cm-current-stmt': { backgroundColor: 'rgba(255,255,255,0.03)', boxShadow: 'inset 2px 0 0 #6b6b6b' },
  '.cm-placeholder': { color: '#4f4f4f' },
  '.cm-tooltip': { backgroundColor: 'var(--surface-3)', border: '1px solid var(--line-3)', borderRadius: '6px', overflow: 'hidden' },
  '.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--mono)', fontSize: '12px', maxHeight: '260px' },
  '.cm-tooltip-autocomplete > ul > li': { padding: '3px 10px !important', color: '#bdbdbd' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--surface-6)', color: '#fff' },
  '.cm-completionIcon': { filter: 'grayscale(1) brightness(1.4)', opacity: '0.55', width: '1.1em' },
  '.cm-completionDetail': { color: '#6b6b6b', fontStyle: 'normal', marginLeft: '10px' },
  '.cm-completionMatchedText': { textDecoration: 'none', fontWeight: '700', color: '#fff' },
  '.cm-tooltip.cm-completionInfo': { padding: '8px 10px', maxWidth: '460px' },
  '.cm-snippet-info': { margin: 0, font: '11.5px/1.5 var(--mono)', color: '#bdbdbd', whiteSpace: 'pre' },
  '.cm-snippet-info b': { display: 'block', marginBottom: '4px', font: '600 11px var(--font)', color: '#fff' },
  '.cm-snippetField': { backgroundColor: 'rgba(255,255,255,0.09)', borderRadius: '2px' },
  '.cm-panels': { backgroundColor: 'var(--surface-3)', color: 'var(--fg)', borderColor: 'var(--line-2)' },
  '.cm-panel input, .cm-panel button': { color: 'var(--fg)' },
  '.cm-textfield': { backgroundColor: 'var(--surface-2)', border: '1px solid var(--line-3)', borderRadius: '4px' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--surface-4)', border: '1px solid var(--line-3)', borderRadius: '4px' },
  '.cm-searchMatch': { backgroundColor: 'rgba(255,255,255,0.12)', outline: '1px solid #666' },
  '.cm-searchMatch-selected': { backgroundColor: 'rgba(255,255,255,0.25)' },
  // Lint: monochrome underlines, strongest for errors.
  '.cm-lintRange': { backgroundImage: 'none', paddingBottom: '1px' },
  '.cm-lintRange-error': { textDecoration: 'underline wavy #f0f0f0', textUnderlineOffset: '3px', textDecorationThickness: '1px' },
  '.cm-lintRange-warning': { textDecoration: 'underline wavy #9a9a9a', textUnderlineOffset: '3px', textDecorationThickness: '1px' },
  '.cm-lintRange-info': { textDecoration: 'underline dotted #6b6b6b', textUnderlineOffset: '3px' },
  '.cm-gutter-lint': { width: '12px' },
  '.cm-lint-marker': { width: '8px', height: '8px', margin: '5px 2px 0', borderRadius: '50%', content: 'none' },
  '.cm-lint-marker-error': { backgroundColor: '#f0f0f0' },
  '.cm-lint-marker-warning': { backgroundColor: '#8a8a8a' },
  '.cm-lint-marker-info': { backgroundColor: 'transparent', border: '1px solid #6b6b6b' },
  '.cm-tooltip-lint': { padding: '2px 0' },
  '.cm-diagnostic': { padding: '4px 10px', borderLeft: '3px solid #8a8a8a', color: 'var(--fg)', fontSize: '12px' },
  '.cm-diagnostic-error': { borderLeftColor: '#f0f0f0' },
  '.cm-diagnostic-info': { borderLeftColor: '#5a5a5a' },
  '.cm-vim-panel': { padding: '0 8px', fontFamily: 'var(--mono)', fontSize: '12px' },
  '.cm-fat-cursor': { backgroundColor: 'rgba(255,255,255,0.55) !important', color: '#000 !important' },
  '&:not(.cm-focused) .cm-fat-cursor': { backgroundColor: 'transparent !important', outline: '1px solid #aaa' },
}, { dark: true })

function statementAt(doc: string, pos: number) {
  const parts = splitStatements(doc, props.dialect)
  if (!parts.length) return null
  return parts.find((p) => pos >= p.start && pos <= p.end + 1) || parts.findLast((p) => p.end <= pos) || parts[0]
}

// Highlight the lines of the statement under the cursor when the script has several.
const currentStatement = ViewPlugin.fromClass(class {
  declare decorations: DecorationSet
  constructor(v: EditorView) { this.decorations = this.build(v) }
  update(u: ViewUpdate) { if (u.docChanged || u.selectionSet) this.decorations = this.build(u.view) }
  build(v: EditorView) {
    const builder = new RangeSetBuilder<Decoration>()
    const doc = v.state.doc.toString()
    const parts = splitStatements(doc, props.dialect)
    if (parts.length < 2) return builder.finish()
    const st = statementAt(doc, v.state.selection.main.head)
    if (!st) return builder.finish()
    const offset = doc.slice(st.start, st.end).search(/\S/)
    const from = v.state.doc.lineAt(st.start + Math.max(offset, 0)).number
    const to = v.state.doc.lineAt(st.end).number
    for (let l = from; l <= to; l++) {
      builder.add(v.state.doc.line(l).from, v.state.doc.line(l).from, Decoration.line({ class: 'cm-current-stmt' }))
    }
    return builder.finish()
  }
}, { decorations: (p) => p.decorations })

// Snippets offered next to the SQL completions: typing a trigger such as
// `sel`, `ins` or `lj` and picking it expands the template with tab stops.
function snippetSource(dialect: string | undefined) {
  const options = snippetsFor(dialect).map((s) => snippetCompletion(s.body, {
    label: s.trigger,
    detail: s.title,
    type: 'text',
    boost: 1,
    info: () => {
      const el = document.createElement('pre')
      el.className = 'cm-snippet-info'
      const head = document.createElement('b')
      head.textContent = t('Snippet · {title}', { title: s.title })
      el.append(head, plain(s.body))
      return el
    },
  }))
  return (ctx: CompletionContext) => {
    const word = ctx.matchBefore(/\w+/)
    if (!word && !ctx.explicit) return null
    const node = syntaxTree(ctx.state).resolveInner(ctx.pos, -1)
    if (/String|Comment|QuotedIdentifier/.test(node.name)) return null
    return { from: word ? word.from : ctx.pos, options, validFor: /^\w*$/ }
  }
}

function placeholderText() {
  const all = keyHint('run')
  const current = keyHint(currentAction.value)
  return placeholder(all
    ? t('-- escreva SQL aqui.  {all} executa tudo (ou a seleção), {current} executa a instrução atual', { all, current })
    : t('-- escreva SQL aqui.  {current} executa a instrução atual', { current }))
}

function language() {
  const dialect = DIALECTS[props.dialect!] || PostgreSQL
  const schema = props.schema || {}
  // Schema completion goes in separately so table picks in FROM / JOIN can add an alias.
  const support = sql({ dialect, upperCaseKeywords: false })
  return [
    support,
    support.language.data.of({ autocomplete: withTableAliases(schemaCompletionSource({ dialect, schema }), schema, props.dialect!) }),
    support.language.data.of({ autocomplete: snippetSource(props.dialect) }),
  ]
}

onMounted(() => {
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: props.modelValue || '',
      extensions: [
        vimConf.of([]),
        EditorState.allowMultipleSelections.of(true),
        lineNumbers(),
        lintConf.of(lintExt()),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        closeDeadKeyQuotes,
        autocompletion({ activateOnTyping: true }),
        highlightSelectionMatches(),
        highlightConf.of(highlightExt()),
        langConf.of(language()),
        currentStatement,
        placeholderConf.of(placeholderText()),
        EditorState.readOnly.of(props.readOnly),
        theme,
        mainKeysConf.of(mainKeys()),
        profileKeysConf.of(profileKeys()),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) emit('update:modelValue', u.state.doc.toString())
        }),
      ],
    }),
  })
})

watch(() => [props.schema, props.dialect, activeWorkspace()?.snippets], () => {
  view?.dispatch({ effects: [langConf.reconfigure(language()), lintConf.reconfigure(lintExt())] })
})
watch(() => editorPrefs.lint, () => view?.dispatch({ effects: lintConf.reconfigure(lintExt()) }))
watch(() => editorPrefs.color, () => view?.dispatch({ effects: highlightConf.reconfigure(highlightExt()) }))
watch(bindings, () => view?.dispatch({
  effects: [mainKeysConf.reconfigure(mainKeys()), profileKeysConf.reconfigure(profileKeys()), placeholderConf.reconfigure(placeholderText())],
}))
watch(() => editorPrefs.vim, async () => {
  const ext = await vimExt()
  view?.dispatch({ effects: vimConf.reconfigure(ext) })
}, { immediate: false })

// Snippet titles, tab-stop names and the placeholder follow the language.
watch(() => i18n.locale, () => {
  view?.dispatch({ effects: [langConf.reconfigure(language()), placeholderConf.reconfigure(placeholderText())] })
})

watch(() => props.modelValue, (v) => {
  if (view && v !== view.state.doc.toString()) {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: v || '' } })
  }
})

onBeforeUnmount(() => view?.destroy())
onMounted(async () => {
  if (editorPrefs.vim) view?.dispatch({ effects: vimConf.reconfigure(await vimExt()) })
})

defineExpose({
  focus: () => view?.focus(),
  format: formatDoc,
  rename: () => view && (view.focus(), renameSymbol(view)),
  // Restore a version of the script (local history) as one undoable change.
  replaceAll(text: string) {
    if (!view) return
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
    view.focus()
  },
  // Expand a snippet template: over the selection, or on a new line below the
  // cursor when its line already has text.
  insertSnippet(body: string) {
    if (!view) return
    const sel = view.state.selection.main
    let { from, to } = sel
    let text = body
    if (sel.empty) {
      const line = view.state.doc.lineAt(sel.head)
      if (line.text.trim()) {
        from = to = line.to
        text = '\n\n' + body
      }
    }
    view.focus()
    snippet(text)(view, null, from, to)
  },
  // Plain text (no tab stops): over the selection, or below the cursor's line.
  insertText(body: string) {
    if (!view) return
    const sel = view.state.selection.main
    let { from, to } = sel
    let text = body
    if (sel.empty && view.state.doc.length) {
      const line = view.state.doc.lineAt(sel.head)
      if (line.text.trim()) {
        from = to = line.to
        text = '\n\n' + body
      }
    }
    view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length - body.length, head: from + text.length }, scrollIntoView: true })
    view.focus()
  },
  // Selection if there is one, otherwise the whole document.
  textForRun() {
    const s = view!.state.selection.main
    return s.empty ? view!.state.doc.toString() : view!.state.sliceDoc(s.from, s.to)
  },
  // The selected text, '' when there is none.
  selectedText() {
    const s = view!.state.selection.main
    return view!.state.sliceDoc(s.from, s.to)
  },
  currentStatement() {
    const doc = view!.state.doc.toString()
    return statementAt(doc, view!.state.selection.main.head)?.text || ''
  },
})
</script>

<template>
  <div ref="host" class="editor" />
</template>

<style scoped>
.editor { height: 100%; overflow: hidden; }
.editor :deep(.cm-editor.cm-focused) { outline: none; }
</style>
