<script setup lang="ts">
/** 跨表带值（P2）：01 目标 → 02 来源 → 高级选项 → 预览/执行。
 *  行为对齐旧界面 #tab-sync，差异只在"切单据/来源会清空旧结果"这一处（旧版会残留）。 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { storeToRefs } from 'pinia'
import ColumnCombo from '../components/ColumnCombo.vue'
import TriggersView from './TriggersView.vue'
import { useAppStore } from '../stores/app'
import { useCrossFillStore } from '../stores/crossfill'
import { api } from '../api/client'
import { errorMessage } from '../lib/error'
import { toast } from '../lib/toast'

/** 03 编码：页内两个标签「跨表带值 / 触发器」，两者同属编码阶段 */
const view = ref<'run' | 'trg'>('run')

const app = useAppStore()
const store = useCrossFillStore()
const {
  docs,
  docId,
  tgtCol,
  srcId,
  srcValCol,
  force,
  createTrigger,
  mergeDisplay,
  curDoc,
  tgtCols,
  srcOptions,
  valCols,
  triggerBlocked,
  canPreview,
  clearEnabled,
  preview,
  probe,
  previewing,
  executing,
  busy,
  defaultValCol,
  result,
  message,
  messageKind,
  metaState,
  metaError,
} = storeToRefs(store)

const route = useRoute()

/** 某列是否全空（全空就不显示这一列，避免出现大片空白格） */
function colVisible(rows: Record<string, unknown>[] | undefined, key: string) {
  if (!rows || !rows.length) return true
  return rows.some((r) => String(r[key] ?? '').trim() !== '')
}
const previewHasSeq = computed(() => colVisible(preview.value?.sample as Record<string, unknown>[] | undefined, '序号'))
const previewHasNow = computed(() => colVisible(preview.value?.sample as Record<string, unknown>[] | undefined, '现值'))
const probeHasSeq = computed(() => colVisible(probe.value?.sample as Record<string, unknown>[] | undefined, '序号'))
const probeHasNow = computed(() => colVisible(probe.value?.sample as Record<string, unknown>[] | undefined, '现值'))

/** 已保存的带值方案（存 %APPDATA%\N-B助手\impl\plans） */
const plans = ref<{ id: string; title: string; updatedAt: string }[]>([])
const planBusy = ref(false)

function planTitle() {
  const d = curDoc.value?.name || docId.value
  const s = srcOptions.value.find((o) => o.id === srcId.value)?.name || srcId.value
  return `${d} · ${tgtCol.value || '?'} ← ${s} · ${srcValCol.value || '?'}`
}

async function loadPlans() {
  try {
    const r = await api.implList('plans')
    plans.value = (r.items || []).map((it) => ({ id: it.id, title: it.title, updatedAt: it.updatedAt }))
  } catch {
    plans.value = []
  }
}

async function savePlan() {
  if (!docId.value || !srcId.value || !tgtCol.value || !srcValCol.value) {
    toast('先把目标、来源、列都选上再存方案', 'warn')
    return
  }
  planBusy.value = true
  try {
    const id = `PLAN-${Date.now().toString(36).toUpperCase()}`
    await api.implSave('plans', id, {
      title: planTitle(),
      docId: docId.value,
      srcId: srcId.value,
      tgtCol: tgtCol.value,
      srcValCol: srcValCol.value,
      force: force.value,
      createTrigger: createTrigger.value,
      mergeDisplay: mergeDisplay.value,
    })
    await loadPlans()
    toast('方案已保存')
  } catch (e) {
    toast(errorMessage(e), 'err')
  } finally {
    planBusy.value = false
  }
}

async function applyPlan(id: string) {
  if (!id) return
  try {
    const r = await api.implGet('plans', id)
    const p = r.item as Record<string, unknown>
    if (p.docId) store.setDoc(String(p.docId))
    if (p.srcId) store.setSrc(String(p.srcId))
    if (p.tgtCol) store.setTgtCol(String(p.tgtCol))
    if (p.srcValCol) store.setSrcValCol(String(p.srcValCol))
    store.clearRunState()
    toast(`已载入方案：${String(p.title || id)}`)
  } catch (e) {
    toast(errorMessage(e), 'err')
  }
}


onMounted(async () => {
  if (!docs.value.length) await store.loadMeta()
  void loadPlans()
  const doc = String(route.query.doc || '')
  const tgt = String(route.query.tgt || '')
  const src = String(route.query.src || '')
  const val = String(route.query.val || '')
  if (doc && src) {
    store.setDoc(doc)
    store.setSrc(src)
    if (tgt) store.setTgtCol(tgt)
    if (val) store.setSrcValCol(val)
    if (String(route.query.auto || '') === '1' && store.canPreview) void store.previewNow()
  }
})

// 账套/服务器切换后字典必须重拉，否则会拿旧账套的列去写新库
watch(
  () => app.generation,
  () => {
    store.invalidate()
    void store.loadMeta()
  },
)

/** 旧界面把 info=true 的单据放进「信息档」分组，这里保持同样的分组方式 */
const docGroups = computed(() => ({
  normal: docs.value.filter((d) => !d.info),
  info: docs.value.filter((d) => d.info),
}))
const srcGroups = computed(() => ({
  normal: srcOptions.value.filter((s) => !s.info),
  info: srcOptions.value.filter((s) => s.info),
}))

const docSub = computed(() => {
  if (metaState.value === 'loading') return '正在加载单据字典，请稍候...'
  if (metaState.value === 'error') return metaError.value
  const d = curDoc.value
  if (!d) return ''
  const party = d.party === 'supplier' ? '供应商' : d.party === 'customer' ? '客户' : '无往来维度'
  return `${d.sub} · 品号列 ${d.refCol || d.keyCol} · ${party}`
})

const tgtSub = computed(() => {
  if (!docId.value) return ''
  const n = tgtCols.value.length
  return n ? `共 ${n} 个自定义字段（系统默认字段不支持带值，请选择）` : '该单据没有自定义字段（960–995），不能传值'
})

const valSub = computed(() => {
  if (!docId.value) return '请先选择单据'
  if (!srcId.value) return srcOptions.value.length ? '请先选择来源档' : '当前单据没有可选来源档'
  const hint = defaultValCol.value ? `（默认关联 ${defaultValCol.value}）` : ''
  return `共 ${valCols.value.length} 个可选值列${hint}`
})

const previewTitle = computed(() => {
  if (!preview.value) return ''
  const d = curDoc.value
  return `目标 ${d ? `${d.sub}.${tgtCol.value}` : tgtCol.value} ← 来源 ${srcId.value}.${srcValCol.value}`
})

const banners = computed(() => {
  const p = preview.value
  if (!p) return [] as { kind: 'warn' | 'note'; text: string }[]
  const list: { kind: 'warn' | 'note'; text: string }[] = []
  // 类型不匹配 / 链条提示属于风险项，用告警色；其余是说明
  if (p.typeWarning) list.push({ kind: 'warn', text: p.typeWarning })
  if (p.chainWarning) list.push({ kind: 'warn', text: p.chainWarning })
  if (p.mergeNote) list.push({ kind: 'note', text: p.mergeNote })
  if (p.partyNote) list.push({ kind: 'note', text: p.partyNote })
  if (p.note) list.push({ kind: 'note', text: p.note })
  return list
})

/** 空结果也要解释清楚，否则用户会以为工具坏了（旧界面按合并显示分两套文案） */
const emptyHint = computed(() => {
  if (!preview.value) return ''
  if (mergeDisplay.value) {
    return '源值为空、或来源档与目标单据没有匹配的行。合并显示只追加不覆盖，可先确认来源档与值列。'
  }
  return force.value
    ? '源值为空、或来源档与目标单据没有匹配的行。'
    : '源值为空、或该列已经有值（数值 0 也算已有值）。需要覆盖已有值请勾选「强制覆盖」。'
})

/** 后端预览只回 50 行样本，命中更多时必须说明，否则用户会以为只写了这些 */
const sampleNote = computed(() => {
  const p = preview.value
  if (!p) return ''
  const total = Number(p.totalRows || 0)
  const shown = p.sample?.length ?? 0
  if (!total || shown >= total) return ''
  return `预览只列前 ${shown} 行样本，实际会写入 ${total} 行；执行前建议先看一眼备份目录。`
})


function onDocChange() {
  store.setDoc(docId.value)
}

function onSrcChange() {
  store.setSrc(srcId.value)
}

async function onClear() {
  await store.clearTgtCol()
}

async function onExecute() {
  await store.executeNow()
}
</script>

<template>
  <div class="viewtabs" role="tablist">
    <button
      type="button"
      role="tab"
      class="vt"
      :class="{ on: view === 'run' }"
      :aria-selected="view === 'run'"
      @click="view = 'run'"
    >
      跨表带值
    </button>
    <button
      type="button"
      role="tab"
      class="vt"
      :class="{ on: view === 'trg' }"
      :aria-selected="view === 'trg'"
      @click="view = 'trg'"
    >
      触发器
    </button>
  </div>

  <TriggersView v-if="view === 'trg'" />

  <section v-show="view === 'run'" class="page">
    <div class="flow">
      <div class="paper-card card">
        <div class="step"><b>01</b> 目标</div>

        <label class="lbl" for="cf-doc">目标单据（主表）</label>
        <select id="cf-doc" v-model="docId" :disabled="!docs.length" :title="docSub" @change="onDocChange">
          <option value="">—— 请选择单据 ——</option>
          <optgroup v-if="docGroups.normal.length" label="业务单据">
            <option v-for="d in docGroups.normal" :key="d.id" :value="d.id">{{ d.name }}</option>
          </optgroup>
          <optgroup v-if="docGroups.info.length" label="信息档">
            <option v-for="d in docGroups.info" :key="d.id" :value="d.id">{{ d.name }}</option>
          </optgroup>
        </select>
        <p v-if="metaState === 'error'" class="sub err">{{ metaError }}</p>

        <label id="cf-tgt-label" class="lbl">目标列（要写入哪一列）</label>
        <ColumnCombo
          label-id="cf-tgt-label"
          :model-value="tgtCol"
          :options="tgtCols"
          @update:model-value="store.setTgtCol"
          :disabled="!docId"
          placeholder="搜索自定义字段..."
          :empty-text="docId ? '该单据没有自定义字段' : '请先选择单据'"
        />
        <p class="sub">{{ tgtSub }}</p>

        <div class="clear-row">
          <button class="btn danger" type="button" :disabled="!clearEnabled || busy" @click="onClear">清除目标字段</button>
          <span class="sub">清除当前目标字段的所有非空值，执行前备份</span>
        </div>
      </div>

      <div class="flow-arrow">→</div>

      <div class="paper-card card">
        <div class="step"><b>02</b> 来源</div>

        <label class="lbl" for="cf-src">来源档（自动排除已选单据）</label>
        <select id="cf-src" v-model="srcId" :disabled="!docId" @change="onSrcChange">
          <option value="">—— 请选择来源档 ——</option>
          <optgroup v-if="srcGroups.normal.length" label="业务单据">
            <option v-for="s in srcGroups.normal" :key="s.id" :value="s.id">{{ s.name }}</option>
          </optgroup>
          <optgroup v-if="srcGroups.info.length" label="信息档">
            <option v-for="s in srcGroups.info" :key="s.id" :value="s.id">{{ s.name }}</option>
          </optgroup>
        </select>
        <p v-if="docId && !srcOptions.length" class="sub">当前单据没有可选来源档</p>

        <label id="cf-val-label" class="lbl">来源值列（取哪一列的值，可搜索切换）</label>
        <ColumnCombo
          label-id="cf-val-label"
          :model-value="srcValCol"
          :options="valCols"
          @update:model-value="store.setSrcValCol"
          :disabled="!srcId"
          placeholder="先选择来源档，再选来源值列..."
          :empty-text="srcId ? '该来源档没有可选值列' : '请先选择来源档'"
        />
        <p class="sub">{{ valSub }}</p>
      </div>
    </div>

    <div class="paper-card adv">
      <div class="adv-title">高级选项</div>
      <div class="adv-body">
        <label class="chk"><input v-model="force" type="checkbox" @change="store.clearRunState()" /> 强制覆盖</label>
        <label class="chk">
          <input v-model="createTrigger" type="checkbox" :disabled="triggerBlocked" @change="store.clearRunState()" /> 建立触发器
        </label>
        <label class="chk"><input v-model="mergeDisplay" type="checkbox" @change="store.clearRunState()" /> 合并显示</label>
        <span v-if="triggerBlocked" class="sub">付款单身汇总依赖付款冲账档，保存后用「执行」更新</span>
      </div>
    </div>

    <p v-if="message" class="status" :class="messageKind" role="status" aria-live="polite">{{ message }}</p>

    <div class="planbar">
      <span class="plan-label">方案</span>
      <select class="plan-sel" :disabled="planBusy" @change="applyPlan(($event.target as HTMLSelectElement).value)">
        <option value="">— 选一个已保存的方案 —</option>
        <option v-for="p in plans" :key="p.id" :value="p.id">{{ p.title }}</option>
      </select>
      <button class="btn ghost" type="button" :disabled="planBusy" @click="savePlan">另存为方案</button>
      <span class="sub">存下来下次直接选，换客户也能复用同一套取数规则。</span>
    </div>

    <div class="actionbar">
      <span class="sub">执行前自动备份；强制覆盖 / 触发器 / 合并在高级选项里。</span>
      <div class="btns">
        <button class="btn" type="button" :disabled="busy" @click="store.previewNow()">
          {{ previewing ? '预览中...' : '预览' }}
        </button>
        <button class="btn primary" type="button" :disabled="busy || !canPreview" @click="onExecute">
          {{ executing ? '执行中...' : '执行' }}
        </button>
      </div>
    </div>

    <div v-if="preview" class="block">
      <div class="block-head">
        <strong>{{ previewTitle }}</strong>
        <span class="sub">共 {{ preview.totalRows ?? 0 }} 行待填入</span>
      </div>
      <p v-if="sampleNote" class="sub">{{ sampleNote }}</p>
      <table v-if="preview.sample && preview.sample.length" class="grid">
        <thead>
          <tr>
            <th>单号</th>
            <th v-if="previewHasSeq">序号</th>
            <th v-if="previewHasNow">现值</th>
            <th>应带</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, i) in preview.sample" :key="(row['单号'] || '') + '#' + (row['序号'] || i)">
            <td>{{ row['单号'] ?? '—' }}</td>
            <td v-if="previewHasSeq">{{ row['序号'] ?? '—' }}</td>
            <td v-if="previewHasNow">{{ row['现值'] ?? '—' }}</td>
            <td>{{ row['应带'] ?? '—' }}</td>
          </tr>
        </tbody>
      </table>
      <template v-else>
            <p v-if="probe" class="sub">按「只填空」没有可填的行；<b>如果勾选「强制覆盖」，会写入 {{ probe.total }} 行</b>（下面是要写入的样本，只看不写）。</p>
            <p v-else class="sub">没有可填的行。</p>
            <table v-if="probe" class="rows">
              <thead><tr><th>单号</th><th v-if="probeHasSeq">序号</th><th v-if="probeHasNow">现值</th><th>应带</th></tr></thead>
              <tbody>
                <tr v-for="(r, i) in probe.sample" :key="'p' + i">
                  <td>{{ r['单号'] }}</td><td v-if="probeHasSeq">{{ r['序号'] }}</td>
                  <td v-if="probeHasNow">{{ r['现值'] ? r['现值'] : '—' }}</td><td>{{ r['应带'] }}</td>
                </tr>
              </tbody>
            </table>
          </template>
    </div>

    <div v-if="result" class="block">
      <div class="block-head">
        <strong>已写入数据库</strong>
        <span class="sub">受影响 {{ result.affected ?? 0 }} 行</span>
      </div>
      <p class="sub">
        备份：<span class="path">{{ result.backupPath || '—' }}</span>
      </p>
      <template v-if="result.triggerResult">
        <p v-if="result.triggerResult.error" class="sub err">
          触发器创建失败：{{ result.triggerResult.error }}
        </p>
        <p v-else-if="result.triggerResult.skipped" class="sub">
          触发器未创建：目标表上已有写入该列的触发器
          <template v-if="result.triggerResult.conflict && result.triggerResult.conflict.length">
            （冲突 {{ result.triggerResult.conflict.join('、') }}）
          </template>
        </p>
        <p v-else-if="result.triggerResult.name" class="sub ok">触发器已创建：{{ result.triggerResult.name }}</p>
      </template>
      <p v-if="result.triggerResult?.skipped && result.triggerResult?.allowForce" class="sub">
        勾选「强制覆盖」可忽略此冲突并强制创建。
      </p>
      <p v-if="result.triggerResult?.conflictNote" class="sub">{{ result.triggerResult.conflictNote }}</p>
      <template v-if="result.sampleAfter && result.sampleAfter.length">
        <p class="sub">执行后抽样（前 {{ result.sampleAfter.length }} 行）：</p>
        <ul class="after">
          <li v-for="(s, i) in result.sampleAfter" :key="(s.docNo || '') + '#' + i">
            <span>{{ s.docNo ?? '' }}</span>
            <span class="filled">{{ s.filled ?? '' }}</span>
          </li>
        </ul>
      </template>
      <p class="hint">前台易助需关闭该单后重新查询才会显示新值。</p>
    </div>
  </section>
</template>

<style scoped>
.viewtabs {
  display: flex;
  gap: 6px;
  padding: 10px 0 2px;
}

.vt {
  font-family: inherit;
  font-size: var(--fs-sub);
  color: var(--ink-3);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 999px;
  padding: 6px 15px;
  cursor: pointer;
  transition: color 0.12s ease, background 0.12s ease, box-shadow 0.12s ease;
}

.vt:hover {
  color: var(--ink-2);
  border-color: var(--line);
}

.vt.on {
  color: #fff;
  background: var(--seal);
  box-shadow: 0 6px 14px rgba(168, 50, 45, 0.2);
}
.page {
  padding: 12px 0 26px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.flow {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 34px minmax(0, 1fr);
  align-items: stretch;
  gap: 0;
}

.flow-arrow {
  display: grid;
  place-items: center;
  color: var(--ink-3);
  font-size: var(--fs-card);
}

.card {
  padding: 14px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.step {
  font-size: var(--fs-section);
  font-weight: 600;
  letter-spacing: normal;
  margin-bottom: 4px;
}

.step b {
  color: var(--ink-3);
  margin-right: 6px;
}

.lbl {
  font-size: var(--fs-sub);
  color: var(--ink-2);
  margin-top: 8px;
}

select {
  width: 100%;
  font-family: inherit;
  font-size: var(--fs-body);
  color: var(--ink);
  background: var(--paper-2);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 7px 10px;
  outline: none;
}

select:focus {
  border-color: var(--seal);
}

select:disabled {
  background: var(--wash);
  color: var(--ink-3);
}

.sub {
  margin: 0;
  font-size: var(--fs-sub);
  color: var(--ink-3);
}

.clear-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}


.adv {
  padding: 10px 16px;
}

.adv-title {
  font-size: var(--fs-sub);
  color: var(--ink-3);
  letter-spacing: 1px;
  margin-bottom: 4px;
}

.adv-body {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
}

.chk {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-sub);
  color: var(--ink-2);
  cursor: pointer;
}

.chk input {
  accent-color: var(--seal);
}


.err {
  color: var(--seal);
}

.actionbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 14px;
  border-top: 1px solid var(--line);
}

.planbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-top: 1px solid var(--line-soft);
}
.plan-label {
  flex: none;
  font-size: var(--fs-xs);
  color: var(--ink-3);
  letter-spacing: 0.5px;
}
.plan-sel {
  width: 320px;
  padding: 6px 8px;
  font-size: var(--fs-xs);
  color: var(--ink-2);
  background: var(--paper-2);
  border: 1px solid var(--line);
  border-radius: var(--r-xs);
}
.planbar .sub {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.btns {
  display: flex;
  gap: 10px;
}

.block {
  padding: 12px 2px 6px;
  border-top: 1px solid var(--line-soft);
  margin-top: 10px;
}

.block-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.grid,
.rows {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: var(--fs-xs);
}

.grid th,
.grid td,
.rows th,
.rows td {
  text-align: left;
  padding: 6px 10px;
  border-bottom: 1px solid var(--line-soft);
  border-left: 1px solid var(--line-soft);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.grid th:first-child,
.grid td:first-child,
.rows th:first-child,
.rows td:first-child {
  border-left: 0;
  padding-left: 2px;
}

.grid th:last-child,
.grid td:last-child,
.rows th:last-child,
.rows td:last-child {
  padding-right: 2px;
}

.grid th,
.rows th {
  color: var(--ink-3);
  font-weight: 500;
  letter-spacing: .5px;
}

.grid tbody tr:nth-child(even),
.rows tbody tr:nth-child(even) {
  background: rgba(28, 27, 25, .022);
}




.path {
  color: var(--ink-2);
  word-break: break-all;
}

.after {
  margin: 6px 0 0;
  padding-left: 18px;
  font-size: var(--fs-xs);
  color: var(--ink-2);
}

.after .filled {
  margin-left: 10px;
  color: var(--seal-deep);
}

.hint {
  margin: 8px 0 0;
  font-size: var(--fs-kicker);
  color: var(--seal);
}
</style>
