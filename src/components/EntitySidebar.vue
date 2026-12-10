<script setup lang="ts">
import { ref, reactive, computed, watch } from 'vue'
import { call } from '../lib/api'
import { openTableTab, newQueryTab, refreshEntities, selectSql, tableKey, toast, openErTab, caps, useSession, openObjectSource, openDesignTab, openAdminTab, openCompareTab, store } from '../lib/store'
import type { DbObject, TableInfo } from '../lib/store'
import { DDL_DIALECTS } from '../../shared/ddl.mts'
import Icon from './Icon.vue'
import SchemaPicker from './SchemaPicker.vue'
import ContextMenu from './ContextMenu.vue'
import type { Menu, MenuAction } from './ContextMenu.vue'
import { tableSnippets } from '../lib/snippets'
import { tableName } from '../lib/sqlText'
import { t } from '../lib/i18n'

/** A column as conn/listColumns lists it (what the tree and the snippets read). */
interface ColumnInfo { name: string; type: string; nullable?: boolean; primary?: boolean; references?: string | null; [key: string]: any }

const sess = useSession()

const filter = ref('')
const collapsed = reactive<Record<string, boolean>>({ table: false, view: false, matview: true, function: true, procedure: true, macro: true, package: true, trigger: true, sequence: true, type: true, event: true })

// Other objects of the schema, grouped by kind (sess.objects, see store.refreshEntities).
const OBJECT_GROUPS = computed(() => [
  { type: 'matview', label: t('Views materializadas'), icon: 'matview' },
  { type: 'function', label: t('Funções'), icon: 'fn' },
  { type: 'procedure', label: t('Procedures'), icon: 'fn' },
  { type: 'macro', label: t('Macros'), icon: 'fn' },
  { type: 'package', label: t('Pacotes'), icon: 'package' },
  { type: 'trigger', label: t('Triggers'), icon: 'trigger' },
  { type: 'sequence', label: t('Sequences'), icon: 'sequence' },
  { type: 'type', label: t('Tipos'), icon: 'type' },
  { type: 'event', label: t('Eventos'), icon: 'calendar' },
])
const objKey = (o: DbObject) => `${o.kind}:${o.schema ?? ''}.${o.table ?? ''}.${o.name}(${o.args ?? ''})`
const objLabel = (o: DbObject) => (o.kind === 'function' || o.kind === 'procedure') && o.args !== undefined && o.args !== null ? `${o.name}(${o.args})` : o.name
const objectGroups = computed(() => {
  const q = filter.value.trim().toLowerCase()
  return OBJECT_GROUPS.value
    .map((g) => ({ ...g, items: (sess.objects || []).filter((o) => o.kind === g.type && (!q || `${o.name} ${o.table ?? ''}`.toLowerCase().includes(q))) }))
    .filter((g) => g.items.length)
})

// What this engine supports beyond browsing.
const sqlEngine = computed(() => caps(sess).sql !== false)
const canDesign = computed(() => sqlEngine.value && DDL_DIALECTS.includes(sess.connection.dialect))
const canAdmin = computed(() => ['postgres', 'mysql', 'mssql', 'oracle', 'clickhouse', 'sqlite', 'duckdb', 'firebird'].includes(sess.connection.dialect))
const canWrite = computed(() => sqlEngine.value && !sess.connection.saved?.config?.readOnly)
const otherSessions = computed(() => store.sessions.filter((x) => x.key !== sess.key))

function openObject(o: DbObject) {
  if (o.kind === 'matview') return openTableTab(sess, { name: o.name, schema: o.schema, type: 'view' })
  openObjectSource(sess, o)
}

// SQL to call / use an object, as a snippet in a new tab.
function objectSnippet(o: DbObject) {
  const name = tableName(o.name, o.schema && o.schema !== sess.connection.schema ? o.schema : null)
  const d = sess.connection.dialect
  if (o.kind === 'function') return d === 'mssql' ? `select ${name}(\${1})` : `select ${name}(\${1:${o.args || ''}});`
  if (o.kind === 'procedure') return d === 'mssql' ? `exec ${name} \${1};` : d === 'oracle' ? `begin\n  ${name}(\${1});\nend;` : `call ${name}(\${1:${o.args || ''}});`
  if (o.kind === 'sequence') return d === 'postgres' ? `select nextval('${name.replace(/"/g, '')}');` : d === 'oracle' ? `select ${name}.nextval from dual;` : d === 'mssql' ? `select next value for ${name};` : `select nextval('${o.name}');`
  if (o.kind === 'matview') return `refresh materialized view ${name};`
  return null
}

function openObjectMenu(e: MouseEvent, o: DbObject) {
  e.preventDefault()
  const snip = objectSnippet(o)
  const dropKind = ({ matview: 'MATERIALIZED VIEW', function: 'FUNCTION', procedure: 'PROCEDURE', trigger: 'TRIGGER', sequence: 'SEQUENCE', type: 'TYPE', event: 'EVENT', macro: 'MACRO', package: 'PACKAGE' } as Record<string, string | undefined>)[o.kind]
  const target = tableName(o.name, o.schema && o.schema !== sess.connection.schema ? o.schema : null)
  const dropSql = o.kind === 'trigger' && ['postgres'].includes(sess.connection.dialect)
    ? `drop trigger ${tableName(o.name)} on ${tableName(o.table, o.schema && o.schema !== sess.connection.schema ? o.schema : null)};`
    : `drop ${dropKind!.toLowerCase()} ${target}${(o.kind === 'function' || o.kind === 'procedure') && sess.connection.dialect === 'postgres' ? `(${o.args || ''})` : ''};`
  menu.value = {
    x: e.clientX, y: e.clientY,
    items: [
      o.kind === 'matview' && { label: t('Abrir dados'), icon: 'table', run: () => openObject(o) },
      { label: t('Abrir código'), icon: 'code', run: () => openObjectSource(sess, o) },
      snip && { label: o.kind === 'function' || o.kind === 'procedure' ? t('Gerar chamada') : o.kind === 'sequence' ? t('Próximo valor') : t('Gerar REFRESH'), icon: 'play', run: () => openGenerated({ name: o.name }, o.kind.toUpperCase(), snip) },
      { label: t('Encontrar usos'), icon: 'find', run: () => (sess.dialog = { type: 'usages', props: { name: o.name, schema: o.schema } }) },
      { sep: true },
      { label: t('Copiar nome'), icon: 'copy', run: () => navigator.clipboard.writeText(o.name).then(() => toast(t('Nome copiado'), 'info', 1600)) },
      dropKind && { label: t('Gerar DROP'), icon: 'trash', danger: true, run: () => openGenerated({ name: o.name }, 'DROP', dropSql) },
    ],
  }
}

// "More tools" menu in the header.
function openTools(e: MouseEvent) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  menu.value = {
    x: r.left, y: r.bottom + 4,
    items: [
      canDesign.value && canWrite.value && { label: t('Nova tabela…'), icon: 'plus', run: () => openDesignTab(sess) },
      sqlEngine.value && canWrite.value && { label: t('Importar arquivo (CSV, Excel, JSON)…'), icon: 'import', run: () => (sess.dialog = { type: 'import', props: {} }) },
      sqlEngine.value && { label: t('Copiar para outra conexão…'), icon: 'transfer', disabled: !otherSessions.value.length, hint: otherSessions.value.length ? '' : t('abra outra conexão'), run: () => (sess.dialog = { type: 'transfer', props: {} }) },
      { sep: true },
      sqlEngine.value && { label: t('Comparar schemas…'), icon: 'compare', run: () => openCompareTab(sess) },
      sqlEngine.value && { label: t('Comparar dados…'), icon: 'compare', run: () => (sess.dialog = { type: 'dataCompare', props: {} }) },
      { sep: true },
      canAdmin.value && { label: t('Sessões e locks'), icon: 'activity', run: () => openAdminTab(sess, 'sessions') },
      canAdmin.value && { label: t('Usuários e permissões'), icon: 'users', run: () => openAdminTab(sess, 'users') },
      canAdmin.value && { label: t('Saúde do servidor'), icon: 'server', run: () => openAdminTab(sess, 'stats') },
    ],
  }
}
const expanded = reactive<Record<string, ColumnInfo[] | 'loading'>>({}) // key -> columns | 'loading'
const refreshing = ref(false)

const groups = computed(() => {
  const q = filter.value.trim().toLowerCase()
  const match = (t: TableInfo) => !q || tableKey(t, sess).toLowerCase().includes(q)
  return [
    { type: 'table', label: t('Tabelas'), items: sess.tables.filter((t) => t.type === 'table' && match(t)) },
    { type: 'view', label: t('Views'), items: sess.tables.filter((t) => t.type === 'view' && match(t)) },
  ].filter((g) => g.items.length || !q)
})

// MySQL connected without a default database: nothing to list yet.
const needsDatabase = computed(() => sess.connection.dialect === 'mysql' && !sess.connection.schema)

// Column lists belong to the previous database / schema.
watch(() => sess.connection.schema, () => {
  for (const k of Object.keys(expanded)) delete expanded[k]
  filter.value = ''
})

async function toggle(t: TableInfo) {
  const k = tableKey(t, sess)
  if (expanded[k]) return delete expanded[k]
  expanded[k] = 'loading'
  try {
    expanded[k] = await call('conn/listColumns', { sId: sess.connection.sId, table: t.name, schema: t.schema })
  } catch (e) {
    delete expanded[k]
    toast(e.message, 'error')
  }
}

// --- right-click: open, generate SQL from the real columns, copy, export ----
const menu = ref<Menu | null>(null)

async function columnsOf(t: TableInfo): Promise<ColumnInfo[]> {
  const cached = expanded[tableKey(t, sess)]
  if (Array.isArray(cached)) return cached
  return call('conn/listColumns', { sId: sess.connection.sId, table: t.name, schema: t.schema })
}

// New query tab whose SQL expands as a snippet (Tab walks the value fields).
function openGenerated(t: { name: string }, kind: string, body: string) {
  const tab = newQueryTab(sess, '', `${kind} ${t.name}`)
  tab.snippet = body
}

async function openMenu(e: MouseEvent, tbl: TableInfo) {
  e.preventDefault()
  const { clientX: x, clientY: y } = e
  let gen = null
  // SQL generation only makes sense where the query language is SQL.
  if (caps(sess).sql !== false) {
    try {
      gen = tableSnippets(tbl, await columnsOf(tbl))
    } catch (err) {
      toast(err.message, 'error')
    }
  }
  const isTable = tbl.type !== 'view'
  const g = (kind: string, label: string, body: string | null | undefined, extra: { danger?: boolean } = {}): MenuAction | '' | null | undefined => body && { label, icon: 'code', run: () => openGenerated(tbl, kind, body), ...extra }
  menu.value = {
    x, y,
    items: [
      { label: t('Abrir dados'), icon: 'table', run: () => openTableTab(sess, tbl) },
      { label: t('Estrutura'), icon: 'structure', run: () => openTableTab(sess, tbl, 'structure') },
      isTable && canDesign.value && canWrite.value && { label: t('Editar estrutura…'), icon: 'edit', run: () => openDesignTab(sess, tbl) },
      !isTable && sqlEngine.value && { label: t('Abrir código'), icon: 'code', run: () => openObjectSource(sess, { kind: 'view', name: tbl.name, schema: tbl.schema }) },
      { sep: true },
      gen && g('SELECT', t('Gerar SELECT'), gen.select),
      gen && g('JOIN', t('Gerar SELECT com JOINs (FKs)'), gen.join),
      gen && isTable && g('INSERT', t('Gerar INSERT'), gen.insert),
      gen && isTable && g('UPDATE', t('Gerar UPDATE'), gen.update),
      gen && isTable && g('DELETE', t('Gerar DELETE'), gen.delete, { danger: true }),
      { sep: true },
      { label: t('Copiar nome'), icon: 'copy', run: () => navigator.clipboard.writeText(tableName(tbl.name, tbl.schema)).then(() => toast(t('Nome copiado'), 'info', 1600)) },
      { label: t('Exportar dados…'), icon: 'export', run: () => (sess.dialog = { type: 'export', props: { tables: [tbl] } }) },
      isTable && sqlEngine.value && canWrite.value && { label: t('Importar dados…'), icon: 'import', run: () => (sess.dialog = { type: 'import', props: { table: tbl } }) },
      isTable && sqlEngine.value && canWrite.value && { label: t('Gerar dados de teste…'), icon: 'wand', run: () => (sess.dialog = { type: 'mock', props: { table: tbl } }) },
      sqlEngine.value && otherSessions.value.length && { label: t('Copiar para outra conexão…'), icon: 'transfer', run: () => (sess.dialog = { type: 'transfer', props: { tables: [tbl] } }) },
      isTable && sqlEngine.value && { label: t('Comparar dados…'), icon: 'compare', run: () => (sess.dialog = { type: 'dataCompare', props: { table: tbl } }) },
      sqlEngine.value && { label: t('Encontrar usos'), icon: 'find', run: () => (sess.dialog = { type: 'usages', props: { name: tbl.name, schema: tbl.schema } }) },
    ],
  }
}

async function refresh() {
  refreshing.value = true
  try {
    await refreshEntities(sess)
    for (const k of Object.keys(expanded)) delete expanded[k]
  } catch (e) {
    toast(e.message, 'error')
  } finally {
    refreshing.value = false
  }
}
</script>

<template>
  <div class="ents">
    <div class="head">
      <div class="title">
        <span class="label">{{ sess.connection.saved?.name || sess.connection.database || t('Banco') }}</span>
        <span class="n">{{ sess.tables.length }}</span>
      </div>
      <div class="tools">
        <button v-if="caps(sess).er" class="btn ghost icon sm" :title="t('Diagrama ER')" :disabled="needsDatabase" @click="openErTab(sess)"><Icon name="diagram" :size="14" /></button>
        <button class="btn ghost icon sm" :title="t('Exportar dados')" :disabled="needsDatabase" @click="sess.dialog = { type: 'export', props: {} }"><Icon name="export" :size="14" /></button>
        <button v-if="caps(sess).backup" class="btn ghost icon sm" :title="t('Backup')" :disabled="needsDatabase" @click="sess.dialog = { type: 'backup' }"><Icon name="archive" :size="14" /></button>
        <button v-if="caps(sess).restore" class="btn ghost icon sm" :title="t('Restaurar backup')" :disabled="needsDatabase" @click="sess.dialog = { type: 'restore' }"><Icon name="upload" :size="14" /></button>
        <button class="btn ghost icon sm" :title="t('Recarregar')" :disabled="refreshing" @click="refresh">
          <Icon name="refresh" :size="14" :class="{ spin: refreshing }" />
        </button>
        <button class="btn ghost icon sm" :title="t('Mais ferramentas')" :disabled="needsDatabase" @click="openTools"><Icon name="more" :size="14" /></button>
      </div>
    </div>

    <!-- (one file or folder: nothing to pick) -->
    <SchemaPicker v-if="sess.connection.dialect !== 'sqlite' && sess.connection.engine !== 'files'" />

    <div class="search">
      <Icon name="filter" :size="13" />
      <input v-model="filter" :placeholder="t('Filtrar entidades')" spellcheck="false" />
      <button v-if="filter" class="clear" @click="filter = ''"><Icon name="close" :size="12" /></button>
    </div>

    <div class="tree">
      <div v-if="needsDatabase" class="pick-hint">
        <Icon name="database" :size="20" />
        {{ t('Escolha um banco acima para ver as tabelas') }}
      </div>
      <div v-for="g in needsDatabase ? [] : groups" :key="g.type" class="group">
        <button class="group-head" @click="collapsed[g.type] = !collapsed[g.type]">
          <Icon name="chevron" :size="12" class="chev" :class="{ open: !collapsed[g.type] }" />
          {{ g.label }} <span class="n">{{ g.items.length }}</span>
        </button>
        <template v-if="!collapsed[g.type]">
          <div v-if="!g.items.length" class="none">{{ t('Nenhuma') }}</div>
          <div v-for="tbl in g.items" :key="tableKey(tbl, sess)">
            <div class="item" :title="tableKey(tbl, sess)" @click="openTableTab(sess, tbl)" @contextmenu="openMenu($event, tbl)">
              <button class="exp" @click.stop="toggle(tbl)">
                <Icon name="chevron" :size="12" class="chev" :class="{ open: expanded[tableKey(tbl, sess)] }" />
              </button>
              <Icon :name="tbl.type === 'view' ? 'view' : 'table'" :size="14" class="kind" />
              <span class="name">{{ tableKey(tbl, sess) }}</span>
              <span class="acts">
                <button :title="t('Nova consulta SELECT')" @click.stop="newQueryTab(sess, selectSql(sess, tbl), tbl.name)"><Icon name="code" :size="13" /></button>
                <button :title="t('Estrutura')" @click.stop="openTableTab(sess, tbl, 'structure')"><Icon name="structure" :size="13" /></button>
                <button :title="t('Exportar')" @click.stop="sess.dialog = { type: 'export', props: { tables: [tbl] } }"><Icon name="export" :size="13" /></button>
              </span>
            </div>
            <div v-if="expanded[tableKey(tbl, sess)] === 'loading'" class="col muted">{{ t('carregando…') }}</div>
            <div v-for="c in (Array.isArray(expanded[tableKey(tbl, sess)]) ? expanded[tableKey(tbl, sess)] as ColumnInfo[] : [])" :key="c.name" class="col"
                 :title="`${c.name} ${c.type}${c.nullable ? '' : ' NOT NULL'}${c.references ? ' → ' + c.references : ''}`">
              <Icon :name="c.primary ? 'key' : c.references ? 'link' : 'column'" :size="12" class="col-ico" :class="{ pk: c.primary }" />
              <span class="col-name">{{ c.name }}</span>
              <span class="col-type">{{ c.type }}</span>
            </div>
          </div>
        </template>
      </div>
      <div v-for="g in needsDatabase ? [] : objectGroups" :key="g.type" class="group">
        <button class="group-head" @click="collapsed[g.type] = !collapsed[g.type]">
          <Icon name="chevron" :size="12" class="chev" :class="{ open: !collapsed[g.type] }" />
          {{ g.label }} <span class="n">{{ g.items.length }}</span>
        </button>
        <template v-if="!collapsed[g.type]">
          <div v-for="o in g.items" :key="objKey(o)" class="item obj" :title="[objLabel(o), o.detail].filter(Boolean).join(' · ')"
               @click="openObject(o)" @contextmenu="openObjectMenu($event, o)">
            <Icon :name="g.icon" :size="14" class="kind" />
            <span class="name">{{ objLabel(o) }}</span>
            <span v-if="o.detail" class="obj-detail">{{ o.detail }}</span>
          </div>
        </template>
      </div>
    </div>
    <ContextMenu :menu="menu" @close="menu = null" />
  </div>
</template>

<style scoped>
.ents { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.head { display: flex; align-items: center; justify-content: space-between; height: 40px; padding: 0 8px 0 14px; }
.tools { display: flex; gap: 0; flex: none; }
.tools .btn { width: 26px; padding: 0; }
.title { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.label { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--fg-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.n { font-size: 11px; color: var(--fg-4); font-weight: 500; letter-spacing: 0; text-transform: none; }

.search {
  display: flex; align-items: center; gap: 8px;
  margin: 0 10px 8px; padding: 0 8px; height: 28px;
  border: 1px solid var(--line-2); border-radius: var(--radius);
  background: var(--surface-2); color: var(--fg-4);
}
.search:focus-within { border-color: var(--fg-4); color: var(--fg-2); }
.search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--fg); }
.search input::placeholder { color: var(--fg-4); }
.clear { border: 0; background: transparent; color: var(--fg-3); cursor: pointer; padding: 2px; display: grid; }

.tree { flex: 1; overflow: auto; padding: 0 6px 16px; }
.group-head {
  display: flex; align-items: center; gap: 6px; width: 100%;
  padding: 6px 6px; border: 0; background: transparent;
  font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
  color: var(--fg-3); cursor: pointer; text-align: left;
}
.group-head:hover { color: var(--fg-2); }
.chev { transition: transform 0.12s; color: var(--fg-4); }
.chev.open { transform: rotate(90deg); }
.pick-hint { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 32px 16px; color: var(--fg-4); text-align: center; }
.none { padding: 2px 30px 6px; color: var(--fg-4); }

.item {
  display: flex; align-items: center; gap: 6px;
  height: 26px; padding: 0 4px 0 2px;
  border-radius: 5px; cursor: pointer; color: var(--fg-2);
}
.item:hover { background: var(--sel); color: var(--fg); }
.exp { display: grid; place-items: center; width: 18px; height: 18px; border: 0; border-radius: 4px; background: transparent; cursor: pointer; padding: 0; }
.exp:hover { background: var(--sel-2); }
.kind { color: var(--fg-3); }
.name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.acts { display: none; gap: 2px; }
.item:hover .acts { display: flex; }
.acts button { display: grid; place-items: center; width: 22px; height: 22px; border: 0; border-radius: 4px; background: transparent; color: var(--fg-3); cursor: pointer; }
.acts button:hover { background: var(--sel-2); color: var(--fg); }

.col { display: flex; align-items: center; gap: 6px; height: 22px; padding: 0 8px 0 30px; color: var(--fg-3); font-size: 12px; }
.col-ico { color: var(--fg-4); }
.col-ico.pk { color: var(--fg); }
.col-name { color: var(--fg-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.col-type { margin-left: auto; padding-left: 8px; font: 11px var(--mono); color: var(--fg-4); white-space: nowrap; }
.item.obj { padding-left: 22px; }
.obj-detail { flex: none; max-width: 34%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 11px var(--mono); color: var(--fg-4); }
.spin { animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
