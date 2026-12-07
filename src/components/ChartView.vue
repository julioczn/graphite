<script setup lang="ts">
// A chart of a query result: pick the X column and up to eight numeric
// columns. Lines for dates / ordered numbers, bars for categories. One series
// is drawn in the app's ink; several take the validated categorical palette
// (dark steps, fixed order) and get a legend. Hover shows the values.
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import type { PropType } from 'vue'
import { t, i18n } from '../lib/i18n'

const props = defineProps({ fields: { type: Array as PropType<string[]>, required: true }, rows: { type: Array as PropType<unknown[][]>, required: true } })

// Categorical palette, dark steps (checked against --surface-2 #141414 with
// the dataviz validator: CVD ΔE ≥ 10.1, normal-vision ΔE ≥ 21.1, contrast ≥ 3:1).
const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263']
const INK = '#d9d9d9'
const MAX_BARS = 60
const MAX_POINTS = 5000

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : /^-?\d+(\.\d+)?(e[-+]?\d+)?$/i.test(String(v).trim()) ? Number(v) : NaN)
const isDate = (v: unknown) => v instanceof Date || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(v))
const sample = computed(() => props.rows.slice(0, 200))
const kinds = computed(() => props.fields.map((_, c) => {
  const vals = sample.value.map((r) => r[c]).filter((v) => v !== null && v !== undefined && v !== '')
  if (!vals.length) return 'empty'
  if (vals.every(isDate)) return 'date'
  if (vals.every((v) => Number.isFinite(num(v)))) return 'number'
  return 'text'
}))
const numeric = computed(() => props.fields.map((f, i) => ({ f, i })).filter(({ i }) => kinds.value[i] === 'number'))

const x = ref(0)
const ys = ref<number[]>([])
const type = ref('auto')
watch(() => props.fields, () => {
  // X: the first date / text column, else the first column. Y: one numeric column
  // (several on one axis only when they share a scale: the user adds them).
  const k = kinds.value
  const xi = Math.max(0, k.findIndex((v) => v === 'date' || v === 'text'))
  x.value = xi
  ys.value = numeric.value.filter(({ i }) => i !== xi && !/(^|_)(id|codigo|code)$/i.test(props.fields[i])).slice(0, 1).map(({ i }) => i)
  if (!ys.value.length) ys.value = numeric.value.filter(({ i }) => i !== xi).slice(0, 1).map(({ i }) => i)
}, { immediate: true })

const xKind = computed(() => kinds.value[x.value])
const form = computed(() => (type.value !== 'auto' ? type.value : xKind.value === 'date' || (xKind.value === 'number' && props.rows.length > MAX_BARS) ? 'line' : 'bar'))
const color = (k: number) => (ys.value.length === 1 ? INK : SERIES[k % SERIES.length])
function toggleY(i: number) {
  const at = ys.value.indexOf(i)
  if (at >= 0) ys.value.splice(at, 1)
  else if (ys.value.length < SERIES.length) ys.value.push(i)
}

// --- data ------------------------------------------------------------------------------
const data = computed(() => {
  const xi = x.value
  const line = form.value === 'line'
  let pts = props.rows.map((r) => ({ label: r[xi], xv: xKind.value === 'date' ? Date.parse(String(r[xi]).replace(' ', 'T')) : xKind.value === 'number' ? num(r[xi]) : null, ys: ys.value.map((c) => num(r[c])) }))
  if (line && xKind.value !== 'text') pts = pts.filter((p) => Number.isFinite(p.xv)).sort((a, b) => a.xv! - b.xv!)
  const truncated = pts.length > (line ? MAX_POINTS : MAX_BARS)
  return { pts: pts.slice(0, line ? MAX_POINTS : MAX_BARS), truncated, total: pts.length }
})

// --- layout ------------------------------------------------------------------------------
const host = ref<HTMLDivElement | null>(null)
const W = ref(800)
const H = ref(360)
let ro: ResizeObserver | undefined
onMounted(() => {
  ro = new ResizeObserver(([e]) => {
    W.value = Math.max(320, e.contentRect.width)
    H.value = Math.max(200, e.contentRect.height)
  })
  ro.observe(host.value!)
})
onBeforeUnmount(() => ro?.disconnect())

const fmt = (v: number | null) => (v === null || !Number.isFinite(v) ? '—' : Math.abs(v) >= 1e6 ? new Intl.NumberFormat(i18n.locale, { notation: 'compact', maximumFractionDigits: 1 }).format(v) : new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 2 }).format(v))
const pad = computed(() => ({ l: 56, r: 16, t: 12, b: form.value === 'bar' ? 64 : 30 }))
const inner = computed(() => ({ w: W.value - pad.value.l - pad.value.r, h: H.value - pad.value.t - pad.value.b }))

// Nice y ticks, always including zero for bars.
const yScale = computed(() => {
  const vals = data.value.pts.flatMap((p) => p.ys).filter((v): v is number => v !== null && Number.isFinite(v))
  let lo = Math.min(0, ...(vals.length ? vals : [0]))
  let hi = Math.max(...(vals.length ? vals : [1]))
  if (form.value === 'line' && vals.length && Math.min(...vals) > 0) lo = Math.min(...vals)
  if (hi === lo) hi = lo + 1
  const step0 = (hi - lo) / 5
  const mag = 10 ** Math.floor(Math.log10(step0))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0)!
  lo = Math.floor(lo / step) * step
  hi = Math.ceil(hi / step) * step
  const ticks: number[] = []
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toPrecision(12)))
  return { lo, hi, ticks, y: (v: number) => pad.value.t + inner.value.h - ((v - lo) / (hi - lo)) * inner.value.h }
})

const xPos = computed(() => {
  const pts = data.value.pts
  const n = pts.length
  if (form.value === 'bar' || xKind.value === 'text') {
    const band = inner.value.w / Math.max(n, 1)
    return { band, at: (i: number) => pad.value.l + band * (i + 0.5) }
  }
  const lo = pts[0]?.xv ?? 0
  const hi = pts[n - 1]?.xv ?? 1
  return { band: 0, at: (i: number) => pad.value.l + (hi === lo ? inner.value.w / 2 : ((pts[i].xv! - lo) / (hi - lo)) * inner.value.w) }
})

const label = (v: unknown) => (v === null || v === undefined ? 'NULL' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v))
const short = (s: string, n = 14) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
const xTicks = computed(() => {
  const n = data.value.pts.length
  if (!n) return []
  const room = form.value === 'bar' ? Math.max(1, Math.floor(inner.value.w / 26)) : Math.max(2, Math.floor(inner.value.w / 110))
  const every = Math.max(1, Math.ceil(n / room))
  const out: { i: number; x: number; text: string }[] = []
  for (let i = 0; i < n; i += every) out.push({ i, x: xPos.value.at(i), text: short(label(data.value.pts[i].label), form.value === 'bar' ? 12 : 20) })
  return out
})

// Bars: grouped side by side, each ≤ 24px, 2px gap, 4px rounded top (square at the baseline).
const bars = computed(() => {
  if (form.value !== 'bar') return []
  const k = ys.value.length
  const slot = xPos.value.band * 0.72
  const w = Math.max(2, Math.min(24, (slot - 2 * (k - 1)) / k))
  const groupW = w * k + 2 * (k - 1)
  const y0 = yScale.value.y(0)
  const out: { d: string; color: string; i: number; s: number }[] = []
  data.value.pts.forEach((p, i) => {
    const left = xPos.value.at(i) - groupW / 2
    p.ys.forEach((v, s) => {
      if (v === null || !Number.isFinite(v)) return
      const yv = yScale.value.y(v)
      const top = Math.min(yv, y0)
      const h = Math.max(1, Math.abs(y0 - yv))
      const r = Math.min(4, w / 2, h)
      const x0 = left + s * (w + 2)
      // Rounded at the data end only.
      const d = v >= 0
        ? `M${x0},${y0}V${top + r}Q${x0},${top} ${x0 + r},${top}H${x0 + w - r}Q${x0 + w},${top} ${x0 + w},${top + r}V${y0}Z`
        : `M${x0},${y0}V${top + h - r}Q${x0},${top + h} ${x0 + r},${top + h}H${x0 + w - r}Q${x0 + w},${top + h} ${x0 + w},${top + h - r}V${y0}Z`
      out.push({ d, color: color(s), i, s })
    })
  })
  return out
})
const lines = computed(() => {
  if (form.value !== 'line') return []
  return ys.value.map((_, s) => {
    let d = ''
    let pen = false
    data.value.pts.forEach((p, i) => {
      const v = p.ys[s]
      if (v === null || !Number.isFinite(v)) return (pen = false)
      d += `${pen ? 'L' : 'M'}${xPos.value.at(i).toFixed(1)},${yScale.value.y(v).toFixed(1)}`
      pen = true
    })
    return { d, color: color(s), s }
  })
})

// --- hover -------------------------------------------------------------------------------
const hover = ref<number | null>(null) // index into pts
function onMove(e: MouseEvent) {
  const r = (e.currentTarget as Element).getBoundingClientRect()
  const mx = e.clientX - r.left
  const pts = data.value.pts
  if (!pts.length) return
  let best = 0
  let dist = Infinity
  for (let i = 0; i < pts.length; i++) {
    const dd = Math.abs(xPos.value.at(i) - mx)
    if (dd < dist) {
      dist = dd
      best = i
    }
  }
  hover.value = best
}
const tip = computed(() => {
  if (hover.value === null || !data.value.pts[hover.value]) return null
  const p = data.value.pts[hover.value]
  const xx = xPos.value.at(hover.value)
  return { x: xx, left: xx > W.value * 0.65, title: label(p.label), rows: ys.value.map((c, s) => ({ name: props.fields[c], value: fmt(p.ys[s]), color: color(s) })) }
})
</script>

<template>
  <div class="chart">
    <div class="controls">
      <label>{{ t('Eixo X') }}
        <select v-model="x" class="input"><option v-for="(f, i) in fields" :key="i" :value="i">{{ f }}</option></select>
      </label>
      <div class="ys">
        <span class="lbl">{{ t('Valores') }}</span>
        <button v-for="n in numeric.filter((n) => n.i !== x)" :key="n.i" class="ychip" :class="{ on: ys.includes(n.i) }" @click="toggleY(n.i)">
          <span v-if="ys.includes(n.i)" class="sw" :style="{ background: color(ys.indexOf(n.i)) }" />{{ n.f }}
        </button>
        <span v-if="!numeric.length" class="muted">{{ t('O resultado não tem colunas numéricas.') }}</span>
      </div>
      <span class="grow" />
      <div class="tseg">
        <button :class="{ on: type === 'auto' }" @click="type = 'auto'">{{ t('Auto') }}</button>
        <button :class="{ on: type === 'bar' }" @click="type = 'bar'">{{ t('Barras') }}</button>
        <button :class="{ on: type === 'line' }" @click="type = 'line'">{{ t('Linhas') }}</button>
      </div>
    </div>

    <div v-if="ys.length > 1" class="legend">
      <span v-for="(c, s) in ys" :key="c"><i :style="{ background: color(s) }" />{{ fields[c] }}</span>
    </div>

    <div ref="host" class="plot">
      <div v-if="!ys.length" class="empty">{{ t('Escolha ao menos uma coluna numérica.') }}</div>
      <svg v-else :width="W" :height="H" @mousemove="onMove" @mouseleave="hover = null">
        <g class="grid">
          <line v-for="v in yScale.ticks" :key="v" :x1="pad.l" :x2="W - pad.r" :y1="yScale.y(v)" :y2="yScale.y(v)" :class="{ zero: v === 0 }" />
        </g>
        <g class="axis">
          <text v-for="v in yScale.ticks" :key="v" :x="pad.l - 8" :y="yScale.y(v) + 4" text-anchor="end">{{ fmt(v) }}</text>
          <template v-for="tk in xTicks" :key="tk.i">
            <text v-if="form === 'bar'" :transform="`translate(${tk.x + 4},${H - pad.b + 14}) rotate(-35)`" text-anchor="end">{{ tk.text }}</text>
            <text v-else :x="tk.x" :y="H - pad.b + 18" text-anchor="middle">{{ tk.text }}</text>
          </template>
        </g>
        <line v-if="tip" class="cross" :x1="tip.x" :x2="tip.x" :y1="pad.t" :y2="H - pad.b" />
        <path v-for="(b, k) in bars" :key="k" :d="b.d" :fill="b.color" :opacity="hover === null || hover === b.i ? 1 : 0.45" />
        <path v-for="l in lines" :key="l.s" :d="l.d" :stroke="l.color" fill="none" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
        <template v-if="tip && form === 'line'">
          <circle v-for="(_, s) in ys" v-show="Number.isFinite(data.pts[hover!].ys[s]) && data.pts[hover!].ys[s] !== null" :key="s" :cx="tip.x"
                  :cy="yScale.y(data.pts[hover!].ys[s] ?? 0)" r="4" :fill="color(s)" stroke="#141414" stroke-width="2" />
        </template>
      </svg>
      <div v-if="tip" class="tip" :style="{ left: tip.left ? 'auto' : tip.x + 12 + 'px', right: tip.left ? W - tip.x + 12 + 'px' : 'auto' }">
        <div class="tt">{{ tip.title }}</div>
        <div v-for="r in tip.rows" :key="r.name" class="tr"><i :style="{ background: r.color }" /><span>{{ r.name }}</span><b>{{ r.value }}</b></div>
      </div>
    </div>
    <div v-if="data.truncated" class="note">{{ t('Mostrando {n} de {total} pontos', { n: data.pts.length, total: data.total }) }}{{ form === 'bar' ? ` · ${t('use ORDER BY e LIMIT para escolher as categorias')}` : '' }}</div>
  </div>
</template>

<style scoped>
.chart { flex: 1; min-height: 0; display: flex; flex-direction: column; background: var(--surface-2); }
.controls { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding: 8px 12px; border-bottom: 1px solid var(--line-2); }
.controls label { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--fg-3); white-space: nowrap; }
.controls select { height: 26px; max-width: 200px; }
.ys { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.lbl { font-size: 12px; color: var(--fg-3); margin-right: 4px; }
.ychip { display: inline-flex; align-items: center; gap: 6px; height: 22px; padding: 0 8px; border: 1px solid var(--line-2); border-radius: 11px; background: transparent; color: var(--fg-3); cursor: pointer; font: 11.5px var(--mono); }
.ychip.on { color: var(--fg); border-color: var(--line-3); background: var(--surface-4); }
.sw { width: 8px; height: 8px; border-radius: 2px; }
.legend { display: flex; gap: 14px; flex-wrap: wrap; padding: 8px 14px 0; font-size: 12px; color: var(--fg-2); }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.legend i { width: 10px; height: 10px; border-radius: 2px; }
.plot { position: relative; flex: 1; min-height: 0; overflow: hidden; }
svg { display: block; }
.grid line { stroke: rgba(255, 255, 255, 0.06); }
.grid line.zero { stroke: rgba(255, 255, 255, 0.22); }
.axis text { fill: var(--fg-3); font: 10.5px var(--mono); }
.cross { stroke: rgba(255, 255, 255, 0.25); stroke-dasharray: 3 3; }
.tip { position: absolute; top: 12px; z-index: 2; min-width: 140px; padding: 8px 10px; border: 1px solid var(--line-3); border-radius: 6px; background: var(--surface-4); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5); font-size: 12px; pointer-events: none; }
.tt { margin-bottom: 4px; color: var(--fg); font-weight: 600; font-family: var(--mono); }
.tr { display: flex; align-items: center; gap: 6px; color: var(--fg-2); }
.tr i { width: 8px; height: 8px; border-radius: 2px; flex: none; }
.tr span { flex: 1; }
.tr b { color: var(--fg); font-family: var(--mono); font-weight: 500; }
.note { padding: 4px 12px; font-size: 11.5px; color: var(--fg-3); border-top: 1px solid var(--line-2); }
</style>
