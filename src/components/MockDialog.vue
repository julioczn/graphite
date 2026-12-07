<script setup lang="ts">
// Fill a table with plausible test data. Each column gets a generator
// suggested from its name and type (editable); foreign keys pick values that
// exist in the referenced table. A sample of rows is shown before running.
import { reactive, ref, computed, onMounted, type PropType } from 'vue'
import { call } from '../lib/api'
import { startJob, toast, tableKey, useSession } from '../lib/store'
import { t } from '../lib/i18n'
import type { TableRef } from '../../shared/ddl.mts'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

// A column's generator (electron/lib/mock.cts). Range fields hold the
// inputs' text until specs() turns them into numbers.
interface Gen {
  kind: string
  min?: number | string | null
  max?: number | string | null
  decimals?: number | string | null
  value?: string
  values?: string[]
  valuesText?: string
  [key: string]: unknown
}
interface MockColumn {
  name: string
  type: string
  nullable: boolean
  primary?: boolean
  unique?: boolean
  references?: string | null
  gen: Gen
}
interface Sample { fields: string[]; rows: unknown[][]; error?: string }

const props = defineProps({ table: { type: Object as PropType<TableRef>, required: true } }) // { name, schema }
const emit = defineEmits<{ close: [] }>()
const sess = useSession()

const KINDS = computed(() => [
  { group: t('Controle'), items: [['skip', t('Não preencher (padrão do banco)')], ['null', 'NULL'], ['fixed', t('Valor fixo')], ['list', t('Um destes valores')], ['fk', t('Valor existente na tabela referenciada')], ['sequence', t('Sequência (1, 2, 3…)')]] },
  { group: t('Números e datas'), items: [['int', t('Inteiro')], ['decimal', t('Decimal')], ['bool', t('Booleano')], ['date', t('Data')], ['timestamp', t('Data e hora')], ['time', t('Hora')], ['uuid', 'UUID']] },
  { group: t('Pessoas e lugares'), items: [['fullName', t('Nome completo')], ['firstName', t('Primeiro nome')], ['lastName', t('Sobrenome')], ['email', 'E-mail'], ['phone', t('Telefone')], ['username', t('Usuário')], ['cpf', 'CPF'], ['address', t('Endereço')], ['city', t('Cidade')], ['state', t('Estado (UF)')], ['country', t('País')], ['zip', 'CEP'], ['company', t('Empresa')]] },
  { group: t('Texto'), items: [['word', t('Palavra')], ['sentence', t('Frase')], ['paragraph', t('Parágrafo')], ['status', t('Status')], ['color', t('Cor')], ['url', 'URL'], ['hash', 'Hash'], ['chars', t('Letras (tamanho da coluna)')], ['json', 'JSON'], ['bytes', t('Bytes')]] },
])
const RANGE = new Set(['int', 'decimal', 'date', 'timestamp'])

const loading = ref(true)
const error = ref<string | null>(null)
const columns = ref<MockColumn[]>([])
const sample = ref<Sample | null>(null)
const previewing = ref(false)
const form = reactive({ count: 1000, nullRate: 5, busy: false })

onMounted(async () => {
  try {
    const p: { columns: MockColumn[]; sample: Sample } = await call('mock/plan', { sId: sess.key, table: props.table.name, schema: props.table.schema ?? null })
    columns.value = p.columns.map((c) => ({ ...c, gen: { ...c.gen, valuesText: (c.gen.values || []).join(', ') } }))
    sample.value = p.sample
  } catch (e) {
    error.value = e.message
  } finally {
    loading.value = false
  }
})

const specs = () => columns.value.map((c) => {
  const { valuesText, ...g } = c.gen
  if (g.kind === 'list' || g.kind === 'status') g.values = String(valuesText || '').split(',').map((x) => x.trim()).filter(Boolean)
  for (const k of ['min', 'max', 'decimals'] as const) if (g[k] === '' || g[k] === null) delete g[k]; else if (g[k] !== undefined) g[k] = Number(g[k])
  return { name: c.name, gen: g }
})

async function refresh() {
  previewing.value = true
  try {
    sample.value = await call('mock/preview', { sId: sess.key, table: props.table.name, schema: props.table.schema ?? null, columns: specs(), nullRate: form.nullRate / 100 })
  } catch (e) {
    sample.value = { fields: [], rows: [], error: e.message }
  } finally {
    previewing.value = false
  }
}

function setKind(c: MockColumn, kind: string) {
  c.gen = { kind, valuesText: c.gen.valuesText || '' }
  if (kind === 'int') Object.assign(c.gen, { min: 1, max: 1000 })
  if (kind === 'decimal') Object.assign(c.gen, { min: 1, max: 1000, decimals: 2 })
  if (kind === 'date' || kind === 'timestamp') Object.assign(c.gen, { min: -365, max: 0 })
}

async function start() {
  const n = Math.floor(Number(form.count))
  if (!(n > 0)) return
  if (n > 100000 && !confirm(t('Gerar {n} linhas em {table}?', { n: n.toLocaleString(), table: props.table.name }))) return
  form.busy = true
  try {
    await startJob(sess, 'mock/start', { table: props.table.name, schema: props.table.schema ?? null, count: n, nullRate: form.nullRate / 100, columns: specs() })
    emit('close')
  } catch (e) {
    toast(e.message, 'error', 6000)
  } finally {
    form.busy = false
  }
}
const show = (v: unknown) => (v === null || v === undefined ? 'NULL' : typeof v === 'object' ? JSON.stringify(v) : String(v))
</script>

<template>
  <Modal :title="t('Gerar dados de teste')" :subtitle="tableKey(table, sess)" width="900px" @close="emit('close')">
    <div v-if="loading" class="muted">{{ t('carregando…') }}</div>
    <div v-else-if="error" class="tnote bad"><Icon name="alert" :size="14" /> {{ error }}</div>
    <template v-else>
      <div class="tf">
        <label>{{ t('Colunas') }} <span class="count">{{ t('o gerador de cada uma foi sugerido pelo nome e tipo') }}</span></label>
        <div class="ttable-wrap" style="max-height: 300px">
          <table class="ttable">
            <thead><tr><th>{{ t('Coluna') }}</th><th>{{ t('Tipo') }}</th><th style="width: 36%">{{ t('Gerador') }}</th><th>{{ t('Parâmetros') }}</th></tr></thead>
            <tbody>
              <tr v-for="c in columns" :key="c.name">
                <td>
                  {{ c.name }}
                  <span v-if="c.primary" class="tbadge">PK</span>
                  <span v-else-if="c.unique" class="tbadge">UNIQUE</span>
                  <span v-if="c.references" class="tbadge" :title="c.references">FK</span>
                  <span v-if="!c.nullable && !c.primary" class="tbadge">NOT NULL</span>
                </td>
                <td>{{ c.type }}</td>
                <td>
                  <select class="input" :value="c.gen.kind" @change="setKind(c, ($event.target as HTMLSelectElement).value)">
                    <optgroup v-for="g in KINDS" :key="g.group" :label="g.group">
                      <option v-for="[id, label] in g.items" :key="id" :value="id" :disabled="id === 'fk' && !c.references">{{ label }}</option>
                    </optgroup>
                  </select>
                </td>
                <td><div class="params">
                  <template v-if="RANGE.has(c.gen.kind)">
                    <input v-model="c.gen.min" class="input mono" type="number" :title="c.gen.kind === 'date' || c.gen.kind === 'timestamp' ? t('Dias a partir de hoje (negativo: passado)') : t('Mínimo')" />
                    <span>–</span>
                    <input v-model="c.gen.max" class="input mono" type="number" :title="c.gen.kind === 'date' || c.gen.kind === 'timestamp' ? t('Dias a partir de hoje (negativo: passado)') : t('Máximo')" />
                    <span v-if="c.gen.kind === 'date' || c.gen.kind === 'timestamp'" class="muted">{{ t('dias') }}</span>
                    <input v-if="c.gen.kind === 'decimal'" v-model="c.gen.decimals" class="input mono" type="number" min="0" max="10" :title="t('Casas decimais')" style="max-width: 50px" />
                  </template>
                  <input v-else-if="c.gen.kind === 'fixed'" v-model="c.gen.value" class="input mono" :placeholder="t('valor')" />
                  <input v-else-if="c.gen.kind === 'list' || c.gen.kind === 'status'" v-model="c.gen.valuesText" class="input mono" :placeholder="t('a, b, c')" />
                  <span v-else-if="c.gen.kind === 'fk'" class="muted">{{ c.references }}</span>
                </div></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="tf">
        <label>{{ t('Amostra') }}
          <button class="btn ghost sm" :disabled="previewing" @click="refresh"><Icon name="refresh" :size="12" /> {{ t('Gerar outra') }}</button>
        </label>
        <div v-if="sample?.error" class="tnote bad"><Icon name="alert" :size="14" /> {{ sample.error }}</div>
        <div v-else-if="sample" class="ttable-wrap" style="max-height: 200px">
          <table class="ttable">
            <thead><tr><th v-for="f in sample.fields" :key="f">{{ f }}</th></tr></thead>
            <tbody><tr v-for="(r, i) in sample.rows" :key="i"><td v-for="(v, j) in r" :key="j" :class="{ null: v === null }">{{ show(v) }}</td></tr></tbody>
          </table>
        </div>
      </div>

      <div class="topts">
        <label>{{ t('Quantidade de linhas') }} <input v-model="form.count" class="input mono" type="number" min="1" step="100" /></label>
        <label>{{ t('% de NULL nas colunas opcionais') }} <input v-model="form.nullRate" class="input mono" type="number" min="0" max="100" /></label>
      </div>
    </template>

    <template #foot>
      <span class="muted" style="font-size: 12px">{{ t('Roda numa transação, numa conexão separada.') }}</span>
      <span class="grow" />
      <button class="btn" @click="emit('close')">{{ t('Cancelar') }}</button>
      <button class="btn primary" :disabled="loading || !!error || form.busy" @click="start"><Icon name="wand" :size="13" /> {{ t('Gerar') }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.params { display: flex; align-items: center; gap: 6px; }
.params .input { min-width: 60px; }
</style>
