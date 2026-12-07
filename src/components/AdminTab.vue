<script setup lang="ts">
// Server administration for one connection: live sessions (cancel / end
// them), locks and who blocks whom, users / roles and their grants, and a few
// health numbers. Reads run on a separate monitor connection (admin.cjs).
import { ref, reactive, computed, watch, onBeforeUnmount } from 'vue'
import type { PropType } from 'vue'
import { call } from '../lib/api'
import { toast, useSession, newQueryTab } from '../lib/store'
import type { AdminTab as AdminTabState } from '../lib/store'
import { t } from '../lib/i18n'
import Icon from './Icon.vue'

/** What this engine's admin module offers (admin/features, electron/lib/admin.cts). */
interface AdminFeatures {
  sessions?: boolean
  locks?: boolean
  users?: boolean
  stats?: boolean
  cancel?: boolean
  kill?: boolean
}
/** A grid of admin/sessions, admin/locks, admin/users or admin/grants; admin/stats answers metrics and sections. */
interface AdminGrid {
  fields: string[]
  rows: unknown[][]
  /** Column holding the session id (sessions). */
  pid?: string
  /** The editor's own session id. */
  self?: unknown
  /** Column holding the user name (users). */
  key?: string
  metrics?: { label: string; value: unknown; hint?: string }[]
  sections?: { title: string; hint?: string; fields: string[]; rows: unknown[][] }[]
}
/** admin/grants for the picked user: loading, failed, or its grid. */
type GrantsState = Partial<AdminGrid> & { loading?: boolean; error?: string }

const props = defineProps({ tab: { type: Object as PropType<AdminTabState>, required: true }, active: Boolean })
const tab = props.tab
const sess = useSession()
const dialect = sess.connection.dialect

const features = ref<AdminFeatures | null>(null)
const data = reactive<Record<string, AdminGrid | null>>({ sessions: null, locks: null, users: null, stats: null })
const errors = reactive<Record<string, string | null>>({})
const loading = ref(false)
const filter = ref('')
const selected = ref<number | null>(null) // row index in the current grid
const grants = ref<GrantsState | null>(null)
const auto = ref(true)
let timer: ReturnType<typeof setInterval> | undefined

const VIEWS = computed(() => [
  { id: 'sessions', label: t('Sessões'), icon: 'activity', on: features.value?.sessions },
  { id: 'locks', label: t('Locks'), icon: 'lock', on: features.value?.locks },
  { id: 'users', label: t('Usuários e permissões'), icon: 'users', on: features.value?.users },
  { id: 'stats', label: t('Servidor'), icon: 'server', on: features.value?.stats },
].filter((v) => v.on))

async function init() {
  features.value = await call('admin/features', { sId: sess.key }).catch(() => ({}))
  if (!VIEWS.value.some((v) => v.id === tab.view)) tab.view = VIEWS.value[0]?.id
  await load()
}

async function load(quiet = false) {
  const view = tab.view
  if (!view) return
  if (!quiet) loading.value = true
  try {
    data[view] = await call(`admin/${view}`, { sId: sess.key })
    errors[view] = null
  } catch (e) {
    errors[view] = e.message
  } finally {
    loading.value = false
  }
}

watch(() => props.active, (a) => {
  if (a && !features.value) init()
  else if (a) load(true)
}, { immediate: true })
watch(() => tab.view, () => {
  selected.value = null
  grants.value = null
  filter.value = ''
  if (features.value) load()
})

// Sessions and locks refresh every 3 s while the tab is on screen.
function schedule() {
  clearInterval(timer)
  timer = setInterval(() => {
    if (props.active && auto.value && (tab.view === 'sessions' || tab.view === 'locks') && !document.hidden) load(true)
  }, 3000)
}
schedule()
onBeforeUnmount(() => clearInterval(timer))

const grid = computed(() => data[tab.view])
const rows = computed(() => {
  const g = grid.value
  if (!g?.rows) return []
  const q = filter.value.trim().toLowerCase()
  return g.rows.map((r, i) => ({ r, i })).filter(({ r }) => !q || r.some((v) => v !== null && String(v).toLowerCase().includes(q)))
})
const colIndex = (name: unknown) => (grid.value?.fields || []).findIndex((f) => String(f).toLowerCase() === String(name).toLowerCase())
const pidOf = (row: unknown[]) => row[colIndex(grid.value!.pid)]
const isSelf = (row: unknown[]) => grid.value?.self != null && String(pidOf(row)) === String(grid.value.self)
const selRow = computed(() => (selected.value === null ? null : grid.value?.rows?.[selected.value]))
const queryOf = (row: unknown[] | null | undefined) => row?.[colIndex('query')]

const show = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))
const isNum = (v: unknown) => typeof v === 'number' || typeof v === 'bigint'

async function kill(mode: 'cancel' | 'terminate') {
  const row = selRow.value
  if (!row) return
  const pid = pidOf(row)
  const what = mode === 'terminate' ? t('Encerrar a sessão {pid}? A conexão cai e a transação aberta é desfeita.', { pid }) : t('Cancelar a consulta em execução na sessão {pid}?', { pid })
  if (isSelf(row) && !confirm(t('Essa é a conexão do seu editor.') + '\n\n' + what)) return
  if (!isSelf(row) && !confirm(what)) return
  try {
    await call('admin/kill', { sId: sess.key, pid, mode })
    toast(mode === 'terminate' ? t('Sessão encerrada') : t('Cancelamento enviado'), 'success')
    load(true)
  } catch (e) {
    toast(e.message, 'error', 6000)
  }
}

async function pick(i: number) {
  selected.value = i
  if (tab.view !== 'users') return
  grants.value = { loading: true }
  const key = grid.value!.rows[i][colIndex(grid.value!.key)]
  try {
    grants.value = await call('admin/grants', { sId: sess.key, user: key })
  } catch (e) {
    grants.value = { error: e.message }
  }
}

// --- SQL templates for users -------------------------------------------------------------
const db = sess.connection.database || 'db'
const schema = sess.connection.schema || 'public'
function newUserSql() {
  return ({
    postgres: `create role novo_usuario login password 'troque-esta-senha';\ngrant connect on database "${db}" to novo_usuario;\ngrant usage on schema "${schema}" to novo_usuario;\ngrant select, insert, update, delete on all tables in schema "${schema}" to novo_usuario;\nalter default privileges in schema "${schema}" grant select, insert, update, delete on tables to novo_usuario;`,
    mysql: `create user 'novo_usuario'@'%' identified by 'troque-esta-senha';\ngrant select, insert, update, delete on \`${db}\`.* to 'novo_usuario'@'%';`,
    mssql: `create login novo_usuario with password = 'Troque-Esta-Senha1';\ncreate user novo_usuario for login novo_usuario;\nalter role db_datareader add member novo_usuario;\nalter role db_datawriter add member novo_usuario;`,
    oracle: `create user novo_usuario identified by "troque-esta-senha";\ngrant create session to novo_usuario;\ngrant select any table to novo_usuario;`,
    clickhouse: `create user novo_usuario identified with sha256_password by 'troque-esta-senha';\ngrant select on ${db}.* to novo_usuario;`,
    firebird: `create user novo_usuario password 'troque-esta-senha';`,
  } as Record<string, string>)[dialect]
}
function userSql(kind: 'grant' | 'revoke' | 'password' | 'drop') {
  const row = selRow.value
  if (!row) return
  const key = String(row[colIndex(grid.value!.key)])
  const name = dialect === 'mysql' ? key : dialect === 'mssql' ? `[${key.replace(/]/g, ']]')}]` : dialect === 'clickhouse' ? `\`${key}\`` : `"${key.replace(/"/g, '""')}"`
  const sql = ({
    grant: {
      postgres: `grant select on all tables in schema "${schema}" to ${name};`,
      mysql: `grant select on \`${db}\`.* to ${name};`,
      mssql: `alter role db_datareader add member ${name};`,
      oracle: `grant select on tabela to ${name};`,
      clickhouse: `grant select on ${db}.* to ${name};`,
      firebird: `grant select on tabela to user ${name};`,
    },
    revoke: {
      postgres: `revoke all on all tables in schema "${schema}" from ${name};`,
      mysql: `revoke all privileges, grant option from ${name};`,
      mssql: `alter role db_datawriter drop member ${name};`,
      oracle: `revoke select any table from ${name};`,
      clickhouse: `revoke all on *.* from ${name};`,
      firebird: `revoke all on all from user ${name};`,
    },
    password: {
      postgres: `alter role ${name} password 'nova-senha';`,
      mysql: `alter user ${name} identified by 'nova-senha';`,
      mssql: `alter login ${name} with password = 'Nova-Senha1';`,
      oracle: `alter user ${name} identified by "nova-senha";`,
      clickhouse: `alter user ${name} identified with sha256_password by 'nova-senha';`,
      firebird: `alter user ${name} password 'nova-senha';`,
    },
    drop: {
      postgres: `-- ${t('objetos do usuário precisam de outro dono antes')}\nreassign owned by ${name} to current_user;\ndrop owned by ${name};\ndrop role ${name};`,
      mysql: `drop user ${name};`,
      mssql: `drop user ${name};\ndrop login ${name};`,
      oracle: `drop user ${name} cascade;`,
      clickhouse: `drop user ${name};`,
      firebird: `drop user ${name};`,
    },
  } as Record<string, Record<string, string>>)[kind][dialect]
  newQueryTab(sess, sql, `${kind.toUpperCase()} ${key}`)
}
</script>

<template>
  <div class="admin">
    <div class="bar">
      <div class="tseg">
        <button v-for="v in VIEWS" :key="v.id" :class="{ on: tab.view === v.id }" @click="tab.view = v.id"><Icon :name="v.icon" :size="12" /> {{ v.label }}</button>
      </div>
      <input v-if="tab.view !== 'stats'" v-model="filter" class="input filter" :placeholder="t('Filtrar')" />
      <span class="grow" />
      <label v-if="tab.view === 'sessions' || tab.view === 'locks'" class="check small" :title="t('Atualiza a cada 3 segundos')"><input v-model="auto" type="checkbox" /> {{ t('Ao vivo') }}</label>
      <button class="btn ghost sm" :disabled="loading" @click="load()"><Icon name="refresh" :size="12" /> {{ t('Atualizar') }}</button>
    </div>

    <div v-if="features && !VIEWS.length" class="empty">{{ t('Este banco não expõe sessões, usuários ou estatísticas.') }}</div>
    <div v-else-if="errors[tab.view]" class="tnote bad pad"><Icon name="alert" :size="14" /> {{ errors[tab.view] }}</div>
    <div v-else-if="!grid" class="muted pad">{{ t('carregando…') }}</div>

    <!-- server health -->
    <div v-else-if="tab.view === 'stats'" class="scroll">
      <div class="metrics">
        <div v-for="m in grid.metrics" :key="m.label" class="metric" :title="m.hint || ''">
          <span class="ml">{{ m.label }}</span>
          <b>{{ m.value ?? '—' }}</b>
          <span v-if="m.hint" class="mh">{{ m.hint }}</span>
        </div>
      </div>
      <section v-for="s in grid.sections" :key="s.title">
        <h3>{{ s.title }} <span v-if="s.hint" class="muted">{{ s.hint }}</span></h3>
        <div class="ttable-wrap">
          <table class="ttable">
            <thead><tr><th v-for="f in s.fields" :key="f">{{ f }}</th></tr></thead>
            <tbody><tr v-for="(r, i) in s.rows" :key="i"><td v-for="(v, j) in r" :key="j" :class="{ num: isNum(v), null: v === null }">{{ show(v) }}</td></tr></tbody>
          </table>
        </div>
      </section>
    </div>

    <!-- sessions / locks / users -->
    <div v-else class="split">
      <div class="ttable-wrap main">
        <table class="ttable">
          <thead><tr><th v-for="f in grid.fields" :key="f">{{ f }}</th></tr></thead>
          <tbody>
            <tr v-for="{ r, i } in rows" :key="i" class="clickable" :class="{ on: selected === i, self: tab.view === 'sessions' && isSelf(r) }" @click="pick(i)">
              <td v-for="(v, j) in r" :key="j" :class="{ num: isNum(v), null: v === null }">{{ show(v) }}</td>
            </tr>
          </tbody>
        </table>
        <div v-if="!rows.length" class="muted pad">{{ filter ? t('Nada com esse filtro.') : tab.view === 'locks' ? t('Nenhum lock em espera agora.') : t('Nada por aqui.') }}</div>
      </div>

      <aside class="side">
        <template v-if="tab.view === 'sessions'">
          <p class="muted small">{{ t('{n} sessão|{n} sessões', { n: grid.rows.length }) }}{{ grid.self != null ? ` · ${t('a do seu editor está marcada')}` : '' }}</p>
          <template v-if="selRow">
            <h4>{{ t('Sessão {pid}', { pid: pidOf(selRow) }) }} <span v-if="isSelf(selRow)" class="tbadge strong">{{ t('seu editor') }}</span></h4>
            <pre v-if="queryOf(selRow)" class="tpre">{{ queryOf(selRow) }}</pre>
            <div class="actions">
              <button v-if="features!.cancel" class="btn sm" @click="kill('cancel')"><Icon name="stop" :size="12" /> {{ t('Cancelar consulta') }}</button>
              <button v-if="features!.kill" class="btn sm" @click="kill('terminate')"><Icon name="power" :size="12" /> {{ t('Encerrar sessão') }}</button>
            </div>
          </template>
          <p v-else class="muted small">{{ t('Clique numa sessão para ver a consulta e cancelá-la.') }}</p>
        </template>

        <template v-else-if="tab.view === 'locks'">
          <p class="muted small">{{ t('Quem espera por quem. Encerre a sessão que bloqueia na aba Sessões.') }}</p>
          <pre v-if="selRow && queryOf(selRow)" class="tpre">{{ queryOf(selRow) }}</pre>
        </template>

        <template v-else-if="tab.view === 'users'">
          <button class="btn sm" @click="newQueryTab(sess, newUserSql(), t('Novo usuário'))"><Icon name="plus" :size="12" /> {{ t('Novo usuário (SQL)') }}</button>
          <template v-if="selRow">
            <h4>{{ selRow[colIndex(grid.key)] }}</h4>
            <div class="actions">
              <button class="btn ghost sm" @click="userSql('grant')">GRANT</button>
              <button class="btn ghost sm" @click="userSql('revoke')">REVOKE</button>
              <button class="btn ghost sm" @click="userSql('password')">{{ t('Trocar senha') }}</button>
              <button class="btn ghost sm" @click="userSql('drop')">DROP</button>
            </div>
            <div v-if="grants?.loading" class="muted small">{{ t('carregando…') }}</div>
            <div v-else-if="grants?.error" class="tnote bad"><Icon name="alert" :size="14" /> {{ grants.error }}</div>
            <div v-else-if="grants" class="ttable-wrap grants">
              <table class="ttable">
                <thead><tr><th v-for="f in grants.fields" :key="f">{{ f }}</th></tr></thead>
                <tbody><tr v-for="(r, i) in grants.rows" :key="i"><td v-for="(v, j) in r" :key="j" :class="{ null: v === null }">{{ show(v) }}</td></tr></tbody>
              </table>
              <div v-if="!grants.rows!.length" class="muted pad small">{{ t('Nenhuma permissão direta.') }}</div>
            </div>
          </template>
          <p v-else class="muted small">{{ t('Clique num usuário para ver as permissões.') }}</p>
        </template>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.admin { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--surface-2); }
.bar { display: flex; align-items: center; gap: 10px; height: 44px; flex: none; padding: 0 12px; border-bottom: 1px solid var(--line-2); }
.tseg button { display: inline-flex; align-items: center; gap: 6px; }
.filter { width: 220px; height: 28px; }
.small { font-size: 12px; }
.pad { padding: 16px; }
.split { flex: 1; min-height: 0; display: flex; }
.main { flex: 1; min-width: 0; margin: 10px; border-radius: 8px; }
.ttable td { max-width: 420px; }
.ttable tr.self td:first-child { box-shadow: inset 3px 0 0 var(--fg); }
.side { width: 340px; flex: none; overflow: auto; padding: 12px 14px; border-left: 1px solid var(--line-2); background: var(--surface-1); }
.side h4 { display: flex; gap: 8px; align-items: center; margin: 14px 0 8px; font-size: 13px; }
.side .tpre { max-height: 300px; margin-bottom: 10px; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
.grants { max-height: 50vh; }
.scroll { flex: 1; overflow: auto; padding: 14px 16px 24px; }
.metrics { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 10px; margin-bottom: 18px; }
.metric { display: flex; flex-direction: column; gap: 4px; padding: 12px 14px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--surface-1); }
.metric b { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
.ml { font-size: 11.5px; color: var(--fg-3); }
.mh { font-size: 11px; color: var(--fg-4); }
section { margin-bottom: 18px; }
h3 { display: flex; gap: 8px; align-items: baseline; margin: 0 0 8px; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--fg-2); }
h3 .muted { font-weight: 400; letter-spacing: 0; text-transform: none; }
</style>
