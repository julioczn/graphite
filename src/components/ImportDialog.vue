<script setup lang="ts">
// Import a CSV / TSV / JSON / JSON Lines / Excel file into a table (an
// existing one, or a new one created from the file's columns). Step 1 picks
// the file and reads a preview; step 2 maps file columns to table columns.
import { reactive, ref, computed, watch, type PropType } from 'vue'
import { call, bridge } from '../lib/api'
import { startJob, toast, tableKey, useSession } from '../lib/store'
import { t } from '../lib/i18n'
import { renderType, type CanonicalType, type TableRef } from '../../shared/ddl.mts'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

// import/preview (electron/lib/importer.cts): the file's first rows and what was detected.
interface Preview {
  format: string
  delimiter?: string
  sheets?: string[]
  sheet?: string | null
  fields: string[]
  rows: unknown[][]
  size?: number
  decimal: string
  dates: string
  types: CanonicalType[]
}
interface TargetColumn { name: string; type: string; nullable: boolean; primary?: boolean; auto?: boolean; default?: string | null }
interface Mapping { source: number | null; target: string; type: string; auto?: boolean }

const props = defineProps({ table: { type: Object as PropType<TableRef | null>, default: null } }) // preselected { name, schema }
const emit = defineEmits<{ close: [] }>()
const sess = useSession()
const dialect = sess.connection.dialect

const tables = computed(() => sess.tables.filter((x) => x.type === 'table'))
const form = reactive({
  file: '',
  format: 'auto',
  delimiter: 'auto',
  header: true,
  sheet: null as string | null,
  decimal: 'auto',
  dates: 'auto',
  target: props.table ? tableKey(props.table, sess) : tables.value.length ? tableKey(tables.value[0], sess) : '',
  create: !props.table && !tables.value.length,
  newName: '',
  mode: 'append',
  emptyAsNull: true,
  nullText: '',
  atomic: true,
  skipErrors: false,
  busy: false,
})
const preview = ref<Preview | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
const mapping = ref<Mapping[]>([]) // [{ source: index | null, target, type }]
const targetCols = ref<TargetColumn[]>([])

const FORMATS = [
  { id: 'auto', label: t('Automático') },
  { id: 'csv', label: 'CSV' },
  { id: 'tsv', label: 'TSV' },
  { id: 'json', label: 'JSON' },
  { id: 'jsonl', label: 'JSON Lines' },
  { id: 'xlsx', label: 'Excel' },
]

async function chooseFile() {
  const file = await bridge.openFile({ filters: [{ name: t('Dados'), extensions: ['csv', 'tsv', 'txt', 'json', 'jsonl', 'ndjson', 'xlsx'] }, { name: t('Todos os arquivos'), extensions: ['*'] }] })
  if (!file) return
  form.file = file
  form.sheet = null
  if (!form.newName) form.newName = file.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '').replace(/[^\w]+/g, '_').toLowerCase()
  await load()
}

const opt = (v: string) => (v === 'auto' ? undefined : v)
async function load() {
  if (!form.file) return
  loading.value = true
  error.value = null
  try {
    preview.value = await call('import/preview', {
      file: form.file, format: opt(form.format), delimiter: opt(form.delimiter), header: form.header, sheet: form.sheet ?? undefined,
      decimal: opt(form.decimal), dates: opt(form.dates),
    })
    form.sheet = preview.value!.sheet ?? null
    await buildMapping()
  } catch (e) {
    error.value = e.message
    preview.value = null
  } finally {
    loading.value = false
  }
}
watch(() => [form.format, form.delimiter, form.header, form.sheet, form.decimal], (a, b) => { if (preview.value && String(a) !== String(b)) load() })

const targetTable = computed(() => tables.value.find((x) => tableKey(x, sess) === form.target))

// File columns → table columns by name (case and punctuation ignored).
const norm = (s: unknown) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '')
const ident = (s: unknown) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'col'
async function buildMapping() {
  const p = preview.value
  if (!p) return
  if (form.create) {
    targetCols.value = []
    mapping.value = p.fields.map((f, i) => ({ source: i, target: ident(f), type: renderType(dialect, p.types[i]) }))
    return
  }
  const tbl = targetTable.value
  if (!tbl) return (mapping.value = [])
  targetCols.value = await call('conn/listColumns', { sId: sess.key, table: tbl.name, schema: tbl.schema }).catch(() => [])
  mapping.value = targetCols.value.map((c) => {
    const i = p.fields.findIndex((f) => norm(f) === norm(c.name))
    return { source: i >= 0 ? i : null, target: c.name, type: c.type, auto: c.auto || /nextval|identity|auto_increment/i.test(c.default || '') }
  })
}
watch(() => [form.create, form.target], () => buildMapping())

const mapped = computed(() => mapping.value.filter((m) => m.source !== null && m.target))
const unmappedRequired = computed(() => form.create ? [] : targetCols.value.filter((c) => !c.nullable && !c.primary && c.default == null && !mapped.value.some((m) => m.target === c.name)).map((c) => c.name))
const canStart = computed(() => preview.value && mapped.value.length && !form.busy && (form.create ? form.newName.trim() : targetTable.value))

function sample(i: number) {
  const v = preview.value?.rows?.[0]?.[i]
  return v === null || v === undefined ? '' : String(v)
}

async function start() {
  form.busy = true
  try {
    const tbl = form.create ? { name: form.newName.trim(), schema: sess.connection.schema ?? null } : targetTable.value
    await startJob(sess, 'import/start', {
      file: form.file, format: opt(form.format), delimiter: opt(form.delimiter), header: form.header, sheet: form.sheet ?? undefined,
      table: tbl!.name, schema: tbl!.schema ?? null, create: form.create,
      mapping: mapped.value.map((m) => ({ source: m.source, target: m.target, type: form.create ? m.type : undefined })),
      mode: form.create ? 'append' : form.mode, emptyAsNull: form.emptyAsNull, nullText: form.nullText || undefined,
      decimal: preview.value!.decimal, dates: opt(form.dates) || preview.value!.dates, atomic: form.atomic, skipErrors: form.skipErrors,
    })
    emit('close')
  } catch (e) {
    toast(e.message, 'error', 6000)
  } finally {
    form.busy = false
  }
}
</script>

<template>
  <Modal :title="t('Importar dados')" :subtitle="t('CSV, TSV, JSON, JSON Lines ou Excel (.xlsx) para uma tabela')" width="820px" @close="emit('close')">
    <div class="tf">
      <label>{{ t('Arquivo') }}</label>
      <div class="tf-row">
        <input class="input mono" :value="form.file" readonly :placeholder="t('Escolha um arquivo…')" style="cursor: pointer" @click="chooseFile" />
        <button class="btn" @click="chooseFile"><Icon name="folder" :size="13" /> {{ t('Escolher…') }}</button>
      </div>
    </div>

    <div v-if="form.file" class="topts">
      <label>{{ t('Formato') }}
        <select v-model="form.format" class="input"><option v-for="f in FORMATS" :key="f.id" :value="f.id">{{ f.label }}</option></select>
      </label>
      <label v-if="preview?.format === 'csv' || form.format === 'csv'">{{ t('Separador') }}
        <select v-model="form.delimiter" class="input">
          <option value="auto">{{ t('Automático') }}{{ preview?.delimiter ? ` (${preview.delimiter === '\t' ? 'Tab' : preview.delimiter})` : '' }}</option>
          <option value=",">,</option><option value=";">;</option><option :value="'\t'">Tab</option><option value="|">|</option>
        </select>
      </label>
      <label v-if="preview?.sheets?.length! > 1">{{ t('Planilha') }}
        <select v-model="form.sheet" class="input"><option v-for="s in preview!.sheets" :key="s" :value="s">{{ s }}</option></select>
      </label>
      <label>{{ t('Decimal') }}
        <select v-model="form.decimal" class="input">
          <option value="auto">{{ t('Automático') }}{{ preview ? ` (${preview.decimal})` : '' }}</option>
          <option value=".">1234.56</option><option value=",">1234,56</option>
        </select>
      </label>
      <label>{{ t('Datas') }}
        <select v-model="form.dates" class="input">
          <option value="auto">{{ t('Automático') }}{{ preview ? ` (${preview.dates})` : '' }}</option>
          <option value="ymd">2024-12-31</option><option value="dmy">31/12/2024</option><option value="mdy">12/31/2024</option>
        </select>
      </label>
      <label v-if="['csv', 'tsv', 'xlsx'].includes(preview?.format!)" class="check"><input v-model="form.header" type="checkbox" /> {{ t('Primeira linha é cabeçalho') }}</label>
    </div>

    <div v-if="loading" class="muted">{{ t('Lendo o arquivo…') }}</div>
    <div v-if="error" class="tnote bad"><Icon name="alert" :size="14" /> {{ error }}</div>

    <template v-if="preview && !loading">
      <div class="tf">
        <label>{{ t('Prévia') }} <span class="count">{{ t('primeiras {n} linhas', { n: preview.rows.length }) }}</span></label>
        <div class="ttable-wrap" style="max-height: 170px">
          <table class="ttable">
            <thead><tr><th v-for="(f, i) in preview.fields" :key="i">{{ f }}</th></tr></thead>
            <tbody>
              <tr v-for="(r, ri) in preview.rows.slice(0, 20)" :key="ri">
                <td v-for="(v, ci) in r" :key="ci" :class="{ null: v === null || v === '' }">{{ v === null ? 'NULL' : v }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="tf">
        <label>{{ t('Destino') }}</label>
        <div class="tf-row">
          <div class="tseg">
            <button :class="{ on: !form.create }" :disabled="!tables.length" @click="form.create = false">{{ t('Tabela existente') }}</button>
            <button :class="{ on: form.create }" @click="form.create = true">{{ t('Nova tabela') }}</button>
          </div>
          <select v-if="!form.create" v-model="form.target" class="input">
            <option v-for="x in tables" :key="tableKey(x, sess)" :value="tableKey(x, sess)">{{ tableKey(x, sess) }}</option>
          </select>
          <input v-else v-model="form.newName" class="input mono" spellcheck="false" :placeholder="t('nome_da_tabela')" />
          <div v-if="!form.create" class="tseg">
            <button :class="{ on: form.mode === 'append' }" @click="form.mode = 'append'">{{ t('Acrescentar') }}</button>
            <button :class="{ on: form.mode === 'truncate' }" :title="t('Apaga as linhas atuais antes de importar')" @click="form.mode = 'truncate'">{{ t('Substituir') }}</button>
          </div>
        </div>
      </div>

      <div class="tf">
        <label>{{ t('Colunas') }} <span class="count">{{ t('{n} de {total} mapeadas', { n: mapped.length, total: mapping.length }) }}</span></label>
        <div class="ttable-wrap" style="max-height: 240px">
          <table class="ttable">
            <thead><tr><th>{{ form.create ? t('Coluna nova') : t('Coluna da tabela') }}</th><th>{{ t('Tipo') }}</th><th>{{ t('Vem de (arquivo)') }}</th><th>{{ t('Exemplo') }}</th></tr></thead>
            <tbody>
              <tr v-for="(m, i) in mapping" :key="i">
                <td>
                  <input v-if="form.create" v-model="m.target" class="input mono" spellcheck="false" />
                  <span v-else>{{ m.target }} <span v-if="m.auto" class="tbadge">auto</span></span>
                </td>
                <td><input v-if="form.create" v-model="m.type" class="input mono" spellcheck="false" /><span v-else>{{ m.type }}</span></td>
                <td>
                  <select v-model="m.source" class="input">
                    <option :value="null">{{ form.create ? t('— não importar —') : t('— nenhuma —') }}</option>
                    <option v-for="(f, fi) in preview.fields" :key="fi" :value="fi">{{ f }}</option>
                  </select>
                </td>
                <td :class="{ null: m.source === null }">{{ m.source === null ? '' : sample(m.source) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div v-if="unmappedRequired.length" class="tnote"><Icon name="alert" :size="14" /> {{ t('Colunas obrigatórias sem origem: {cols}. A importação pode falhar.', { cols: unmappedRequired.join(', ') }) }}</div>

      <div class="topts">
        <label class="check"><input v-model="form.emptyAsNull" type="checkbox" /> {{ t('Vazio vira NULL') }}</label>
        <label>{{ t('Texto que significa NULL') }} <input v-model="form.nullText" class="input mono" placeholder="NULL, \N…" /></label>
        <label class="check" :title="t('Tudo ou nada: um erro desfaz a importação inteira')"><input v-model="form.atomic" type="checkbox" /> {{ t('Numa transação') }}</label>
        <label class="check" :title="t('Pula as linhas com erro e importa o resto')"><input v-model="form.skipErrors" type="checkbox" :disabled="form.atomic" /> {{ t('Pular linhas com erro') }}</label>
      </div>
    </template>

    <template #foot>
      <span class="grow" />
      <button class="btn" @click="emit('close')">{{ t('Cancelar') }}</button>
      <button class="btn primary" :disabled="!canStart" @click="start"><Icon name="import" :size="13" /> {{ t('Importar') }}</button>
    </template>
  </Modal>
</template>
