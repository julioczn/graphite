<script setup lang="ts">
// Every keyboard shortcut, grouped by where it works. Opened from the keyboard
// button (activity bar / connection screen) or Mod+Shift+/ ("Mod+?").
import { ref, computed } from 'vue'
import { store } from '../lib/store'
import { t } from '../lib/i18n'
import { key } from '../lib/keys'
import { combos, keymapPrefs, profiles } from '../lib/keymaps'
import Modal from './Modal.vue'
import Icon from './Icon.vue'

// Each combo is a list of keys (shown as kbd); `or` lists alternatives. Actions
// the shortcut profile leaves without a key aren't listed.
const all = computed(() => [
  {
    title: t('Geral'),
    items: [
      { keys: combos('quickSearch'), label: t('Busca rápida: tabelas, views e consultas salvas') },
      { keys: combos('newQuery'), label: t('Nova consulta') },
      { keys: combos('closeTab'), label: t('Fechar a aba') },
      { keys: [...combos('nextTab'), ...combos('prevTab')], label: t('Próxima / aba anterior') },
      { keys: combos('toggleSidebar'), label: t('Mostrar ou esconder a barra lateral') },
      { keys: combos('refresh'), label: t('Recarregar a tabela aberta') },
      { keys: combos('commit'), label: t('Commit da transação aberta') },
      { keys: combos('rollback'), label: t('Rollback da transação aberta') },
      { keys: [['mod', 'shift', '?']], label: t('Esta lista de atalhos') },
    ],
  },
  {
    title: t('Conexões'),
    items: [
      { keys: [['mod', '\\']], label: t('Lado a lado: duas conexões ao mesmo tempo') },
      { keys: [['mod', 'alt', '←'], ['mod', 'alt', '→']], label: t('Ir para o painel da esquerda / direita') },
      { keys: [[t('botão do meio')]], label: t('Na aba de uma conexão ou consulta: fecha') },
      { keys: [['Esc']], label: t('Na tela de conexão aberta por cima: volta') },
    ],
  },
  {
    title: t('Editor SQL'),
    items: [
      { keys: combos('run'), label: t('Executar tudo, ou só a seleção') },
      { keys: combos('runHere'), label: t('Executar a seleção, ou a instrução sob o cursor') },
      { keys: combos('runCurrent'), label: t('Executar a instrução sob o cursor') },
      { keys: combos('save'), label: t('Salvar a consulta') },
      { keys: combos('explain'), label: t('Plano de execução da instrução atual') },
      { keys: combos('format'), label: t('Formatar SQL (a seleção ou o script)') },
      { keys: combos('rename'), label: t('Renomear: seleciona todos os usos do nome sob o cursor') },
      { keys: [['ctrl', 'Space']], label: t('Autocompletar tabelas, colunas e snippets') },
      { keys: [['Tab'], ['shift', 'Tab']], label: t('Snippet: próximo / campo anterior (Esc sai)') },
      { keys: [...combos('commentLines'), ...combos('uncommentLines'), ...combos('comment')], label: t('Comentar / descomentar linhas') },
      { keys: [...combos('find'), ...combos('findNext')], label: t('Localizar / próxima ocorrência') },
      { keys: combos('nextOccurrence'), label: t('Selecionar a próxima ocorrência') },
      { keys: combos('expandSelection'), label: t('Expandir a seleção') },
      { keys: [...combos('prevStatement'), ...combos('nextStatement')], label: t('Ir para a instrução anterior / próxima') },
      { keys: [...combos('moveLineUp'), ...combos('moveLineDown')], label: t('Mover a linha') },
      { keys: [...combos('duplicateLineUp'), ...combos('duplicateLineDown')], label: t('Duplicar a linha') },
      { keys: combos('deleteLine'), label: t('Apagar a linha') },
      { keys: [['mod', 'Z'], ...combos('redo')], label: t('Desfazer / refazer') },
    ],
  },
  {
    title: t('Grade de resultados'),
    items: [
      { keys: [['←', '↑', '↓', '→'], ['Tab']], label: t('Mover a célula selecionada') },
      { keys: [['PgUp'], ['PgDn']], label: t('Uma página acima / abaixo') },
      { keys: [['Home'], ['End']], label: t('Primeira / última coluna') },
      { keys: [['mod', 'Home'], ['mod', 'End']], label: t('Primeira / última linha') },
      { keys: [['enter'], ['F2']], label: t('Editar a célula (Enter grava, Esc cancela)') },
      { keys: [['del']], label: t('Definir NULL; no nº da linha, marcar para excluir') },
      { keys: [['shift', t('clique')], ['shift', '↑', '↓', '←', '→']], label: t('Estender a seleção (células, ou linhas pelo nº da linha)') },
      { keys: [['mod', 'A']], label: t('Selecionar todas as linhas') },
      { keys: [['mod', 'C']], label: t('Copiar a célula, a linha ou a seleção (cola em planilhas)') },
      { keys: [['Esc']], label: t('Limpar a seleção') },
    ],
  },
  {
    title: t('Listas e assistente'),
    items: [
      { keys: [['↑'], ['↓'], ['enter']], label: t('Escolher na busca rápida, snippets, schemas e menus') },
      { keys: [['enter']], label: t('Assistente de AI: enviar a mensagem') },
      { keys: [['shift', 'enter']], label: t('Assistente de AI: nova linha') },
      { keys: [['enter']], label: t('Diagrama ER: centralizar a tabela encontrada') },
    ],
  },
])

const groups = computed(() => all.value.map((g) => ({ ...g, items: g.items.filter((i) => i.keys.length) })))

const q = ref('')
const shown = computed(() => {
  const s = q.value.trim().toLowerCase()
  if (!s) return groups.value
  return groups.value
    .map((g) => ({ ...g, items: g.items.filter((i) => i.label.toLowerCase().includes(s) || g.title.toLowerCase().includes(s)) }))
    .filter((g) => g.items.length)
})
const close = () => (store.shortcuts = false)
</script>

<template>
  <Modal :title="t('Atalhos de teclado')" width="760px" @close="close">
    <label class="profile">
      {{ t('Perfil') }}
      <select v-model="keymapPrefs.profile" class="input">
        <option v-for="p in profiles" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
    </label>
    <div class="find">
      <Icon name="search" :size="14" />
      <input v-model="q" class="input" :placeholder="t('Filtrar atalhos')" autofocus @keydown.esc.stop="q ? (q = '') : close()" />
    </div>
    <div class="cols">
      <section v-for="g in shown" :key="g.title" class="group">
        <h4>{{ g.title }}</h4>
        <div v-for="(it, i) in g.items" :key="i" class="row">
          <span class="combo">
            <template v-for="(combo, j) in it.keys" :key="j">
              <span v-if="j" class="or">/</span>
              <span v-for="k in combo" :key="k" class="kbd">{{ key(k) }}</span>
            </template>
          </span>
          <span class="label">{{ it.label }}</span>
        </div>
      </section>
      <div v-if="!shown.length" class="none">{{ t('Nenhum atalho encontrado') }}</div>
    </div>
  </Modal>
</template>

<style scoped>
.profile { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; color: var(--fg-3); font-size: 12px; }
.profile .input { width: auto; }
.find { position: relative; margin-bottom: 12px; }
.find .icon { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: var(--fg-4); }
.find .input { width: 100%; padding-left: 30px; }
.cols { columns: 2 320px; column-gap: 28px; }
.group { break-inside: avoid; margin-bottom: 16px; }
h4 {
  margin: 0 0 6px; font-size: 11px; font-weight: 600; letter-spacing: 0.08em;
  text-transform: uppercase; color: var(--fg-3);
}
.row { display: grid; grid-template-columns: 150px 1fr; align-items: baseline; gap: 12px; padding: 4px 0; border-bottom: 1px solid var(--line-2); font-size: 12.5px; }
.combo { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 3px; }
.or { color: var(--fg-4); margin: 0 2px; }
.label { color: var(--fg-2); }
.none { color: var(--fg-3); padding: 12px 0; }
</style>
