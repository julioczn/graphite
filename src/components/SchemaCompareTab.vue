<script setup lang="ts">
// Schema compare: tables, columns, indexes and foreign keys of a source
// (this connection) against a target (this or another open connection, even
// of another engine), and the migration script that brings the target in
// line. The script opens in a query tab of the target, to review and run.
import { ref, reactive, computed, watch } from 'vue'
import type { PropType } from 'vue'
import { call } from '../lib/api'
import { useSession, store, sessionLabel, newQueryTab, showSession, toast } from '../lib/store'
import type { Session, CompareTab } from '../lib/store'
import { t } from '../lib/i18n'
import Icon from './Icon.vue'

type Status = 'added' | 'changed' | 'removed' | 'same'
// electron/lib/compare.cjs
interface TableDiff {
  name: string
  status: Status
  changes: { on: string; kind: 'added' | 'changed' | 'removed'; what: string; detail?: string }[]
  statements: string[]
  warnings?: string[]
}
interface CompareResult {
  cross?: boolean
  tables: TableDiff[]
}

const props = defineProps({ tab: Object as PropType<CompareTab>, active: Boolean })
const sess = useSession()

const sqlSessions = computed(() => store.sessions.filter((x) => x.connection.caps?.sql !== false))
const form = reactive<{ schemaA: string | null; targetSId: Session['key']; schemaB: string | null }>({
  schemaA: sess.connection.schema ?? null,
  targetSId: sqlSessions.value.find((x) => x.key !== sess.key)?.key ?? sess.key,
  schemaB: null,
})
const schemasA = ref<string[]>([])
const schemasB = ref<string[]>([])
const running = ref(false)
const error = ref<string | null>(null)
const result = ref<CompareResult | null>(null)
const picked = reactive<Record<string, boolean>>({}) // table name -> included in the script
const open = reactive<Record<string, boolean>>({}) // table name -> details expanded
const hideSame = ref(true)

const targetSess = computed(() => store.sessions.find((x) => x.key === form.targetSId))
const listSchemas = async (s: Session | undefined): Promise<string[]> => (s && s.connection.caps?.schemas && s.connection.dialect !== 'sqlite'
  ? (await call('conn/listSchemas', { sId: s.key }).catch(() => [])).filter((x: { system?: boolean }) => !x.system).map((x: { name: string }) => x.name)
  : [])

watch(() => props.active, async (a) => {
  if (a && !schemasA.value.length) schemasA.value = await listSchemas(sess)
}, { immediate: true })
watch(() => form.targetSId, async () => {
  const ts = targetSess.value
  schemasB.value = await listSchemas(ts)
  // Within one connection compare two schemas; otherwise the same name if it exists.
  form.schemaB = ts?.key === sess.key ? schemasB.value.find((x) => x !== form.schemaA) ?? form.schemaA : (schemasB.value as (string | null)[]).includes(form.schemaA) ? form.schemaA : ts?.connection.schema ?? null
}, { immediate: true })

async function run() {
  running.value = true
  error.value = null
  try {
    result.value = await call('compare/schemas', { sId: sess.key, schemaA: form.schemaA, targetSId: form.targetSId, schemaB: form.schemaB })
    for (const k of Object.keys(picked)) delete picked[k]
    for (const x of result.value!.tables) picked[x.name] = x.status === 'added' || x.status === 'changed'
  } catch (e) {
    error.value = e.message
  } finally {
    running.value = false
  }
}

const counts = computed(() => {
  const c: Record<Status, number> = { added: 0, changed: 0, removed: 0, same: 0 }
  for (const x of result.value?.tables || []) c[x.status]++
  return c
})
const shown = computed(() => (result.value?.tables || []).filter((x) => !hideSame.value || x.status !== 'same'))
const STATUS = computed(() => ({ added: t('falta no destino'), changed: t('diferente'), removed: t('só no destino'), same: t('igual') }))
const KIND: Record<string, string> = { added: '+', removed: '−', changed: '~' }
const script = computed(() => (result.value?.tables || []).filter((x) => picked[x.name] && x.statements.length).flatMap((x) => [`-- ${x.name}: ${STATUS.value[x.status]}`, ...x.statements, '']))
const dropsColumns = computed(() => (result.value?.tables || []).some((x) => picked[x.name] && x.changes.some((c) => c.on === 'column' && c.kind === 'removed')))

function openScript() {
  const ts = targetSess.value
  if (!ts) return toast(t('A conexão de destino foi fechada'), 'error')
  const head = `-- ${t('Migração: {target} ← {source}', { target: `${sessionLabel(ts)}${form.schemaB ? '.' + form.schemaB : ''}`, source: `${sessionLabel(sess)}${form.schemaA ? '.' + form.schemaA : ''}` })}\n-- ${t('Revise antes de rodar.')}${dropsColumns.value ? `\n-- ${t('ATENÇÃO: remove colunas que não existem na origem.')}` : ''}\n\n`
  newQueryTab(ts, head + script.value.join('\n'), t('Migração'))
  if (ts.key !== sess.key) showSession(ts.key)
}
function setAll(on: boolean) {
  for (const x of shown.value) if (x.statements.length) picked[x.name] = on
}
</script>

<template>
  <div class="cmp">
    <div class="bar">
      <div class="side-pick">
        <span class="lbl">{{ t('Origem') }}</span>
        <span class="conn">{{ sessionLabel(sess) }}</span>
        <select v-if="schemasA.length" v-model="form.schemaA" class="input"><option v-for="s in schemasA" :key="s" :value="s">{{ s }}</option></select>
      </div>
      <Icon name="right" :size="14" class="arrow" />
      <div class="side-pick">
        <span class="lbl">{{ t('Destino') }}</span>
        <select v-model="form.targetSId" class="input">
          <option v-for="o in sqlSessions" :key="o.key" :value="o.key">{{ sessionLabel(o) }}{{ o.key === sess.key ? ` (${t('esta')})` : '' }}</option>
        </select>
        <select v-if="schemasB.length" v-model="form.schemaB" class="input"><option v-for="s in schemasB" :key="s" :value="s">{{ s }}</option></select>
      </div>
      <button class="btn primary sm" :disabled="running" @click="run"><Icon name="compare" :size="12" /> {{ running ? t('Comparando…') : t('Comparar') }}</button>
    </div>

    <div v-if="error" class="tnote bad pad"><Icon name="alert" :size="14" /> {{ error }}</div>
    <div v-else-if="!result" class="empty">
      <Icon name="compare" :size="28" />
      <p>{{ t('Escolha a origem e o destino e clique em Comparar.') }}<br />{{ t('O script gerado deixa o destino com a estrutura da origem.') }}</p>
    </div>

    <div v-else class="body">
      <div class="list">
        <div class="summary">
          <span><b>{{ counts.changed }}</b> {{ t('diferentes') }}</span>
          <span><b>{{ counts.added }}</b> {{ t('faltam no destino') }}</span>
          <span><b>{{ counts.removed }}</b> {{ t('só no destino') }}</span>
          <span class="muted"><b>{{ counts.same }}</b> {{ t('iguais') }}</span>
          <span class="grow" />
          <label class="check small"><input v-model="hideSame" type="checkbox" /> {{ t('Esconder iguais') }}</label>
          <button class="btn ghost sm" @click="setAll(true)">{{ t('Marcar') }}</button>
          <button class="btn ghost sm" @click="setAll(false)">{{ t('Desmarcar') }}</button>
        </div>
        <div v-if="result.cross" class="tnote"><Icon name="info" :size="14" /> {{ t('Bancos diferentes: tipos comparados depois de convertidos para o destino.') }}</div>
        <div v-for="x in shown" :key="x.name" class="tbl" :class="x.status">
          <div class="tbl-head" @click="open[x.name] = !open[x.name]">
            <input v-if="x.statements.length" v-model="picked[x.name]" type="checkbox" :title="t('Incluir no script')" @click.stop />
            <span v-else class="ph" />
            <Icon name="chevron" :size="12" class="chev" :class="{ on: open[x.name] }" />
            <b>{{ x.name }}</b>
            <span class="tbadge" :class="{ strong: x.status === 'removed' }">{{ STATUS[x.status] }}</span>
            <span v-if="x.changes.length" class="muted small">{{ t('{n} diferença|{n} diferenças', { n: x.changes.length }) }}</span>
          </div>
          <div v-if="open[x.name]" class="tbl-body">
            <div v-for="(c, i) in x.changes" :key="i" class="chg"><span class="k">{{ KIND[c.kind] }}</span> {{ c.what }} <span v-if="c.detail" class="muted mono">{{ c.detail }}</span></div>
            <div v-for="w in x.warnings || []" :key="w" class="chg warn"><Icon name="alert" :size="12" /> {{ w }}</div>
            <pre v-if="x.statements.length" class="tpre">{{ x.statements.join('\n') }}</pre>
          </div>
        </div>
        <p v-if="!shown.length" class="muted pad">{{ t('Os schemas têm as mesmas tabelas e colunas.') }}</p>
      </div>
      <aside class="script">
        <h3>{{ t('Script de migração') }} <span class="grow" />
          <button class="btn primary sm" :disabled="!script.length" @click="openScript"><Icon name="code" :size="12" /> {{ t('Abrir no editor do destino') }}</button>
        </h3>
        <div v-if="dropsColumns" class="tnote bad"><Icon name="alert" :size="14" /> {{ t('Inclui remoção de colunas: dados nelas serão perdidos.') }}</div>
        <pre v-if="script.length" class="tpre full">{{ script.join('\n') }}</pre>
        <p v-else class="muted small">{{ t('Marque as tabelas que entram no script.') }}</p>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.cmp { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--surface-2); }
.bar { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; min-height: 48px; flex: none; padding: 8px 12px; border-bottom: 1px solid var(--line-2); }
.side-pick { display: flex; align-items: center; gap: 8px; }
.side-pick .input { height: 28px; max-width: 220px; }
.lbl { font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--fg-3); }
.conn { font-weight: 600; white-space: nowrap; }
.arrow { color: var(--fg-4); }
.pad { margin: 16px; }
.small { font-size: 12px; }
.body { flex: 1; min-height: 0; display: flex; }
.list { flex: 1; min-width: 0; overflow: auto; padding: 12px 16px 24px; }
.summary { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 14px; white-space: nowrap; margin-bottom: 12px; font-size: 12.5px; color: var(--fg-2); }
.summary b { color: var(--fg); font-variant-numeric: tabular-nums; }
.tbl { margin-bottom: 4px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--surface-1); }
.tbl.same { opacity: 0.6; }
.tbl-head { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 10px; cursor: pointer; font-size: 12.5px; }
.tbl-head input { margin: 0; }
.ph { width: 13px; }
.chev { color: var(--fg-4); transition: transform 0.12s; }
.chev.on { transform: rotate(90deg); }
.tbl-body { padding: 0 12px 10px 42px; }
.chg { display: flex; gap: 8px; align-items: baseline; padding: 2px 0; font-size: 12px; color: var(--fg-2); }
.chg .k { width: 10px; font: 600 12px var(--mono); color: var(--fg); }
.chg.warn { color: var(--fg-3); align-items: center; }
.tbl-body .tpre { margin-top: 8px; max-height: 220px; }
.script { width: min(460px, 42%); flex: none; overflow: auto; padding: 12px 16px 24px; border-left: 1px solid var(--line-2); background: var(--surface-1); }
.script h3 { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--fg-2); }
.tpre.full { max-height: none; }
</style>
