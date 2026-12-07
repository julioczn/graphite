<script setup lang="ts">
// Table designer: create a table or change one (columns, primary key,
// indexes, foreign keys) in a form; the CREATE / ALTER script is generated
// for the connection's engine (shared/ddl.mjs), shown, and run on Apply.
import { ref, reactive, computed, watch } from 'vue'
import type { PropType } from 'vue'
import { call } from '../lib/api'
import { toast, refreshEntities, newQueryTab, useSession, tableKey, store } from '../lib/store'
import type { DesignTab, TxState } from '../lib/store'
import { t } from '../lib/i18n'
import { TYPE_SUGGESTIONS, createTable, alterTable, useTranslator } from '../../shared/ddl.mts'
import type { DdlTable } from '../../shared/ddl.mts'
import Icon from './Icon.vue'

// The form's rows: `id` keys the list, `orig` is the name in the database.
interface DesignColumn {
  id: number
  name: string
  type: string
  nullable: boolean
  primary: boolean
  auto: boolean
  default: string
  orig?: string
}
interface DesignIndex {
  id: number
  name: string
  columns: string[]
  unique: boolean
  orig?: string
}
interface DesignForeignKey {
  id: number
  name: string
  columns: string[]
  refTable: string
  refSchema: string | null
  refColumns: string[]
  onDelete: string
  orig?: string
}
interface DesignModel {
  name: string
  schema: string | null
  columns: DesignColumn[]
  indexes: DesignIndex[]
  foreignKeys: DesignForeignKey[]
  pkName: string | null
}
// The table as read from the database.
interface BeforeTable extends DdlTable {
  name: string
  schema: string | null
  pkName: string | null
  columns: Omit<DesignColumn, 'id' | 'orig'>[]
  indexes: Omit<DesignIndex, 'id' | 'orig'>[]
  foreignKeys: Omit<DesignForeignKey, 'id' | 'orig'>[]
}

useTranslator(t)
const props = defineProps({ tab: Object as PropType<DesignTab>, active: Boolean })
const tab = props.tab!
const sess = useSession()
const dialect = sess.connection.dialect

const loaded = ref(false)
const loading = ref(false)
const applying = ref(false)
const error = ref<string | null>(null)
let before: BeforeTable | null = null // the table as it is in the database (null: new table)
const model = reactive<DesignModel>({ name: '', schema: tab.schema ?? null, columns: [], indexes: [], foreignKeys: [], pkName: null })
let seq = 0
const uid = () => ++seq

const ID_TYPE: Record<string, string> = { postgres: 'integer', mysql: 'int', sqlite: 'INTEGER', mssql: 'int', oracle: 'NUMBER(10)', duckdb: 'INTEGER', firebird: 'INTEGER', clickhouse: 'UInt64' }
const TEXT_TYPE: Record<string, string> = { postgres: 'text', mysql: 'varchar(255)', sqlite: 'TEXT', mssql: 'nvarchar(255)', oracle: 'VARCHAR2(255 CHAR)', duckdb: 'VARCHAR', firebird: 'VARCHAR(255)', clickhouse: 'String' }
const types = TYPE_SUGGESTIONS[dialect] || []
// Engines where AUTO_INCREMENT / IDENTITY can be declared on a column.
const hasAuto = !['duckdb', 'clickhouse'].includes(dialect)
const ON_DELETE = ['NO ACTION', 'CASCADE', 'SET NULL', 'RESTRICT']

const isNew = computed(() => !tab.table)
const tableNames = computed(() => sess.tables.filter((x) => x.type === 'table').map((x) => ({ key: tableKey(x, sess), name: x.name, schema: x.schema })))

async function load() {
  loading.value = true
  error.value = null
  try {
    if (!tab.table) {
      Object.assign(model, {
        name: '', columns: [
          { id: uid(), name: 'id', type: ID_TYPE[dialect] || 'integer', nullable: false, primary: true, auto: hasAuto, default: '' },
          { id: uid(), name: 'name', type: TEXT_TYPE[dialect] || 'text', nullable: true, primary: false, auto: false, default: '' },
        ], indexes: [], foreignKeys: [], pkName: null,
      })
      before = null
    } else {
      const m = await call('design/model', { sId: sess.key, table: tab.table, schema: tab.schema })
      before = {
        name: tab.table, schema: tab.schema ?? null, pkName: m.pkName,
        columns: m.columns.map((c: BeforeTable['columns'][number]) => ({ name: c.name, type: c.type, nullable: !!c.nullable, default: c.default ?? '', primary: !!c.primary, auto: !!c.auto })),
        indexes: m.indexes.map((i: BeforeTable['indexes'][number]) => ({ name: i.name, columns: i.columns, unique: !!i.unique })),
        foreignKeys: m.foreignKeys.map((f: BeforeTable['foreignKeys'][number]) => ({ ...f })),
      }
      Object.assign(model, {
        name: tab.table, pkName: m.pkName,
        columns: before.columns.map((c) => ({ ...c, id: uid(), orig: c.name })),
        indexes: before.indexes.map((i) => ({ ...i, columns: [...i.columns], id: uid(), orig: i.name })),
        foreignKeys: before.foreignKeys.map((f) => ({ ...f, columns: [...f.columns], refColumns: [...f.refColumns], id: uid(), orig: f.name })),
      })
    }
    loaded.value = true
  } catch (e) {
    error.value = e.message
  } finally {
    loading.value = false
  }
}
watch(() => props.active, (a) => a && !loaded.value && load(), { immediate: true })

// --- editing -----------------------------------------------------------------------
function addColumn() {
  model.columns.push({ id: uid(), name: `column_${model.columns.length + 1}`, type: TEXT_TYPE[dialect] || 'text', nullable: true, primary: false, auto: false, default: '' })
}
function removeColumn(i: number) {
  const c = model.columns[i]
  model.columns.splice(i, 1)
  // Indexes and foreign keys on a dropped column go with it.
  model.indexes = model.indexes.filter((x) => !x.columns.includes(c.name))
  model.foreignKeys = model.foreignKeys.filter((x) => !x.columns.includes(c.name))
}
function move(i: number, dir: number) {
  const j = i + dir
  if (j < 0 || j >= model.columns.length) return
  const [c] = model.columns.splice(i, 1)
  model.columns.splice(j, 0, c)
}
// Renaming a column renames it in the index / FK lists too.
function renameColumn(c: DesignColumn, name: string) {
  const old = c.name
  c.name = name
  for (const x of [...model.indexes, ...model.foreignKeys]) x.columns = x.columns.map((n) => (n === old ? name : n))
}

function addIndex() {
  const col = model.columns.find((c) => !c.primary)?.name || model.columns[0]?.name
  model.indexes.push({ id: uid(), name: `${model.name || 'table'}_${col}_idx`, columns: col ? [col] : [], unique: false })
}
function toggleIn(list: string[], name: string) {
  const i = list.indexOf(name)
  if (i >= 0) list.splice(i, 1)
  else list.push(name)
}

async function addForeignKey() {
  const col = model.columns.find((c) => !c.primary)?.name || model.columns[0]?.name
  const ref = tableNames.value[0]
  const fk = reactive<DesignForeignKey>({ id: uid(), name: `${model.name || 'table'}_${col}_fkey`, columns: col ? [col] : [], refTable: ref?.name || '', refSchema: ref?.schema ?? null, refColumns: [], onDelete: 'NO ACTION' })
  model.foreignKeys.push(fk)
  if (ref) await pickRef(fk, ref.key)
}
const refColumns = reactive<Record<string, { name: string; primary?: boolean }[]>>({}) // table key -> [column names]
async function pickRef(fk: DesignForeignKey, key: string) {
  const ref = tableNames.value.find((x) => x.key === key)
  if (!ref) return
  fk.refTable = ref.name
  fk.refSchema = ref.schema === sess.connection.schema ? null : ref.schema ?? null
  if (!refColumns[key]) {
    const cols = await call('conn/listColumns', { sId: sess.key, table: ref.name, schema: ref.schema }).catch(() => [])
    refColumns[key] = cols
  }
  const pk = refColumns[key].filter((c) => c.primary).map((c) => c.name)
  fk.refColumns = pk.length ? pk : refColumns[key].slice(0, 1).map((c) => c.name)
}
const refKey = (fk: DesignForeignKey) => tableNames.value.find((x) => x.name === fk.refTable && (fk.refSchema == null || x.schema === fk.refSchema))?.key

// --- script ------------------------------------------------------------------------
const clean = (): DdlTable => ({
  name: model.name.trim(),
  schema: model.schema,
  pkName: model.pkName,
  columns: model.columns.map((c) => ({ name: c.name.trim(), type: c.type.trim(), nullable: !!c.nullable && !c.primary, default: String(c.default ?? '').trim() || null, primary: !!c.primary, auto: !!c.auto, orig: c.orig })),
  indexes: model.indexes.filter((i) => i.columns.length).map((i) => ({ name: i.name.trim(), columns: [...i.columns], unique: !!i.unique })),
  foreignKeys: model.foreignKeys.filter((f) => f.columns.length && f.refTable && f.refColumns.length).map((f) => ({ name: f.name.trim(), columns: [...f.columns], refTable: f.refTable, refSchema: f.refSchema ?? null, refColumns: [...f.refColumns], onDelete: f.onDelete })),
})

const problems = computed(() => {
  const out: string[] = []
  const m = model
  if (!m.name.trim()) out.push(t('Dê um nome à tabela'))
  if (!m.columns.length) out.push(t('A tabela precisa de pelo menos uma coluna'))
  const names = m.columns.map((c) => c.name.trim().toLowerCase())
  if (names.some((n) => !n)) out.push(t('Toda coluna precisa de um nome'))
  const dup = names.find((n, i) => n && names.indexOf(n) !== i)
  if (dup) out.push(t('Coluna repetida: {name}', { name: dup }))
  if (m.columns.some((c) => !c.type.trim())) out.push(t('Toda coluna precisa de um tipo'))
  return out
})

const script = computed<{ statements: string[]; warnings: string[]; recreate?: boolean }>(() => {
  if (!loaded.value || problems.value.length) return { statements: [], warnings: [] }
  try {
    if (!before) return { statements: createTable(dialect, clean()), warnings: [] }
    // Columns carry `orig`; the before model knows indexes / FKs by name.
    const after = clean()
    return alterTable(dialect, before, after)
  } catch (e) {
    return { statements: [], warnings: [e.message] }
  }
})
const sql = computed(() => script.value.statements.join('\n\n'))
const changed = computed(() => script.value.statements.length > 0)
// What Apply runs: a statement made only of comment lines (a change the
// database can't make, left in the script with a warning) runs nothing.
const runnable = computed(() => script.value.statements.filter((s) => s.split('\n').some((l) => l.trim() && !l.trim().startsWith('--'))))

async function apply() {
  let statements = runnable.value
  if (!statements.length) return
  // SQLite's rebuild opens its own transaction; inside a manual one it can't.
  if (script.value.recreate && (!sess.tx.autoCommit || sess.tx.open)) statements = statements.filter((s) => !/^(BEGIN|COMMIT);$/.test(s))
  const ddlWarn = !sess.tx.autoCommit && ['mysql', 'oracle'].includes(dialect) ? '\n\n' + t('Atenção: neste banco DDL faz commit da transação aberta.') : ''
  if (!before && !confirm(t('Criar a tabela {name}?', { name: model.name }) + ddlWarn)) return
  if (before && !confirm(t('Aplicar {n} alteração na tabela {name}?|Aplicar {n} alterações na tabela {name}?', { n: statements.length, name: before.name }) + ddlWarn)) return
  applying.value = true
  try {
    const { results, tx } = await call<{ results: { kind: string; message?: string }[]; tx: TxState }>('query/run', { sId: sess.key, sql: statements.join('\n'), limit: 10 })
    sess.tx = tx
    const err = results.find((r) => r.kind === 'error')
    if (err) {
      const done = results.filter((r) => r.kind !== 'error').length
      toast(t('Falhou na instrução {i}: {error}', { i: done + 1, error: err.message }), 'error', 10000)
      if (done) toast(t('As instruções anteriores já foram executadas; confira a estrutura.'), 'info', 8000)
      return
    }
    toast(before ? t('Tabela alterada') : t('Tabela criada'), 'success')
    await refreshEntities(sess).catch(() => {})
    tab.table = model.name.trim()
    tab.title = t('Editar {name}', { name: tab.table })
    loaded.value = false
    await load()
    sess.txVersion++
  } catch (e) {
    toast(e.message, 'error', 8000)
  } finally {
    applying.value = false
  }
}

function openInEditor() {
  newQueryTab(sess, sql.value, isNew.value ? t('Nova tabela') : `ALTER ${model.name}`)
}

function reset() {
  loaded.value = false
  load()
}
</script>

<template>
  <div class="td">
    <div class="toolbar">
      <label class="tname">
        <span>{{ t('Tabela') }}</span>
        <input v-model="model.name" class="input mono" spellcheck="false" :placeholder="t('nome_da_tabela')" />
      </label>
      <span v-if="model.schema" class="muted">{{ t('em {schema}', { schema: model.schema }) }}</span>
      <span class="grow" />
      <button v-if="!isNew" class="btn ghost sm" :disabled="!changed || applying" @click="reset"><Icon name="undo" :size="12" /> {{ t('Descartar') }}</button>
      <button class="btn ghost sm" :disabled="!changed" @click="openInEditor"><Icon name="code" :size="12" /> {{ t('Abrir no editor') }}</button>
      <button class="btn primary sm" :disabled="!runnable.length || applying || !!problems.length" @click="apply">
        <Icon name="check" :size="12" /> {{ applying ? t('Aplicando…') : isNew ? t('Criar tabela') : t('Aplicar') }}
      </button>
    </div>

    <div v-if="error" class="err"><Icon name="alert" :size="16" /> <pre>{{ error }}</pre></div>
    <div v-else-if="loading" class="muted pad">{{ t('carregando…') }}</div>

    <div v-else class="body">
      <div class="forms">
        <section>
          <h3>{{ t('Colunas') }} <span>{{ model.columns.length }}</span>
            <span class="grow" /><button class="btn ghost sm" @click="addColumn"><Icon name="plus" :size="12" /> {{ t('Coluna') }}</button>
          </h3>
          <table class="grid">
            <thead>
              <tr>
                <th class="w-move" />
                <th>{{ t('Nome') }}</th>
                <th>{{ t('Tipo') }}</th>
                <th class="w-chk" :title="t('Chave primária')">PK</th>
                <th class="w-chk" :title="t('Não aceita NULL')">NOT NULL</th>
                <th v-if="hasAuto" class="w-chk" :title="t('Preenchida pelo banco (identity / auto incremento)')">AUTO</th>
                <th>{{ t('Padrão') }}</th>
                <th class="w-x" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="(c, i) in model.columns" :key="c.id" :class="{ added: !c.orig, renamed: c.orig && c.orig !== c.name }">
                <td class="w-move">
                  <button class="mini" :disabled="i === 0" :title="t('Subir')" @click="move(i, -1)"><Icon name="arrowUp" :size="11" /></button>
                  <button class="mini" :disabled="i === model.columns.length - 1" :title="t('Descer')" @click="move(i, 1)"><Icon name="arrowDown" :size="11" /></button>
                </td>
                <td><input class="cell mono" :value="c.name" spellcheck="false" :title="c.orig && c.orig !== c.name ? t('era {name}', { name: c.orig }) : ''" @input="renameColumn(c, ($event.target as HTMLInputElement).value)" /></td>
                <td><input v-model="c.type" class="cell mono" spellcheck="false" :list="`types-${tab.id}`" /></td>
                <td class="w-chk"><input v-model="c.primary" type="checkbox" /></td>
                <td class="w-chk"><input type="checkbox" :checked="!c.nullable || c.primary" :disabled="c.primary" @change="c.nullable = !($event.target as HTMLInputElement).checked" /></td>
                <td v-if="hasAuto" class="w-chk"><input v-model="c.auto" type="checkbox" :disabled="!!c.orig" :title="c.orig ? t('Só ao criar a coluna') : ''" /></td>
                <td><input v-model="c.default" class="cell mono" spellcheck="false" :placeholder="t('expressão SQL')" /></td>
                <td class="w-x"><button class="mini danger" :title="t('Remover coluna')" @click="removeColumn(i)"><Icon name="trash" :size="12" /></button></td>
              </tr>
            </tbody>
          </table>
          <datalist :id="`types-${tab.id}`"><option v-for="ty in types" :key="ty" :value="ty" /></datalist>
        </section>

        <section>
          <h3>{{ t('Índices') }} <span>{{ model.indexes.length }}</span>
            <span class="grow" /><button class="btn ghost sm" :disabled="!model.columns.length" @click="addIndex"><Icon name="plus" :size="12" /> {{ t('Índice') }}</button>
          </h3>
          <p v-if="!model.indexes.length" class="muted">{{ t('Nenhum índice além da chave primária.') }}</p>
          <div v-for="(ix, i) in model.indexes" :key="ix.id" class="rowbox">
            <input v-model="ix.name" class="input mono sm-in" spellcheck="false" />
            <label class="chk"><input v-model="ix.unique" type="checkbox" /> UNIQUE</label>
            <div class="chips">
              <button v-for="c in model.columns" :key="c.id" class="chip" :class="{ on: ix.columns.includes(c.name) }" @click="toggleIn(ix.columns, c.name)">
                {{ c.name }}<sup v-if="ix.columns.includes(c.name) && ix.columns.length > 1">{{ ix.columns.indexOf(c.name) + 1 }}</sup>
              </button>
            </div>
            <button class="mini danger" :title="t('Remover índice')" @click="model.indexes.splice(i, 1)"><Icon name="trash" :size="12" /></button>
          </div>
        </section>

        <section v-if="dialect !== 'clickhouse'">
          <h3>{{ t('Chaves estrangeiras') }} <span>{{ model.foreignKeys.length }}</span>
            <span class="grow" /><button class="btn ghost sm" :disabled="!tableNames.length" @click="addForeignKey"><Icon name="plus" :size="12" /> {{ t('Chave estrangeira') }}</button>
          </h3>
          <p v-if="!model.foreignKeys.length" class="muted">{{ t('Nenhuma chave estrangeira.') }}</p>
          <div v-for="(fk, i) in model.foreignKeys" :key="fk.id" class="rowbox fk">
            <input v-model="fk.name" class="input mono sm-in" spellcheck="false" />
            <div class="chips">
              <button v-for="c in model.columns" :key="c.id" class="chip" :class="{ on: fk.columns.includes(c.name) }" @click="toggleIn(fk.columns, c.name)">{{ c.name }}</button>
            </div>
            <span class="arrow">→</span>
            <select class="input sm-sel" :value="refKey(fk)" @change="pickRef(fk, ($event.target as HTMLSelectElement).value)">
              <option v-for="x in tableNames" :key="x.key" :value="x.key">{{ x.key }}</option>
            </select>
            <input class="input mono sm-in" :value="fk.refColumns.join(', ')" spellcheck="false" :title="t('Colunas referenciadas, separadas por vírgula')"
                   @change="fk.refColumns = ($event.target as HTMLInputElement).value.split(',').map((x) => x.trim()).filter(Boolean)" />
            <select v-model="fk.onDelete" class="input sm-sel" :title="t('Ao excluir a linha referenciada')">
              <option v-for="o in ON_DELETE" :key="o" :value="o">ON DELETE {{ o }}</option>
            </select>
            <button class="mini danger" :title="t('Remover chave estrangeira')" @click="model.foreignKeys.splice(i, 1)"><Icon name="trash" :size="12" /></button>
          </div>
        </section>
      </div>

      <aside class="script">
        <h3>{{ isNew ? 'CREATE' : 'ALTER' }} <span class="grow" /><span class="muted small">{{ t('{n} instrução|{n} instruções', { n: runnable.length }) }}</span></h3>
        <div v-for="p in problems" :key="p" class="warn"><Icon name="alert" :size="12" /> {{ p }}</div>
        <div v-for="w in script.warnings" :key="w" class="warn"><Icon name="info" :size="12" /> {{ w }}</div>
        <pre v-if="sql">{{ sql }}</pre>
        <p v-else-if="!problems.length" class="muted">{{ t('Nenhuma alteração ainda.') }}</p>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.td { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--surface-2); }
.toolbar { display: flex; align-items: center; gap: 10px; height: 44px; flex: none; padding: 0 12px; border-bottom: 1px solid var(--line-2); }
.tname { display: flex; align-items: center; gap: 8px; color: var(--fg-3); font-size: 12px; }
.tname .input { width: 260px; height: 28px; }
.grow { flex: 1; }
.pad { padding: 20px; }
.err { display: flex; gap: 10px; margin: 16px; padding: 12px 14px; border: 1px solid var(--line-2); border-left: 3px solid var(--fg); border-radius: 8px; }
.err pre { margin: 0; white-space: pre-wrap; font: 12px var(--mono); }
.body { flex: 1; min-height: 0; display: flex; }
.forms { flex: 1; min-width: 0; overflow: auto; padding: 4px 16px 24px; }
.script { width: min(440px, 40%); flex: none; overflow: auto; padding: 4px 16px 24px; border-left: 1px solid var(--line-2); background: var(--surface-1); }
section { margin-top: 14px; }
h3 { display: flex; align-items: center; gap: 8px; margin: 10px 0 8px; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--fg-2); }
h3 span { color: var(--fg-4); font-weight: 500; letter-spacing: 0; text-transform: none; }
h3 .grow { flex: 1; }
.grid { width: 100%; border-collapse: collapse; border: 1px solid var(--line-2); border-radius: 8px; overflow: hidden; }
.grid th { text-align: left; height: 28px; padding: 0 8px; background: var(--surface-3); color: var(--fg-3); font-size: 11px; font-weight: 600; border-bottom: 1px solid var(--line-3); white-space: nowrap; }
.grid td { height: 32px; padding: 0 4px; border-bottom: 1px solid var(--line); }
.grid tr:last-child td { border-bottom: 0; }
.grid tr.added td { background: rgba(255, 255, 255, 0.035); }
.grid tr.renamed td:nth-child(2) .cell { font-style: italic; }
.w-chk { width: 54px; text-align: center; }
.w-x { width: 34px; text-align: center; }
.w-move { width: 46px; white-space: nowrap; }
.cell { width: 100%; height: 26px; padding: 0 6px; border: 1px solid transparent; border-radius: 4px; background: transparent; color: var(--fg); font-size: 12px; }
.cell:hover { border-color: var(--line-2); }
.cell:focus { border-color: var(--fg-4); outline: 0; background: var(--surface-1); }
.mono { font-family: var(--mono); }
.mini { display: inline-grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--fg-3); cursor: pointer; }
.mini:hover:not(:disabled) { background: var(--sel-2); color: var(--fg); }
.mini:disabled { opacity: 0.3; cursor: default; }
.rowbox { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 8px 10px; margin-bottom: 6px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--surface-1); }
.sm-in { height: 26px; width: 200px; font-size: 12px; }
.sm-sel { height: 26px; font-size: 12px; max-width: 220px; }
.chk { display: flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--fg-2); }
.chips { display: flex; flex-wrap: wrap; gap: 4px; flex: 1; min-width: 120px; }
.chip { height: 22px; padding: 0 8px; border: 1px solid var(--line-2); border-radius: 11px; background: transparent; color: var(--fg-3); cursor: pointer; font: 11.5px var(--mono); }
.chip.on { background: var(--surface-5); color: var(--fg); border-color: var(--surface-6); }
.arrow { color: var(--fg-4); }
.warn { display: flex; gap: 6px; align-items: flex-start; margin-bottom: 6px; padding: 6px 8px; border-radius: 6px; background: var(--surface-3); color: var(--fg-2); font-size: 12px; }
.warn .icon { margin-top: 2px; }
pre { margin: 0; padding: 12px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--bg); color: var(--fg-2); font: 12px/1.55 var(--mono); white-space: pre-wrap; user-select: text; }
.small { font-size: 11px; }
</style>
