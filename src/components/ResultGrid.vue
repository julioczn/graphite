<script setup lang="ts">
// Virtualised result grid: only the visible rows are in the DOM, so a few
// thousand rows scroll smoothly. Supports keyboard navigation, Shift-range
// selection and copy, column resize, header sorting, (optionally) staged cell edits / row deletes and a
// right-click menu for cells, headers and row numbers.
import { ref, reactive, computed, watch, nextTick, type PropType } from 'vue'
import Icon from './Icon.vue'
import ContextMenu, { type Menu, type MenuAction, type MenuEntry } from './ContextMenu.vue'
import { isDeleteKey, key, shortcut } from '../lib/keys'
import { toast } from '../lib/store'
import { insertSql } from '../lib/sqlText'
import { t } from '../lib/i18n'

type SortDir = 'asc' | 'desc'

const props = defineProps({
  fields: { type: Array as PropType<string[]>, default: () => [] },
  rows: { type: Array as PropType<unknown[][]>, default: () => [] },
  offset: { type: Number, default: 0 },
  sortable: Boolean,
  sort: Object as PropType<{ col: string; dir: SortDir | null } | null>, // { col, dir }
  editable: Boolean,
  edits: { type: Object as PropType<Record<string, unknown>>, default: () => ({}) }, // 'r:c' -> value
  deleted: { type: Object as PropType<Record<number, boolean>>, default: () => ({}) }, // r -> true
  pk: { type: Array as PropType<string[]>, default: () => [] },
  // Finer-grained control for query results: which columns map back to a
  // table, whether a given cell can be written and whether rows can be deleted.
  colEditable: { type: Array as PropType<boolean[] | null>, default: null },
  canEdit: { type: Function as PropType<((r: number, c: number) => boolean) | null>, default: null },
  canDelete: { type: Boolean, default: true },
  // Table views: offer "filter by this value" (emits `filter`) and
  // "copy as INSERT" into this already-quoted table name.
  filterable: Boolean,
  insertTarget: { type: String as PropType<string | null>, default: null },
  binary: { type: Array as PropType<number[]>, default: () => [] }, // indexes of byte columns (preview text only)
})
// sort(field, dir?) — dir is 'asc' | 'desc' | null when picked from the menu,
// omitted when the header was clicked (the parent cycles the direction).
const emit = defineEmits<{
  sort: [field: string, dir?: SortDir | null]
  edit: [r: number, c: number, value: unknown]
  toggleDelete: [r: number]
  filter: [field: string, value: unknown, negate: boolean]
}>()

const RH = 28
const OVERSCAN = 12
const scroller = ref<HTMLDivElement | null>(null)
const scrollTop = ref(0)
const viewH = ref(600)
// (r, c) is the active cell; (ar, ac) the anchor a Shift-click or Shift+arrow
// extends from. row: whole rows (picked on the row numbers).
const sel = reactive({ r: -1, c: -1, row: false, ar: -1, ac: -1 })
const editing = ref<{ r: number; c: number; value: string; wasNull: boolean } | null>(null) // { r, c, value }
let editInput = null as HTMLInputElement | null
const widths = ref<number[]>([])

const numW = computed(() => Math.max(44, String(props.offset + props.rows.length).length * 8 + 22))

watch(() => props.fields, () => {
  // Estimate column widths from the header and a sample of rows.
  const sample = props.rows.slice(0, 200)
  widths.value = props.fields.map((f, c) => {
    let max = String(f).length + 2
    for (const r of sample) {
      const v = r[c]
      const len = v === null ? 4 : String(v).length
      if (len > max) max = len
    }
    return Math.min(380, Math.max(72, max * 7.4 + 26))
  })
  sel.r = sel.c = sel.ar = sel.ac = -1
  editing.value = null
  if (scroller.value) scroller.value.scrollTop = 0
}, { immediate: true })

const range = computed(() => {
  const start = Math.max(0, Math.floor(scrollTop.value / RH) - OVERSCAN)
  const end = Math.min(props.rows.length, Math.ceil((scrollTop.value + viewH.value) / RH) + OVERSCAN)
  return { start, end }
})
const visible = computed(() => props.rows.slice(range.value.start, range.value.end))
const totalW = computed(() => numW.value + widths.value.reduce((a, b) => a + b, 0))

function onScroll(e: Event) {
  scrollTop.value = (e.target as HTMLElement).scrollTop
  viewH.value = (e.target as HTMLElement).clientHeight
}

function value(r: number, c: number): unknown {
  const k = `${r}:${c}`
  return k in props.edits ? props.edits[k] : props.rows[r][c]
}

function display(v: unknown) {
  if (v === null || v === undefined) return 'NULL'
  const s = String(v)
  return s.length > 300 ? s.slice(0, 300) + '…' : s
}

// extend: keep the anchor (Shift). Shift on a row number turns a cell range
// into whole rows.
function select(r: number, c: number, row = false, extend = false) {
  if (extend && sel.r >= 0) {
    if (row) sel.row = true
  } else {
    sel.ar = r
    sel.ac = c
    sel.row = row
  }
  sel.r = r
  sel.c = c
  scroller.value?.focus({ preventScroll: true })
}

// The selected rectangle, clamped to the data.
const box = computed(() => {
  const last = props.rows.length - 1
  const r0 = Math.max(0, Math.min(sel.ar, sel.r))
  const r1 = Math.min(last, Math.max(sel.ar, sel.r))
  const all = sel.row || sel.c < 0
  return {
    r0, r1,
    c0: all ? 0 : Math.min(sel.ac, sel.c),
    c1: all ? props.fields.length - 1 : Math.max(sel.ac, sel.c),
  }
})
const multi = computed(() => sel.r >= 0 && (sel.ar !== sel.r || (!sel.row && sel.ac !== sel.c)))
const inRows = (r: number) => sel.r >= 0 && r >= box.value.r0 && r <= box.value.r1
const inBox = (r: number, c: number) => inRows(r) && c >= box.value.c0 && c <= box.value.c1

function onCellDown(e: MouseEvent, r: number, c: number) {
  if (e.button !== 0) return
  if (e.shiftKey) e.preventDefault() // no text selection
  select(r, c, false, e.shiftKey)
}
function onNumClick(e: MouseEvent, r: number) {
  select(r, -1, true, e.shiftKey)
}
function onNumDown(e: MouseEvent) {
  if (e.shiftKey) e.preventDefault()
}

function ensureVisible() {
  const el = scroller.value
  if (!el || sel.r < 0) return
  const top = sel.r * RH
  const headerH = RH
  if (top < el.scrollTop) el.scrollTop = top
  else if (top + RH > el.scrollTop + el.clientHeight - headerH) el.scrollTop = top + RH * 2 - el.clientHeight
}

function cellEditable(r: number, c: number) {
  if (!props.editable || props.deleted[r]) return false
  if (props.colEditable && !props.colEditable[c]) return false
  return props.canEdit ? props.canEdit(r, c) : true
}

function startEdit(r: number, c: number) {
  if (!cellEditable(r, c)) return
  const v = value(r, c)
  editing.value = { r, c, value: v === null ? '' : String(v), wasNull: v === null }
  nextTick(() => { editInput?.focus(); editInput?.select() })
}

function commitEdit() {
  const e = editing.value
  if (!e) return
  editing.value = null
  const original = props.rows[e.r][e.c]
  const unchanged = (e.wasNull && e.value === '') || String(original ?? '') === e.value && original !== null
  if (!unchanged) emit('edit', e.r, e.c, e.value)
  scroller.value?.focus({ preventScroll: true })
}

function cancelEdit() {
  editing.value = null
  scroller.value?.focus({ preventScroll: true })
}

// done: confirmation toast text (none for the plain Ctrl+C copy).
async function copy(text: string, done?: string) {
  try {
    await navigator.clipboard.writeText(text)
    if (done) toast(done, 'info', 1600)
  } catch (e) {
    toast(t('Não foi possível copiar: {error}', { error: e.message }), 'error')
  }
}

// --- right-click menu -------------------------------------------------------
const menu = ref<Menu | null>(null)
const isBinary = (c: number) => props.binary.includes(c)
// One spreadsheet cell: values with tabs, line breaks or quotes are quoted the
// way Excel / Sheets read them back.
const tsvCell = (v: unknown) => {
  const s = String(v ?? '')
  return /[\t\n\r"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
const rowTsv = (r: number) => props.fields.map((_, c) => tsvCell(value(r, c))).join('\t')

// The selection as rows of columns.
function boxCols() {
  const { c0, c1 } = box.value
  return Array.from({ length: c1 - c0 + 1 }, (_, i) => c0 + i)
}
function boxRows() {
  const { r0, r1 } = box.value
  return Array.from({ length: r1 - r0 + 1 }, (_, i) => r0 + i)
}
function selectionTsv(headers = false) {
  const cols = boxCols()
  const lines = boxRows().map((r) => cols.map((c) => tsvCell(value(r, c))).join('\t'))
  if (headers) lines.unshift(cols.map((c) => tsvCell(props.fields[c])).join('\t'))
  return lines.join('\n')
}
const selectionJson = () => {
  const cols = boxCols()
  return JSON.stringify(boxRows().map((r) => Object.fromEntries(cols.map((c) => [props.fields[c], value(r, c)]))), null, 2)
}
function selectionInsert() {
  const cols = boxCols().filter((c) => !isBinary(c))
  return boxRows().map((r) => insertSql(props.insertTarget!, cols.map((c) => props.fields[c]), cols.map((c) => value(r, c)))).join('\n')
}
const copiedRows = (n: number) => t('{n} linha copiada|{n} linhas copiadas', { n })
const rowJson = (r: number) => JSON.stringify(Object.fromEntries(props.fields.map((f, c) => [f, value(r, c)])), null, 2)
function rowInsert(r: number) {
  const cols = props.fields.map((_, c) => c).filter((c) => !isBinary(c))
  return insertSql(props.insertTarget!, cols.map((c) => props.fields[c]), cols.map((c) => value(r, c)))
}

function closeMenu() {
  menu.value = null
  scroller.value?.focus({ preventScroll: true })
}

function rowItems(r: number): MenuEntry[] {
  return [
    { label: t('Copiar linha'), icon: 'copy', hint: sel.row ? shortcut('mod', 'c') : '', run: () => copy(rowTsv(r), t('Linha copiada')) },
    { label: t('Copiar linha como JSON'), icon: 'code', run: () => copy(rowJson(r), t('JSON copiado')) },
    props.insertTarget && { label: t('Copiar linha como INSERT'), icon: 'code', run: () => copy(rowInsert(r), t('INSERT copiado')) },
  ]
}

function selectionItems(): MenuEntry[] {
  const n = box.value.r1 - box.value.r0 + 1
  return [
    { label: t('Copiar seleção'), icon: 'copy', hint: shortcut('mod', 'c'), run: () => copy(selectionTsv(), copiedRows(n)) },
    { label: t('Copiar seleção com nomes das colunas'), icon: 'copy', run: () => copy(selectionTsv(true), copiedRows(n)) },
    { label: t('Copiar seleção como JSON'), icon: 'code', run: () => copy(selectionJson(), t('JSON copiado')) },
    props.insertTarget && { label: t('Copiar seleção como INSERT'), icon: 'code', run: () => copy(selectionInsert(), t('INSERT copiado')) },
  ]
}

// Marks every selected row for deletion, or unmarks them when all already are.
function deleteRowsItem(): MenuAction | null {
  if (!props.editable || !props.canDelete || !sel.row) return null
  const rows = boxRows()
  const all = rows.every((r) => props.deleted[r])
  const run = () => rows.forEach((r) => !!props.deleted[r] === all && emit('toggleDelete', r))
  return all
    ? { label: t('Desmarcar exclusão de {n} linhas', { n: rows.length }), icon: 'undo', run }
    : { label: t('Marcar {n} linhas para exclusão', { n: rows.length }), icon: 'trash', danger: true, hint: key('del'), run }
}

function deleteItem(r: number): MenuAction | null {
  if (!props.editable || !props.canDelete) return null
  return props.deleted[r]
    ? { label: t('Desmarcar exclusão da linha'), icon: 'undo', run: () => emit('toggleDelete', r) }
    : { label: t('Marcar linha para exclusão'), icon: 'trash', danger: true, hint: sel.row ? key('del') : '', run: () => emit('toggleDelete', r) }
}

function openCellMenu(e: MouseEvent, r: number, c: number) {
  if (editing.value?.r === r && editing.value?.c === c) return // native menu inside the editor
  e.preventDefault()
  if (multi.value && inBox(r, c)) {
    menu.value = { x: e.clientX, y: e.clientY, items: [...selectionItems(), { sep: true }, deleteRowsItem()] }
    return
  }
  select(r, c)
  const v = value(r, c)
  const orig = props.rows[r][c]
  const edited = `${r}:${c}` in props.edits
  const canWrite = cellEditable(r, c)
  const filterOk = props.filterable && !isBinary(c)
  const f = props.fields[c]
  menu.value = {
    x: e.clientX,
    y: e.clientY,
    items: [
      { label: t('Copiar valor'), icon: 'copy', hint: shortcut('mod', 'c'), run: () => copy(String(v ?? ''), t('Valor copiado')) },
      ...rowItems(r),
      { sep: true },
      props.editable && { label: t('Editar célula'), icon: 'structure', hint: key('enter'), disabled: !canWrite, run: () => startEdit(r, c) },
      props.editable && { label: t('Definir como NULL'), icon: 'close', hint: key('del'), disabled: !canWrite || v === null, run: () => emit('edit', r, c, null) },
      props.editable && { label: t("Definir como texto vazio ('')"), icon: 'close', disabled: !canWrite || v === '', run: () => emit('edit', r, c, '') },
      props.editable && edited && { label: t('Restaurar valor original'), icon: 'undo', run: () => emit('edit', r, c, orig) },
      { sep: true },
      filterOk && { label: orig === null ? t('Filtrar: {column} é NULL', { column: f }) : t('Filtrar por este valor'), icon: 'filter', run: () => emit('filter', f, orig, false) },
      filterOk && { label: orig === null ? t('Filtrar: {column} não é NULL', { column: f }) : t('Filtrar excluindo este valor'), icon: 'filter', run: () => emit('filter', f, orig, true) },
      { sep: true },
      deleteItem(r),
    ],
  }
}

function openRowMenu(e: MouseEvent, r: number) {
  e.preventDefault()
  if (multi.value && inRows(r)) {
    sel.row = true
    menu.value = { x: e.clientX, y: e.clientY, items: [...selectionItems(), { sep: true }, deleteRowsItem()] }
    return
  }
  select(r, -1, true)
  menu.value = { x: e.clientX, y: e.clientY, items: [...rowItems(r), { sep: true }, deleteItem(r)] }
}

function fitColumn(c: number) {
  let max = String(props.fields[c]).length + 2
  const n = Math.min(props.rows.length, 5000)
  for (let r = 0; r < n; r++) {
    const len = display(value(r, c)).length
    if (len > max) max = len
  }
  widths.value[c] = Math.min(900, Math.max(72, max * 7.4 + 26))
}

function openHeaderMenu(e: MouseEvent, c: number) {
  e.preventDefault()
  const f = props.fields[c]
  const sorted = props.sort?.col === f
  const filterOk = props.filterable && !isBinary(c)
  menu.value = {
    x: e.clientX,
    y: e.clientY,
    items: [
      props.sortable && { label: t('Ordenar crescente'), icon: 'arrowUp', disabled: sorted && props.sort.dir === 'asc', run: () => emit('sort', f, 'asc') },
      props.sortable && { label: t('Ordenar decrescente'), icon: 'arrowDown', disabled: sorted && props.sort.dir === 'desc', run: () => emit('sort', f, 'desc') },
      props.sortable && sorted && { label: t('Remover ordenação'), icon: 'close', run: () => emit('sort', f, null) },
      { sep: true },
      filterOk && { label: t('Filtrar: {column} é NULL', { column: f }), icon: 'filter', run: () => emit('filter', f, null, false) },
      filterOk && { label: t('Filtrar: {column} não é NULL', { column: f }), icon: 'filter', run: () => emit('filter', f, null, true) },
      { sep: true },
      { label: t('Copiar nome da coluna'), icon: 'copy', run: () => copy(f, t('Nome copiado')) },
      { label: t('Copiar valores da coluna'), icon: 'copy', disabled: !props.rows.length,
        run: () => copy(props.rows.map((_, r) => value(r, c) ?? '').join('\n'), t('{n} valor copiado|{n} valores copiados', { n: props.rows.length })) },
      { sep: true },
      { label: t('Ajustar largura ao conteúdo'), icon: 'fit', run: () => fitColumn(c) },
    ],
  }
}

function onKey(e: KeyboardEvent) {
  // Keys typed in the cell editor bubble up here; the Enter that commits an
  // edit must not reopen the editor.
  if (editing.value || e.target !== scroller.value) return
  const rows = props.rows.length
  const cols = props.fields.length
  if (!rows) return
  const mod = e.ctrlKey || e.metaKey
  // extend (Shift): the anchor stays and whole-row selections stay rows.
  const move = (dr: number, dc: number, extend = false) => {
    e.preventDefault()
    const start = sel.r < 0
    const r = Math.min(rows - 1, Math.max(0, (start ? 0 : sel.r) + dr))
    if (extend && !start && sel.row) {
      sel.r = r
    } else {
      const c = Math.min(cols - 1, Math.max(0, (sel.c < 0 ? 0 : sel.c) + dc))
      if (extend && !start) {
        sel.r = r
        sel.c = c
      } else {
        sel.row = false
        sel.r = sel.ar = r
        sel.c = sel.ac = c
      }
    }
    ensureVisible()
  }
  const shift = e.shiftKey
  switch (isDeleteKey(e) ? 'Delete' : e.key) {
    case 'ArrowDown': return move(1, 0, shift)
    case 'ArrowUp': return move(-1, 0, shift)
    case 'ArrowLeft': return move(0, -1, shift)
    case 'ArrowRight': return move(0, 1, shift)
    case 'Tab': return move(0, shift ? -1 : 1)
    case 'PageDown': return move(Math.floor(viewH.value / RH) - 1, 0, shift)
    case 'PageUp': return move(-Math.floor(viewH.value / RH) + 1, 0, shift)
    case 'Home': return mod ? move(-rows, 0, shift) : move(0, -cols, shift)
    case 'End': return mod ? move(rows, 0, shift) : move(0, cols, shift)
    case 'Enter':
    case 'F2':
      if (sel.r >= 0 && sel.c >= 0 && !sel.row) { e.preventDefault(); startEdit(sel.r, sel.c) }
      return
    case 'Delete':
      if (!props.editable || sel.r < 0) return
      e.preventDefault()
      if (sel.row) props.canDelete && deleteRowsItem()?.run()
      else if (cellEditable(sel.r, sel.c)) emit('edit', sel.r, sel.c, null)
      return
    case 'Escape':
      sel.r = sel.c = sel.ar = sel.ac = -1
      return
  }
  if (mod && e.key.toLowerCase() === 'a') {
    e.preventDefault()
    sel.row = true
    sel.ar = 0
    sel.ac = sel.c = -1
    sel.r = rows - 1
    return
  }
  if (mod && e.key.toLowerCase() === 'c' && sel.r >= 0) {
    e.preventDefault()
    if (multi.value) copy(selectionTsv(), copiedRows(box.value.r1 - box.value.r0 + 1))
    else if (sel.row || sel.c < 0) copy(rowTsv(sel.r))
    else copy(String(value(sel.r, sel.c) ?? ''))
  }
}

function startResize(e: MouseEvent, c: number) {
  const x0 = e.clientX
  const w0 = widths.value[c]
  const move = (ev: MouseEvent) => { widths.value[c] = Math.max(48, w0 + ev.clientX - x0) }
  const up = () => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
}

function cellClass(r: number, c: number, v: unknown) {
  return {
    sel: !sel.row && inBox(r, c),
    cur: !sel.row && sel.r === r && sel.c === c,
    null: v === null,
    n: typeof v === 'number',
    edited: `${r}:${c}` in props.edits,
  }
}

defineExpose({ focus: () => scroller.value?.focus() })
</script>

<template>
  <div ref="scroller" class="grid" tabindex="0" @scroll="onScroll" @keydown="onKey">
    <table :style="{ width: totalW + 'px' }">
      <colgroup>
        <col :style="{ width: numW + 'px' }" />
        <col v-for="(w, c) in widths" :key="c" :style="{ width: w + 'px' }" />
      </colgroup>
      <thead>
        <tr>
          <th class="num-h" />
          <th v-for="(f, c) in fields" :key="c"
              :class="{ sortable, sorted: sort?.col === f, ro: editable && colEditable && !colEditable[c] }"
              :title="editable && colEditable && !colEditable[c] ? t('{column} — somente leitura', { column: f }) : f" @click="sortable && emit('sort', f)"
              @contextmenu="openHeaderMenu($event, c)">
            <span class="th-in">
              <Icon v-if="pk.includes(f)" name="key" :size="11" class="pk" />
              <span class="th-name">{{ f }}</span>
              <Icon v-if="sort?.col === f" :name="sort.dir === 'desc' ? 'arrowDown' : 'arrowUp'" :size="12" />
            </span>
            <span class="rz" @mousedown.stop.prevent="startResize($event, c)" @click.stop />
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="range.start" :style="{ height: range.start * RH + 'px' }" class="spacer"><td :colspan="fields.length + 1" /></tr>
        <tr v-for="(row, i) in visible" :key="range.start + i" :class="{ deleted: deleted[range.start + i], selrow: sel.row && inRows(range.start + i) }">
          <td class="num" @mousedown="onNumDown" @click="onNumClick($event, range.start + i)" @contextmenu="openRowMenu($event, range.start + i)">{{ offset + range.start + i + 1 }}</td>
          <td v-for="(_, c) in fields" :key="c" :class="cellClass(range.start + i, c, value(range.start + i, c))"
              @mousedown="onCellDown($event, range.start + i, c)" @dblclick="startEdit(range.start + i, c)"
              @contextmenu="openCellMenu($event, range.start + i, c)">
            <input v-if="editing && editing.r === range.start + i && editing.c === c" :ref="(el) => el && (editInput = el as HTMLInputElement)"
                   v-model="editing.value" class="cell-input" spellcheck="false"
                   @keydown.enter.prevent="commitEdit" @keydown.esc.prevent="cancelEdit" @keydown.tab.prevent="commitEdit"
                   @blur="commitEdit" />
            <template v-else>{{ display(value(range.start + i, c)) }}</template>
          </td>
        </tr>
        <tr v-if="range.end < rows.length" :style="{ height: (rows.length - range.end) * RH + 'px' }" class="spacer"><td :colspan="fields.length + 1" /></tr>
      </tbody>
    </table>
    <div v-if="!rows.length" class="no-rows">{{ t('Nenhuma linha') }}</div>
    <ContextMenu :menu="menu" @close="closeMenu" />
  </div>
</template>

<style scoped>
.grid {
  position: relative;
  height: 100%;
  overflow: auto;
  outline: none;
  background: var(--surface-1);
  font-size: 12.5px;
}
table { table-layout: fixed; border-collapse: separate; border-spacing: 0; }
th, td {
  height: 28px;
  padding: 0 10px;
  border-right: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: left;
}
thead th {
  position: sticky; top: 0; z-index: 2;
  background: var(--surface-3);
  border-bottom-color: var(--line-3);
  color: var(--fg-2);
  font-weight: 600;
  font-size: 12px;
}
th.sortable { cursor: pointer; }
th.sortable:hover { background: var(--surface-4); color: var(--fg); }
th.sorted { color: var(--fg); background: var(--surface-4); }
th.ro { color: var(--fg-4); font-weight: 500; font-style: italic; }
.th-in { display: flex; align-items: center; gap: 5px; min-width: 0; }
.th-name { overflow: hidden; text-overflow: ellipsis; }
.pk { color: var(--fg); }
.rz { position: absolute; top: 0; right: -3px; width: 7px; height: 100%; cursor: col-resize; z-index: 3; }
.rz:hover { background: var(--sel-3); }
.num-h, .num {
  position: sticky; left: 0; z-index: 1;
  text-align: right;
  color: var(--fg-4);
  background: var(--surface-2);
  font: 11px var(--mono);
  cursor: pointer;
}
.num-h { z-index: 3; background: var(--surface-3); }
td { color: var(--fg); font-family: var(--mono); font-size: 12px; cursor: default; }
td.num:hover { color: var(--fg-2); }
td.null { color: var(--fg-4); font-style: italic; }
td.n { text-align: right; }
tr:hover td:not(.num) { background: rgba(255, 255, 255, 0.025); }
tr.selrow td { background: var(--sel-2) !important; }
tr.selrow td.num { color: var(--fg); box-shadow: inset 2px 0 0 var(--fg-2); }
td.sel { background: var(--sel-2) !important; box-shadow: inset 0 0 0 1px var(--fg-3); }
td.sel:not(.cur) { box-shadow: none; }
td.cur { box-shadow: inset 0 0 0 1px var(--fg-2); }
td.edited { background: var(--surface-5); color: #fff; font-weight: 600; }
tr.deleted td:not(.num) { color: var(--fg-4); text-decoration: line-through; background: repeating-linear-gradient(135deg, transparent 0 6px, rgba(255,255,255,0.03) 6px 12px); }
.spacer td { padding: 0; border: 0; }
.cell-input {
  width: 100%; height: 22px; padding: 0 4px;
  border: 1px solid var(--fg-2); border-radius: 3px;
  background: var(--bg); color: #fff; outline: 0;
  font: 12px var(--mono);
}
.no-rows { position: absolute; top: 60px; left: 0; right: 0; text-align: center; color: var(--fg-4); }
</style>
