<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { TRAIN_MODULES, type TrainModule, type TrainNode, type TrainForm } from '../config/training'
import { api } from '../api/client'
import { toast } from '../lib/toast'
import { errorMessage } from '../lib/error'
import ImageZoom from '../components/ImageZoom.vue'

const QC_KEY = 'nb_training_qc'

const mod: TrainModule = TRAIN_MODULES[0]
const qcOn = ref(localStorage.getItem(QC_KEY) === '1')
const selected = ref<string>('sup')

watch(qcOn, (v) => {
  localStorage.setItem(QC_KEY, v ? '1' : '0')
  if (!v && selected.value === 'qc') selected.value = 'recv'
})

const nodeMap = computed(() => {
  const m: Record<string, TrainNode> = {}
  for (const n of mod.nodes) m[n.key] = n
  return m
})

async function openForm(fm: TrainForm) {
  if (!fm.file) {
    toast(fm.name + '：还没收录文件', 'warn')
    return
  }
  try {
    await api.openForm(fm.file)
    toast('已打开：' + fm.name)
  } catch (e) {
    toast('打开失败：' + (e as Error).message, 'err')
  }
}

const chains = computed(() =>  mod.chains
    .filter((c) => !c.qcOnly || qcOn.value)
    .map((c) => ({
      ...c,
      nodeKeys: c.nodes.filter((k) => qcOn.value || !nodeMap.value[k]?.qcOnly),
    }))
    .filter((c) => c.nodeKeys.length > 0),
)

const doc = computed(() => mod.docs[selected.value])

/** 甲：把当前单据的菜单项在易助里标出来（代号来自菜单快照，可从 doc.menu 里的（PURCC03）解析） */
const marking = ref(false)
const markUrl = ref('')
const markFull = ref('')
const markMsg = ref('')
const opening = ref(false)
const openUrl = ref('')
const openMsg = ref('')

/** 乙：直接让易助把这张单打开（只点菜单，不改任何数据） */
async function openDoc() {
  const code = codeOf(doc.value?.menu || '')
  const name = selectedName.value || ''
  if (!code && !name) {
    openMsg.value = '这个单据没有程序代号，也拿不到名称，开不了'
    return
  }
  opening.value = true
  openMsg.value = ''
  openUrl.value = ''
  try {
    const r = await api.uiOpen(code, name)
    if (r.ok && r.url) {
      openUrl.value = r.url
      openMsg.value = `已打开「${r.name || code || name}」`
    } else {
      openMsg.value = r.error || '没打开，先把易助主界面打开'
    }
  } catch (e) {
    openMsg.value = errorMessage(e)
  } finally {
    opening.value = false
  }
}

function codeOf(text: string): string {
  const m = /[（(]([A-Z0-9]{4,12})[)）]/.exec(text || '')
  return m ? m[1] : ''
}

async function markDoc() {
  const code = codeOf(doc.value?.menu || '')
  const name = selectedName.value || ''
  if (!code && !name) {
    markMsg.value = '这个单据没有程序代号，也拿不到名称，标不了'
    return
  }
  marking.value = true
  markMsg.value = ''
  try {
    const r = await api.uiLocate(code, name)
    if (r.ok && r.url) {
      markUrl.value = r.url || r.urlZoom || ''
      markFull.value = r.url || ''
      markMsg.value = `已圈出「${r.name || code || name}」`
    } else {
      markUrl.value = ''
      markMsg.value = r.error || '没标出来，先把易助主界面打开'
    }
  } catch (e) {
    markMsg.value = errorMessage(e)
  } finally {
    marking.value = false
  }
}
/** 字段级：先把这张单的字段名列表拉下来，再按名字圈 */
const fieldLabels = ref<string[]>([])
const fieldPick = ref('')
const fieldUrl = ref('')
const fieldMsg = ref('')
const fieldBusy = ref(false)

async function loadFields() {
  const code = codeOf(doc.value?.menu || '')
  fieldLabels.value = []
  fieldPick.value = ''
  fieldUrl.value = ''
  fieldMsg.value = ''
  if (!code) return
  try {
    const r = await api.uiFields(code)
    if (r.ok && r.labels?.length) {
      fieldLabels.value = r.labels
      fieldPick.value = r.labels.find((x) => x && x !== selectedName.value) || r.labels[0]
    } else {
      fieldMsg.value = '这个单据还没解析出字段名'
    }
  } catch (e) {
    fieldMsg.value = errorMessage(e)
  }
}

async function markField() {
  const code = codeOf(doc.value?.menu || '')
  if (!code || !fieldPick.value) return
  fieldBusy.value = true
  fieldMsg.value = ''
  try {
    const r = await api.uiField(code, fieldPick.value)
    if (r.ok && r.url) {
      fieldUrl.value = r.url
      fieldMsg.value = `已圈出「${r.label}」`
    } else {
      fieldUrl.value = ''
      fieldMsg.value = r.error || '没圈出来'
    }
  } catch (e) {
    fieldMsg.value = errorMessage(e)
  } finally {
    fieldBusy.value = false
  }
}

const sideRef = ref<HTMLElement | null>(null)
watch(selected, () => {
  markUrl.value = ''
  markFull.value = ''
  markMsg.value = ''
  fieldUrl.value = ''
  fieldMsg.value = ''
  void loadFields()
  if (sideRef.value) sideRef.value.scrollTop = 0
})
const selectedName = computed(() => nodeMap.value[selected.value]?.name ?? '')

onMounted(() => {
  void loadFields()
})

function pick(key: string) {
  if (!qcOn.value && nodeMap.value[key]?.qcOnly) return
  selected.value = key
}
</script>

<template>
  <section class="train">
    <div class="head">
      <span class="kick">05 培训</span>
      <h2>{{ mod.name }}</h2>

      <label v-if="mod.qcToggle" class="switch">
        <input v-model="qcOn" type="checkbox" />
        <span class="track"><i /></span>
        <span class="label">走检验（QC）</span>
      </label>

    </div>

    <div class="body">
      <div class="panel">
        <div v-for="c in chains" :key="c.key" class="chain">
          <div class="cname">{{ c.name }}</div>
          <div class="row">
            <template v-for="(k, i) in c.nodeKeys" :key="k + i">
              <span v-if="i > 0" class="arw">→</span>
              <button class="node" :class="{ on: selected === k, qc: nodeMap[k]?.qcOnly }" @click="pick(k)">
                <b>{{ nodeMap[k]?.name }}</b>
                <em>{{ nodeMap[k]?.role }}</em>
              </button>
            </template>
          </div>
        </div>
        <div class="forms">
          <div class="fcap">配套表单</div>
          <div class="flist">
            <button
              v-for="fm in mod.forms"
              :key="fm.code"
              class="form"
              :class="{ has: !!fm.file }"
              :title="fm.file ? '点开看这张表' : '暂未收录文件'"
              @click="openForm(fm)"
            >
              <em>{{ fm.code }}</em>{{ fm.name }}
            </button>
          </div>
        </div>
      </div>

      <div ref="sideRef" class="panel side">
        <div class="dname">{{ selectedName }}</div>
        <template v-if="doc">
          <div class="q">
            <h4>① 做什么 · What</h4>
            <p>{{ doc.what }}</p>
          </div>
          <div class="q">
            <h4>② 为什么 · Why</h4>
            <p>{{ doc.why }}</p>
          </div>
          <div class="q">
            <h4>③ 谁做 · Who</h4>
            <p v-for="(w, i) in doc.who" :key="i">{{ w }}</p>
          </div>
          <div class="q">
            <h4>④ 什么时候 · When</h4>
            <p>{{ doc.when }}</p>
          </div>
          <div class="q">
            <h4>⑤ 交给谁 · Where</h4>
            <p>{{ doc.where }}</p>
          </div>
          <div v-if="doc.menu" class="q">
            <h4>⑥ 在哪儿点</h4>
            <p class="menu">{{ doc.menu }}</p>
            <div class="markbar">
              <button class="btn ghost small" type="button" :disabled="marking" @click="markDoc">
                {{ marking ? '定位中…' : '在易助里标出来' }}
              </button>
              <button class="btn small" type="button" :disabled="opening" @click="openDoc">
                {{ opening ? '正在打开…' : '打开这张单' }}
              </button>
              <span v-if="markMsg" class="sub">{{ markMsg }}</span>
            </div>
            <ImageZoom v-if="markUrl" class="markshot" :src="markUrl" alt="该菜单在易助里的位置" />
            <div v-if="fieldLabels.length" class="markbar fieldbar">
              <select v-model="fieldPick" class="fsel" :disabled="fieldBusy">
                <option v-for="lb in fieldLabels" :key="lb" :value="lb">{{ lb }}</option>
              </select>
              <button class="btn ghost small" type="button" :disabled="fieldBusy || !fieldPick" @click="markField">
                {{ fieldBusy ? '圈选中…' : '圈出这个字段' }}
              </button>
              <span v-if="fieldMsg" class="sub">{{ fieldMsg }}</span>
            </div>
            <ImageZoom v-if="fieldUrl" class="markshot" :src="fieldUrl" alt="字段在单据里的位置" />
            <span v-if="openMsg" class="sub">{{ openMsg }}</span>
            <ImageZoom v-if="openUrl" class="markshot" :src="openUrl" alt="在易助里打开的单据" />
            <a v-if="markFull" class="sub linkish" :href="markFull" target="_blank" rel="noreferrer">看整屏截图</a>
          </div>
          <div v-if="doc.actions && doc.actions.length" class="q">
            <h4>⑦ 照着点</h4>
            <ol class="acts">
              <li v-for="(a, i) in doc.actions" :key="i">
                <span class="an">{{ i + 1 }}</span>
                <span class="at">{{ a.text }}</span>
                <span v-if="a.field" class="af">{{ a.field }}</span>
              </li>
            </ol>
          </div>
          <div class="q">
            <h4>⑧ 怎么做对 · How</h4>
            <p v-for="(c2, i) in doc.how" :key="i">· {{ c2 }}</p>
          </div>
          <div v-if="doc.ask && doc.ask.length" class="q">
            <h4>⑨ 调研时要问清</h4>
            <p v-for="(a2, i) in doc.ask" :key="i" class="askq">· {{ a2 }}</p>
          </div>
          <div v-if="doc.traps && doc.traps.length" class="q">
            <h4>⑩ 坑</h4>
            <p v-for="(t, i) in doc.traps" :key="i" class="trap">· {{ t }}</p>
          </div>
          <p v-if="doc.output" class="out">产出：{{ doc.output }}</p>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.train {
  padding: 14px 22px 10px;
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.head {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 38px;
  flex: none;
}
.kick {
  font-size: var(--fs-kicker);
  letter-spacing: 1.2px;
  color: var(--seal);
  font-weight: 600;
}
.head h2 {
  margin: 0;
  font-size: var(--fs-card);
  font-weight: 800;
  letter-spacing: 0.5px;
  color: var(--ink);
}
.switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 4px 12px 4px 8px;
  background: var(--paper-2);
  cursor: pointer;
  user-select: none;
}
.switch input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}
.switch .track {
  width: 26px;
  height: 15px;
  border-radius: 999px;
  background: #dcd4c4;
  position: relative;
  transition: background 0.18s;
}
.switch .track i {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(28, 27, 25, 0.25);
  transition: left 0.18s;
}
.switch input:checked + .track {
  background: var(--seal);
}
.switch input:checked + .track i {
  left: 13px;
}
.switch .label {
  font-size: var(--fs-sub);
  color: var(--ink-2);
}
.switch input:checked ~ .label {
  color: var(--seal);
}
.hint {
  margin-left: auto;
  font-size: var(--fs-sub);
  color: var(--ink-3);
}
.body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
  gap: 16px;
  margin-top: 12px;
}
.panel {
  background: var(--paper-2);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 18px 20px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  padding-top: 22px;
}
.chain {
  margin-bottom: 30px;
}
.chain:last-child {
  margin-bottom: 0;
}
.cname {
  font-size: var(--fs-card);
  font-weight: 700;
  color: var(--ink);
  margin-bottom: 9px;
}
.row {
  display: flex;
  align-items: stretch;
  gap: 5px;
}
.node {
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 5px;
  padding: 14px 10px;
  flex: 1 1 0;
  min-width: 0;
  text-align: center;
  display: flex;
  flex-direction: column;
  justify-content: center;
  cursor: pointer;
  font-family: inherit;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.node b {
  display: block;
  font-size: 16px;
  white-space: nowrap;
  font-weight: 700;
  line-height: 1.3;
  color: var(--ink);
}
.node em {
  display: block;
  font-style: normal;
  font-size: 13px;
  color: var(--ink-3);
  margin-top: 5px;
  letter-spacing: 0.3px;
}
.node:hover {
  border-color: var(--ink-3);
}
.node.on {
  border-color: var(--seal);
  box-shadow: inset 0 0 0 1px var(--seal);
  background: #fff;
}
.node.on b {
  color: var(--seal);
}
.node.qc {
  border-style: dashed;
  border-color: #c3a9a6;
  background: transparent;
}
.node.qc b {
  color: var(--seal);
  opacity: 0.9;
}
.arw {
  flex: 0 0 12px;
  color: var(--ink-3);
  font-size: 13px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.forms {
  margin-top: 4px;
  padding-top: 14px;
  border-top: 1px dashed var(--line-soft);
}
.fcap {
  font-size: var(--fs-sub);
  font-weight: 700;
  color: var(--ink);
  margin-bottom: 9px;
}
.flist {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.form.f2 {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: var(--fs-sub);
  color: var(--ink-2);
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 5px 12px;
}
.form em {
  margin-right: 6px;
  font-style: normal;
  font-size: var(--fs-xs);
  color: var(--seal);
  letter-spacing: 0.4px;
}
.side {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 9px;
  justify-content: flex-start;
  overflow-y: auto;
}
.dname {
  font-size: var(--fs-card);
  font-weight: 800;
  color: var(--ink);
  margin-bottom: 2px;
}
.q {
  width: 100%;
  border-left: 3px solid var(--seal);
  padding: 7px 12px 8px;
  background: var(--paper);
  border-radius: 0 5px 5px 0;
}
.q h4 {
  margin: 0 0 7px;
  font-size: var(--fs-sub);
  color: var(--seal);
  letter-spacing: 0.6px;
  font-weight: 700;
}
.q p {
  margin: 0 0 4px;
  font-size: var(--fs-body);
  line-height: 1.72;
  color: var(--ink-2);
}
.q p:last-child {
  margin-bottom: 0;
}
.markbar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 8px 0 4px;
}
.fieldbar {
  margin-top: 8px;
}
.fsel {
  height: 28px;
  min-width: 160px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--r-xs);
  background: var(--paper);
  color: var(--ink);
  font-size: 12.5px;
}
.markshot {
  display: block;
  max-width: 100%;
  max-height: 420px;
  width: auto;
  margin: 6px auto 0;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  box-shadow: 0 2px 10px rgba(28, 27, 25, 0.06);
  cursor: zoom-in;
}
.linkish {
  display: inline-block;
  margin-top: 4px;
}
.q .menu {
  display: inline-block;
  padding: 4px 9px;
  border-radius: 4px;
  background: var(--paper-2);
  border: 1px solid var(--line-soft);
  font-weight: 600;
  color: var(--ink);
}
.acts {
  list-style: none;
  margin: 0;
  padding: 0;
}
.acts li {
  display: flex;
  align-items: baseline;
  gap: 7px;
  padding: 3px 0;
  font-size: var(--fs-body);
  line-height: 1.6;
  color: var(--ink-2);
}
.an {
  flex: none;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  background: var(--seal-wash);
  color: var(--seal);
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.at {
  flex: 1;
}
.af {
  flex: none;
  font-size: 11.5px;
  color: var(--ink-3);
  border: 1px dashed var(--line);
  border-radius: 3px;
  padding: 0 5px;
}
.q p.askq {
  color: var(--ink-2);
}
.trap {
  color: var(--warn);
}
.out {
  width: 100%;
  margin: 0;
  padding-top: 6px;
  border-top: 1px dashed var(--line-soft);
  font-size: 12px;
  color: var(--ink-3);
}
.form.has {
  cursor: pointer;
  border-color: var(--seal-line);
  color: var(--seal);
}
.form.has:hover {
  background: var(--seal-wash);
}
</style>