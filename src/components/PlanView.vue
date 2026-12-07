<script lang="ts">
// query/explain's answer (electron/lib/explain.cts).
export interface PlanNode {
  op: string
  target?: string
  detail: string[]
  cost?: number | null
  rows?: number | null
  actualRows?: number | null
  time?: number | null
  loops?: number | null
  children: PlanNode[]
}
export interface Plan {
  root: PlanNode
  raw: string
  analyzed: boolean
  totals: { cost?: number | null; time?: number | null; planning?: number | null; execution?: number | null }
  rolledBack?: boolean
  canAnalyze?: boolean
}
</script>

<script setup lang="ts">
// Query plan as a tree (from query/explain, electron/lib/explain.cjs). Each
// step shows its share of the work: own time when the plan was ANALYZEd,
// else the estimated cost. Steps that read whole tables and row estimates
// far from reality are flagged.
import { ref, computed, type PropType } from 'vue'
import { t, i18n } from '../lib/i18n'
import Icon from './Icon.vue'

const props = defineProps({ plan: Object as PropType<Plan> })
const emit = defineEmits<{ close: []; analyze: [] }>()
const raw = ref(false)
const folded = ref(new Set<string>())

const analyzed = computed(() => props.plan!.analyzed && props.plan!.root.time != null)
// Inclusive time / cost of a node minus its children's: what the step itself did.
function own(n: PlanNode) {
  const v = analyzed.value ? n.time : n.cost
  if (v == null) return null
  const kids = n.children.reduce((a, c) => a + ((analyzed.value ? c.time : c.cost) ?? 0), 0)
  return Math.max(0, v - kids)
}
const flat = computed(() => {
  const out: { n: PlanNode; depth: number; path: string }[] = []
  const walk = (n: PlanNode, depth: number, path: string) => {
    out.push({ n, depth, path })
    if (!folded.value.has(path)) n.children.forEach((c, i) => walk(c, depth + 1, `${path}.${i}`))
  }
  walk(props.plan!.root, 0, '0')
  return out
})
const total = computed(() => {
  let sum = 0
  const walk = (n: PlanNode) => { sum += own(n) ?? 0; n.children.forEach(walk) }
  walk(props.plan!.root)
  return sum || 1
})
const hasMeasure = computed(() => flat.value.some(({ n }) => own(n) != null))

const nf = (v: number, d = 1) => new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: d }).format(v)
const ms = (v: number | null | undefined) => (v == null ? '' : v >= 1000 ? `${nf(v / 1000, 2)} s` : `${nf(v, v < 10 ? 2 : 1)} ms`)

// Flags: full scans of a table and estimates off by 10× or more.
function flags(n: PlanNode) {
  const out: { text: string; strong: boolean }[] = []
  if (/seq scan|full scan|table scan|scan table|full table|tablescan|ALL\b/i.test(n.op) && !/index/i.test(n.op)) out.push({ text: t('lê a tabela inteira'), strong: (n.actualRows ?? n.rows ?? 0) > 10000 })
  if (n.actualRows != null && n.rows != null) {
    const a = Math.max(1, n.actualRows)
    const e = Math.max(1, n.rows)
    if (a / e >= 10 || e / a >= 10) out.push({ text: t('estimativa errada ({est} → {real})', { est: nf(n.rows, 0), real: nf(n.actualRows, 0) }), strong: true })
  }
  return out
}
function toggle(path: string, n: PlanNode) {
  if (!n.children.length) return
  const s = new Set(folded.value)
  s.has(path) ? s.delete(path) : s.add(path)
  folded.value = s
}
const gridCols = computed(() => ['minmax(280px, 1fr)', hasMeasure.value && '200px', '90px', analyzed.value && '90px', analyzed.value && '80px'].filter(Boolean).join(' '))
const share = (n: PlanNode) => ((own(n) ?? 0) / total.value) * 100
</script>

<template>
  <div class="plan">
    <div class="head">
      <Icon name="plan" :size="14" />
      <b>{{ analyzed ? 'EXPLAIN ANALYZE' : 'EXPLAIN' }}</b>
      <span v-if="plan!.totals?.execution != null" class="muted">{{ t('execução {t}', { t: ms(plan!.totals.execution) }) }}</span>
      <span v-if="plan!.totals?.planning != null" class="muted">{{ t('planejamento {t}', { t: ms(plan!.totals.planning) }) }}</span>
      <span v-if="plan!.totals?.cost != null" class="muted">{{ t('custo {n}', { n: nf(plan!.totals.cost!) }) }}</span>
      <span v-if="analyzed && plan!.rolledBack" class="tbadge">{{ t('escrita desfeita') }}</span>
      <span class="grow" />
      <button v-if="!analyzed && plan!.canAnalyze" class="btn ghost sm" :title="t('Executa a consulta para medir o tempo real de cada passo (escritas são desfeitas)')" @click="emit('analyze')">
        <Icon name="play" :size="12" /> {{ t('Medir (ANALYZE)') }}
      </button>
      <div class="tseg">
        <button :class="{ on: !raw }" @click="raw = false">{{ t('Árvore') }}</button>
        <button :class="{ on: raw }" @click="raw = true">{{ t('Texto') }}</button>
      </div>
      <button class="btn ghost icon sm" :title="t('Fechar plano')" @click="emit('close')"><Icon name="close" :size="13" /></button>
    </div>

    <pre v-if="raw" class="raw">{{ plan!.raw }}</pre>
    <div v-else class="tree">
      <div class="cols" :style="{ gridTemplateColumns: gridCols }">
        <span>{{ t('Passo') }}</span>
        <span v-if="hasMeasure" class="c-bar">{{ analyzed ? t('tempo próprio') : t('custo próprio') }}</span>
        <span class="c-num">{{ t('linhas est.') }}</span>
        <span v-if="analyzed" class="c-num">{{ t('linhas reais') }}</span>
        <span v-if="analyzed" class="c-num">{{ t('tempo') }}</span>
      </div>
      <div v-for="{ n, depth, path } in flat" :key="path" class="node" :style="{ gridTemplateColumns: gridCols }">
        <div class="step" :style="{ paddingLeft: 8 + depth * 18 + 'px' }" @click="toggle(path, n)">
          <Icon v-if="n.children.length" name="chevron" :size="11" class="chev" :class="{ open: !folded.has(path) }" />
          <span v-else class="leaf" />
          <div class="txt">
            <div class="op"><b>{{ n.op }}</b><span v-if="n.target" class="target"> {{ n.target }}</span>
              <span v-for="f in flags(n)" :key="f.text" class="tbadge" :class="{ strong: f.strong }">{{ f.text }}</span>
            </div>
            <div v-for="(d, i) in n.detail" :key="i" class="detail">{{ d }}</div>
          </div>
        </div>
        <div v-if="hasMeasure" class="c-bar">
          <div class="bar"><i :style="{ width: Math.max(share(n), own(n) ? 0.5 : 0) + '%' }" /></div>
          <span>{{ own(n) == null ? '' : analyzed ? ms(own(n)) : nf(own(n)!) }} <em>{{ own(n) == null ? '' : `${nf(share(n), 0)}%` }}</em></span>
        </div>
        <span class="c-num">{{ n.rows == null ? '' : nf(n.rows, 0) }}</span>
        <span v-if="analyzed" class="c-num">{{ n.actualRows == null ? '' : nf(n.actualRows, 0) }}{{ n.loops! > 1 ? ` ×${n.loops}` : '' }}</span>
        <span v-if="analyzed" class="c-num">{{ ms(n.time) }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.plan { flex: 1; min-height: 0; display: flex; flex-direction: column; background: var(--surface-2); }
.head { display: flex; align-items: center; gap: 10px; flex: none; height: 38px; padding: 0 10px 0 12px; border-bottom: 1px solid var(--line-2); font-size: 12px; }
.tree { flex: 1; overflow: auto; padding-bottom: 16px; }
.cols, .node { display: grid; align-items: start; gap: 8px; padding-right: 12px; }
.cols { position: sticky; top: 0; z-index: 1; height: 26px; align-items: center; padding-left: 12px; background: var(--surface-3); border-bottom: 1px solid var(--line-2); font-size: 11px; color: var(--fg-3); }
.node { border-bottom: 1px solid var(--line); }
.node:hover { background: rgba(255, 255, 255, 0.025); }
.step { display: flex; gap: 6px; padding-top: 6px; padding-bottom: 6px; cursor: default; min-width: 0; }
.chev { margin-top: 3px; color: var(--fg-4); cursor: pointer; transition: transform 0.12s; }
.chev.open { transform: rotate(90deg); }
.leaf { width: 11px; flex: none; }
.txt { min-width: 0; }
.op { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12.5px; }
.target { font-family: var(--mono); color: var(--fg-2); }
.detail { font: 11.5px/1.5 var(--mono); color: var(--fg-3); white-space: pre-wrap; word-break: break-word; }
.c-bar { display: flex; flex-direction: column; gap: 3px; padding-top: 8px; font: 11px var(--mono); color: var(--fg-2); }
.c-bar em { color: var(--fg-4); font-style: normal; }
.bar { height: 6px; border-radius: 3px; background: var(--surface-4); overflow: hidden; }
.bar i { display: block; height: 100%; border-radius: 3px; background: var(--fg-2); }
.c-num { padding-top: 7px; text-align: right; font: 11.5px var(--mono); color: var(--fg-2); }
.cols .c-bar, .cols .c-num { padding-top: 0; font-family: inherit; color: var(--fg-3); }
.raw { flex: 1; margin: 0; overflow: auto; padding: 12px 14px; font: 12px/1.5 var(--mono); color: var(--fg-2); white-space: pre; user-select: text; }
</style>
