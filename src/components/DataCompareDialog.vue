<script setup lang="ts">
// Compare the rows of two tables (on this connection or another open one) by
// key: same, different, only on one side. The result comes with a script
// that makes the target equal to the source.
import { reactive, ref, computed, watch } from 'vue'
import type { PropType } from 'vue'
import { call } from '../lib/api'
import { startJob, toast, tableKey, useSession, store, sessionLabel, newQueryTab, showSession, cancelJob } from '../lib/store'
import type { Session, TableInfo } from '../lib/store'
import { t } from '../lib/i18n'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

/** A column as conn/listColumns lists it (only what this dialog reads). */
interface ColumnInfo { name: string; primary?: boolean }

/** What the compare/data job returns (electron/lib/compare.cts compareData). */
interface DataCompareResult {
  key: string[]
  columns: string[]
  fields: string[]
  same: number
  different: number
  onlyInSource: number
  onlyInTarget: number
  rows: number
  samples: {
    different: { key: unknown[]; changes: { column: string; source: unknown; target: unknown }[] }[]
    onlyInSource: unknown[][]
    onlyInTarget: unknown[][]
  }
  script: string[]
  scriptTruncated: boolean
}

const props = defineProps({ table: { type: Object as PropType<TableInfo | null>, default: null } })
const emit = defineEmits<{ close: [] }>()
const sess = useSession()

const sqlSessions = computed(() => store.sessions.filter((x) => x.connection.caps?.sql !== false))
const tablesOf = (s: Session | null | undefined) => (s?.tables || []).filter((x) => x.type === 'table' || x.type === 'view')
const first = props.table || tablesOf(sess)[0]
const form = reactive({
  source: first ? tableKey(first, sess) : '',
  targetSId: sqlSessions.value.find((x) => x.key !== sess.key)?.key ?? sess.key,
  target: '',
  key: [] as string[],
  columns: [] as string[],
})
const srcCols = ref<ColumnInfo[]>([])
const jobId = ref<string | null>(null)
const result = ref<DataCompareResult | null>(null)
const failed = ref<string | null>(null)
const tab = ref<'different' | 'onlyInSource' | 'onlyInTarget'>('different')

const targetSess = computed(() => store.sessions.find((x) => x.key === form.targetSId))
const srcTable = computed(() => tablesOf(sess).find((x) => tableKey(x, sess) === form.source))
const dstTable = computed(() => tablesOf(targetSess.value).find((x) => tableKey(x, targetSess.value) === form.target))

// Same name on the other side by default (another table if comparing within one connection).
watch(() => [form.source, form.targetSId], () => {
  const list = tablesOf(targetSess.value)
  const isSelf = (x: TableInfo) => form.targetSId === sess.key && tableKey(x, sess) === form.source
  const pick = list.find((x) => srcTable.value && x.name.toLowerCase() === srcTable.value.name.toLowerCase() && !isSelf(x)) || list.find((x) => !isSelf(x))
  form.target = pick ? tableKey(pick, targetSess.value) : ''
}, { immediate: true })

watch(srcTable, async (tb) => {
  srcCols.value = tb ? await call('conn/listColumns', { sId: sess.key, table: tb.name, schema: tb.schema }).catch(() => []) : []
  form.key = srcCols.value.filter((c) => c.primary).map((c) => c.name)
  form.columns = []
}, { immediate: true })

const job = computed(() => store.jobs.find((j) => j.id === jobId.value))
watch(job, (j) => {
  if (!j || j.state === 'running') return
  if (j.state === 'done') result.value = j.result
  else failed.value = j.error?.message || j.error || t('Falhou')
  tab.value = j.result?.different ? 'different' : j.result?.onlyInSource ? 'onlyInSource' : 'onlyInTarget'
})

const canStart = computed(() => srcTable.value && dstTable.value && form.key.length && !jobId.value)
async function start() {
  failed.value = null
  result.value = null
  try {
    jobId.value = await startJob(sess, 'compare/data', {
      targetSId: form.targetSId,
      source: { table: srcTable.value!.name, schema: srcTable.value!.schema ?? null },
      target: { table: dstTable.value!.name, schema: dstTable.value!.schema ?? null },
      key: form.key, columns: form.columns,
    })
  } catch (e) {
    toast(e.message, 'error', 6000)
  }
}
function again() {
  jobId.value = null
  result.value = null
  failed.value = null
}

function openScript() {
  const r = result.value!
  const ts = targetSess.value!
  const head = `-- ${t('Sincroniza {target} com {source}', { target: form.target, source: `${sessionLabel(sess)} · ${form.source}` })}\n-- ${t('{n} instrução|{n} instruções', { n: r.script.length })}${r.scriptTruncated ? ` (${t('truncado')})` : ''}\n\n`
  newQueryTab(ts, head + r.script.join('\n'), t('Sincronizar {name}', { name: dstTable.value!.name }))
  if (ts.key !== sess.key) showSession(ts.key)
  emit('close')
}
const show = (v: unknown) => (v === null || v === undefined ? 'NULL' : String(v))
const toggle = (list: string[], name: string) => (list.includes(name) ? list.splice(list.indexOf(name), 1) : list.push(name))
</script>

<template>
  <Modal :title="t('Comparar dados')" :subtitle="t('Linha a linha, pela chave: o que mudou, o que falta e o que sobra')" width="860px" @close="emit('close')">
    <template v-if="!jobId">
      <div class="cols2">
        <div class="tf">
          <label>{{ t('Origem') }} <span class="count">{{ sessionLabel(sess) }}</span></label>
          <select v-model="form.source" class="input">
            <option v-for="x in tablesOf(sess)" :key="tableKey(x, sess)" :value="tableKey(x, sess)">{{ tableKey(x, sess) }}</option>
          </select>
        </div>
        <div class="tf">
          <label>{{ t('Destino') }}</label>
          <div class="tf-row">
            <select v-model="form.targetSId" class="input">
              <option v-for="o in sqlSessions" :key="o.key" :value="o.key">{{ sessionLabel(o) }}{{ o.key === sess.key ? ` (${t('esta')})` : '' }}</option>
            </select>
            <select v-model="form.target" class="input">
              <option v-for="x in tablesOf(targetSess)" :key="tableKey(x, targetSess)" :value="tableKey(x, targetSess)">{{ tableKey(x, targetSess) }}</option>
            </select>
          </div>
        </div>
      </div>
      <div class="tf">
        <label>{{ t('Chave') }} <span class="count">{{ t('colunas que identificam a linha nos dois lados') }}</span></label>
        <div class="chips">
          <button v-for="c in srcCols" :key="c.name" class="chip" :class="{ on: form.key.includes(c.name) }" @click="toggle(form.key, c.name)">{{ c.name }}</button>
        </div>
      </div>
      <div class="tf">
        <label>{{ t('Colunas comparadas') }} <span class="count">{{ form.columns.length ? t('{n} escolhida|{n} escolhidas', { n: form.columns.length }) : t('todas em comum') }}</span></label>
        <div class="chips">
          <button v-for="c in srcCols.filter((c) => !form.key.includes(c.name))" :key="c.name" class="chip" :class="{ on: form.columns.includes(c.name) }" @click="toggle(form.columns, c.name)">{{ c.name }}</button>
        </div>
      </div>
      <p class="muted small">{{ t('As duas tabelas são lidas por inteiro em conexões separadas; o destino precisa caber na memória (até 2 milhões de linhas).') }}</p>
    </template>

    <template v-else>
      <div v-if="job?.state === 'running' && !result" class="running">
        <Icon name="refresh" :size="14" class="spin" /> {{ t('Comparando…') }} <span class="muted">{{ t('{n} linha|{n} linhas', { n: job.rows || 0 }) }}</span>
        <span class="grow" /><button class="btn sm" @click="cancelJob(jobId)">{{ t('Cancelar') }}</button>
      </div>
      <div v-if="failed" class="tnote bad"><Icon name="alert" :size="14" /> {{ failed }}</div>
      <template v-if="result">
        <div class="stats">
          <div><b>{{ result.same.toLocaleString() }}</b><span>{{ t('iguais') }}</span></div>
          <div :class="{ hot: result.different }"><b>{{ result.different.toLocaleString() }}</b><span>{{ t('diferentes') }}</span></div>
          <div :class="{ hot: result.onlyInSource }"><b>{{ result.onlyInSource.toLocaleString() }}</b><span>{{ t('só na origem') }}</span></div>
          <div :class="{ hot: result.onlyInTarget }"><b>{{ result.onlyInTarget.toLocaleString() }}</b><span>{{ t('só no destino') }}</span></div>
        </div>
        <template v-if="result.different + result.onlyInSource + result.onlyInTarget">
          <div class="tseg" style="margin-bottom: 8px">
            <button :class="{ on: tab === 'different' }" :disabled="!result.different" @click="tab = 'different'">{{ t('Diferentes') }}</button>
            <button :class="{ on: tab === 'onlyInSource' }" :disabled="!result.onlyInSource" @click="tab = 'onlyInSource'">{{ t('Só na origem') }}</button>
            <button :class="{ on: tab === 'onlyInTarget' }" :disabled="!result.onlyInTarget" @click="tab = 'onlyInTarget'">{{ t('Só no destino') }}</button>
          </div>
          <div class="ttable-wrap" style="max-height: 300px">
            <table v-if="tab === 'different'" class="ttable">
              <thead><tr><th>{{ result.key.join(', ') }}</th><th>{{ t('Coluna') }}</th><th>{{ t('Origem') }}</th><th>{{ t('Destino') }}</th></tr></thead>
              <tbody>
                <template v-for="(d, i) in result.samples.different" :key="i">
                  <tr v-for="(c, j) in d.changes" :key="j">
                    <td>{{ j === 0 ? d.key.map(show).join(', ') : '' }}</td>
                    <td>{{ c.column }}</td>
                    <td :class="{ null: c.source === null }">{{ show(c.source) }}</td>
                    <td :class="{ null: c.target === null }">{{ show(c.target) }}</td>
                  </tr>
                </template>
              </tbody>
            </table>
            <table v-else class="ttable">
              <thead><tr><th v-for="f in result.fields" :key="f">{{ f }}</th></tr></thead>
              <tbody><tr v-for="(r, i) in result.samples[tab]" :key="i"><td v-for="(v, j) in r" :key="j" :class="{ null: v === null }">{{ show(v) }}</td></tr></tbody>
            </table>
          </div>
          <p class="muted small">{{ t('Mostrando até 300 linhas de cada tipo.') }}</p>
        </template>
        <div v-else class="tnote"><Icon name="check" :size="14" /> {{ t('As tabelas têm os mesmos dados.') }}</div>
      </template>
    </template>

    <template #foot>
      <button v-if="jobId && !(job?.state === 'running')" class="btn ghost" @click="again"><Icon name="left" :size="13" /> {{ t('Nova comparação') }}</button>
      <span class="grow" />
      <button class="btn" @click="emit('close')">{{ t('Fechar') }}</button>
      <button v-if="!jobId" class="btn primary" :disabled="!canStart" @click="start"><Icon name="compare" :size="13" /> {{ t('Comparar') }}</button>
      <button v-else-if="result?.script?.length" class="btn primary" :title="t('INSERT, UPDATE e DELETE que deixam o destino igual à origem')" @click="openScript">
        <Icon name="code" :size="13" /> {{ t('Abrir script de sincronização') }}
      </button>
    </template>
  </Modal>
</template>

<style scoped>
.cols2 { display: grid; grid-template-columns: 1fr 1.4fr; gap: 14px; }
.chips { display: flex; flex-wrap: wrap; gap: 4px; }
.chip { height: 22px; padding: 0 8px; border: 1px solid var(--line-2); border-radius: 11px; background: transparent; color: var(--fg-3); cursor: pointer; font: 11.5px var(--mono); }
.chip.on { background: var(--surface-5); color: var(--fg); border-color: var(--surface-6); }
.small { font-size: 12px; }
.running { display: flex; align-items: center; gap: 8px; padding: 10px 0; }
.spin { animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 14px; }
.stats > div { display: flex; flex-direction: column; gap: 2px; padding: 10px 12px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--surface-2); }
.stats b { font-size: 20px; font-variant-numeric: tabular-nums; color: var(--fg-3); }
.stats .hot b { color: var(--fg); }
.stats span { font-size: 11.5px; color: var(--fg-3); }
</style>
