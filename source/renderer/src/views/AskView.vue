<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useRouter } from 'vue-router'
import { api, type AskKbEntry, type AskResponse } from '../api/client'
import type { Meta, ColInfo } from '../api/crossfill'
import { errorMessage } from '../lib/error'
import { toast } from '../lib/toast'
import ImageZoom from '../components/ImageZoom.vue'

const q = ref('')
const inputEl = ref<HTMLInputElement | null>(null)
const loading = ref(false)
const res = ref<AskResponse | null>(null)
const err = ref('')
const route = useRoute()
const router = useRouter()

/** L1 取证：菜单路径以后端下发的 where 为准（来自易助菜单快照，程序代号可核对） */
const guideList = computed(() => {
  const w = res.value?.where
  const list = Array.isArray(w) && w.length ? w : ['系统设置 → 数据库连接（先确认连的是哪个账套）']
  return list.map((text) => {
    const m = /[（(]([A-Z0-9]{4,12})[)）]/.exec(text)
    const code = m ? m[1] : ''
    // 名称：取「→ 单据名（代号）」里的单据名，定位时当兜底
    const seg = text.split('→').pop() || text
    const name = (seg.split(/[（(]/)[0] || '').replace(/[:：].*$/, '').trim()
    return { text, code, name }
  })
})
const opening = ref(false)
const openUrl = ref('')
const shooting = ref(false)
const shotMsg = ref('')
const shotUrl = ref('')

async function shoot() {
  shooting.value = true
  shotMsg.value = ''
  try {
    const r = await api.uiCapture()
    if (r.ok && r.url) {
      shotUrl.value = r.url
      shotMsg.value = `已抓到「${r.title || '易助'}」 ${r.w}×${r.h}`
    } else {
      shotUrl.value = ''
      shotMsg.value = r.error || '没抓到，先把易助打开'
    }
  } catch (e) {
    shotMsg.value = errorMessage(e)
  } finally {
    shooting.value = false
  }
}

/** 甲：按程序代号在易助菜单里定位，截图并红框标出 */
const locating = ref(false)
const markCode = ref('')
const markUrl = ref('')
const markFull = ref('')
const markMsg = ref('')

async function openMenuDoc(code: string, name = '') {
  if (!code) return
  opening.value = true
  try {
    const r = await api.uiOpen(code, name)
    if (r && r.ok) {
      openUrl.value = r.url || ''
      toast('已经在易助里打开了', 'ok')
    } else {
      toast((r && r.error) || '打不开，可能没装易助或单据名对不上', 'warn')
    }
  } catch (e) {
    toast(errorMessage(e), 'err')
  } finally {
    opening.value = false
  }
}

async function markMenu(code: string, name = '') {
  locating.value = true
  markMsg.value = ''
  markCode.value = code
  try {
    const r = await api.uiLocate(code, name)
    if (r.ok && r.url) {
      markUrl.value = r.url || r.urlZoom || ''
      markFull.value = r.url || ''
      markMsg.value = `已在「${r.name || code}」上圈出来`
    } else {
      markUrl.value = ''
      markMsg.value = r.error || '没标出来，先把易助主界面打开'
    }
  } catch (e) {
    markMsg.value = errorMessage(e)
  } finally {
    locating.value = false
  }
}

/** 一句话带值：把「进货单 960 带 采购单 单号」解析成带值配置 */
interface XfPlan {
  doc: string
  docName: string
  tgt: string
  tgtName: string
  src: string
  srcName: string
  val: string
  valName: string
}
const plan = ref<XfPlan | null>(null)
const planErr = ref('')

function pickCol(cols: ColInfo[], want: string): ColInfo | null {
  const w = want.trim()
  if (!w) return null
  const byCode = cols.find((c) => c.col.slice(-3) === w)
  if (byCode) return byCode
  return cols.find((c) => (c.desc || '').includes(w)) || cols.find((c) => c.col.toUpperCase() === w.toUpperCase()) || null
}

function pickDoc(meta: Meta, name: string) {
  const n = name.replace(/[的单据表\s]/g, '')
  return meta.docs.find((d) => d.name.replace(/\s/g, '').startsWith(n)) || meta.docs.find((d) => d.name.includes(n)) || null
}

async function tryXfill(word: string): Promise<boolean> {
  const text = word.replace(/\s/g, '')
  const at = text.indexOf('带')
  if (at <= 2) return false
  const left = text.slice(0, at)
  const right = text.slice(at + 1)
  if (!left || !right) return false
  const lm = left.match(/^(.+?)(\d{2,3}|[\u4e00-\u9fa5]{2,6})$/)
  const rm = right.match(/^(.+?)(单号|编号|数量|单价|名称|金额|日期|批号|规格)$/)
  if (!lm || !rm) return false
  const [, a, colWant] = lm
  const [, b, fieldWant] = rm
  planErr.value = ''
  try {
    const meta = await api.meta<Meta>()
    const findDoc = (n: string) => {
      const hit = meta.docs.filter((d) => d.name.includes(n))
      if (!hit.length) return null
      return hit.find((d) => d.name.includes('头档')) || hit[0]
    }
    const doc = findDoc(a)
    const src = findDoc(b)
    if (!doc || !src) {
      planErr.value = `没认出「${!doc ? a : b}」是哪张单据，写全名试试（如「进货单」「采购单」）`
      return true
    }
    const tgt = pickCol(meta.tgtAllCols[doc.id] || [], colWant)
    const val = pickCol(meta.srcAllCols[src.id] || [], fieldWant)
    if (!tgt) {
      planErr.value = `「${doc.name}」里没找到「${colWant}」这一列`
      return true
    }
    if (!val) {
      planErr.value = `「${src.name}」里没找到「${fieldWant}」这个字段`
      return true
    }
    plan.value = {
      doc: doc.id, docName: doc.name, tgt: tgt.col, tgtName: tgt.desc || tgt.col,
      src: src.id, srcName: src.name, val: val.col, valName: val.desc || val.col,
    }
    res.value = null
    return true
  } catch (e) {
    planErr.value = errorMessage(e)
    return true
  }
}
function goXfill() {
  if (!plan.value) return
  const p = plan.value
  void router.push({ path: '/run', query: { doc: p.doc, tgt: p.tgt, src: p.src, val: p.val } })
}

// 示例问题：优先用知识库里**真有答案**的题，每次随机抽 3 条
// 兜底池只放已经实现的只读诊断，点了必定有答案（"明细单价是 0 会怎样"这种没实现的不能再进去）
const FALLBACK_SAMPLES = [
  '采购底稿无法抛转是什么问题',
  '进货单审核不了怎么办',
  '还有哪些单据卡在未审核',
]
function shuffle<T>(arr: T[]): T[] {
  const a = arr.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = a[i]; a[i] = a[j]; a[j] = tmp
  }
  return a
}

const samples = ref<{ label: string; text: string }[]>([])
const phText = ref('比如：采购底稿无法抛转是什么问题')

/** 题库答案里去掉「A、」这种选项前缀，直接给内容 */
const stripPrefix = (s: string) => s.replace(/^[A-D]、\s*/, '').trim()
const expanded = ref(0)
/** 答案统一按条目列：字号、字重全部一致，不再区分"大答案 / 小答案" */
async function pickSamples() {
  const take = <T,>(arr: T[], n: number) => {
    const pool = [...arr]
    const out: T[] = []
    while (out.length < n && pool.length) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0])
    return out
  }
  try {
    const r = await api.kbQuestions(10)
    const items = (r.items || []).filter((i) => i.question)
    if (items.length) {
      samples.value = take(shuffle(items), 3).map((i) => ({ label: i.short || i.question, text: i.question }))
      if (samples.value.length) phText.value = samples.value[0].text
      return
    }
  } catch {
    /* 知识库读不到就退回静态池 */
  }
  samples.value = take(shuffle(FALLBACK_SAMPLES), 3).map((s) => ({ label: s, text: s }))
  if (samples.value.length) phText.value = samples.value[0].text
}

const ctx = ref<{ doc?: string; label?: string }>({})

/** 点「也可能是」的候选：能找到对应根因就直接换卡，找不到再退回普通提问 */
async function missed(text: string) {
  const hit = (res.value?.also || []).find((x: any) => x.ask === text)
  if (hit?.id) {
    err.value = ''
    try {
      const r = await fetch('/api/root?id=' + encodeURIComponent(hit.id))
      const j = await r.json()
      if (j && j.ok !== false && j.title) {
        res.value = j as any
        return
      }
    } catch (e) {
      /* 落到普通提问 */
    }
  }
  await submit(text)
}

async function submit(text?: string) {
  const word = (text ?? q.value).trim()
  if (!word) return
  q.value = word
  plan.value = null
  loading.value = true
  err.value = ''
  if (await tryXfill(word)) {
    loading.value = false
    return
  }
  try {
    res.value = await api.ask(word, ctx.value)
  if (res.value?.field?.doc) ctx.value = { doc: res.value.field.doc, label: res.value.field.label || '' }
  else if (res.value?.menu?.name) ctx.value = { doc: res.value.menu.name, label: '' }
    await nextTick()
    inputEl.value?.focus()
  } catch (e) {
    err.value = errorMessage(e)
    res.value = null
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void pickSamples()
  const pre = String(route.query.q || '').trim()
  if (pre) void submit(pre)
})

function pickOption(o: string) {
  const f = res.value?.field
  if (f && f.doc) {
    if (f.label) return void submit(f.doc + '的' + f.label + '在哪填')
    return void submit(f.doc + '的' + o + '在哪填')
  }
  return void submit(o)
}

function shownSteps(r: AskResponse | null): string[] {
  const steps = (r?.steps || []) as string[]
  if (r?.menu?.full) return steps.filter((s) => !s.startsWith('菜单：'))
  return steps
}

function goPage(path?: string) {
  if (path) router.push(path)
}

function reset() {
  res.value = null
  err.value = ''
  q.value = ''
  void pickSamples()
  void nextTick(() => inputEl.value?.focus())
}
</script>

<template>
  <div class="ask" :class="{ compact: !!res }">
    <div class="inner">
      <div v-if="!res" class="hero">
        <h1>问就行了，我什么都会</h1>
        <p class="sub">用你自己的话说，比如「采购底稿抛不出去」「进货单审核不了」</p>
      </div>

      <div class="askbox">
        <div class="askrow">
          <input
            ref="inputEl"
            v-model="q"
            :placeholder="phText"
            @keydown.enter="submit()"
          />
          <button class="send" :disabled="loading" @click="submit()">
            {{ loading ? '查询中…' : '诊断' }}
          </button>
        </div>

      </div>

      <div v-if="!res" class="chips">
        <button v-for="s in samples" :key="s.text" class="chip" @click="submit(s.text)">{{ s.label }}</button>
      </div>

      <div v-if="plan" class="card plan">
        <h3>已解析出带值配置</h3>
        <p class="strong">目标 {{ plan.docName }} · {{ plan.tgtName }} ← 来源 {{ plan.srcName }} · {{ plan.valName }}</p>
        <p class="pmeta">{{ plan.doc }}.{{ plan.tgt }} ← {{ plan.src }}.{{ plan.val }}</p>
        <div class="prow">
          <button class="send" @click="goXfill">去带值页（已预填）</button>
          <button class="again" @click="plan = null">换个说法</button>
        </div>
      </div>
      <p v-if="planErr" class="err">{{ planErr }}</p>
      <p v-if="err" class="err">{{ err }}</p>

      <div v-if="res" class="result">
        <p class="meta">
          <span v-if="res.kind !== 'kb' && res.intent !== 'unknown'">只读检查 · 用时 {{ (res.elapsedMs ?? 0) >= 1000 ? ((res.elapsedMs ?? 0) / 1000).toFixed(1) + ' 秒' : (res.elapsedMs ?? 0) + ' 毫秒' }}</span>
          <button class="again" @click="reset">再问一个</button>
        </p>

        <div v-if="res.kind !== 'kb' && res.kind !== 'clarify'" class="card">
          <h3>{{ res.title }}</h3>
          <div class="nextlist summ">
            <div
              v-for="(p, pi) in String(res.summary || '').split(/\n{2,}/).filter(Boolean)"
              :key="pi"
              class="nextbox sumbox"
            >
              <span class="ntext">{{ p }}</span>
            </div>
          </div>
        </div>

        <div v-if="res.kind === 'kb' && res.entries?.length" class="kblist">
          <p class="kbhint">按可能性排的，第一条已展开：</p>
          <div
            v-for="(e, i) in res.entries"
            :key="i"
            class="kbrow"
            :class="{ on: expanded === i }"
          >
            <div class="kbhead" @click="expanded = expanded === i ? -1 : i">
              <span class="kbi">{{ i + 1 }}</span>
              <div class="kbmain">
                <p class="kbt">{{ e.title || e.question }}</p>
                <p v-if="expanded !== i" class="kbs">{{ e.summary }}</p>
              </div>
              <span v-if="e.doc" class="kbdoc">{{ e.doc }}</span>
              <span class="kbchev">{{ expanded === i ? '收起' : '展开' }}</span>
            </div>
            <div v-if="expanded === i" class="kbbody">
              <ul class="kansBig">
                <li v-for="(a, j) in e.answer" :key="j">{{ stripPrefix(a) }}</li>
              </ul>
              <p v-if="e.alt?.length" class="kalt">
                <span class="kalt-t">其他记录</span>
                <span v-for="(x, j) in e.alt" :key="j" class="kalt-i">{{ x }}</span>
              </p>
              <div class="kbacts">
                <button class="btn sm" @click="markMenu(e.docCode || '', e.doc || '')">在易助里标出来</button>
                <button v-if="e.docCode" class="btn sm ghost" @click="openMenuDoc(e.docCode || '', e.doc || '')">打开这张单</button>
                <span v-if="e.note" class="ktag">{{ e.note }}</span>
              </div>
              <div v-if="expanded === i && openUrl" class="markshot">
                <ImageZoom :src="openUrl" alt="已在易助里打开" />
              </div>
            </div>
          </div>
        </div>

        <div v-if="res.checks.length" class="card chklist">
          <h4>原因 · 按优先级</h4>
          <div v-for="(c, i) in res.checks" :key="i" class="item" :class="'lv-' + c.level">
            <span class="no">{{ i + 1 }}</span>
            <div class="body">
              <p class="t">{{ c.title }}</p>
              <p class="d">{{ c.detail }}</p>
              <p v-if="c.rows.length" class="rows">{{ c.rows.join(' · ') }}</p>
            </div>
          </div>
        </div>

        <div v-if="res.kind === 'intro'" class="card">
          <h4>{{ res.intent === 'intro' ? '这是什么 / 怎么用' : '照着做' }}</h4>
          <p v-if="res.menu?.full" class="strong">{{ res.menu.full }}</p>
          <p
            v-for="(s, i) in shownSteps(res)"
            :key="i"
            class="step"
          >{{ i + 1 }}. {{ s }}</p>
          <div class="shotbar">
            <button class="btn ghost small" type="button" @click="goPage(res.path)">{{ res.actionLabel || '去这个页面' }}</button>
          </div>
        </div>

        <div v-if="res.kind === 'open'" class="card">
          <h4>已经帮你打开</h4>
          <p class="strong">{{ res.menu?.full }}</p>
          <ImageZoom v-if="res.url" class="shotbox" :src="res.url" alt="已打开的单据" />
          <p v-if="res.note" class="sub">{{ res.note }}</p>
          <p v-if="res.others?.length" class="sub">也可能是：{{ res.others.join('；') }}</p>
        </div>

        <div v-if="res.kind === 'clarify'" class="card">
          <h4>
            {{ res.field?.doc && !res.field?.label ? '「' + res.field.doc + '」的哪个字段？' : '是哪张单？' }}
          </h4>
          <p class="sub">
            {{
              res.field?.doc && !res.field?.label
                ? '点一个，我直接打开这张单并把那个位置圈出来。'
                : '点一张单，我打开它并圈给你看；也可以直接说「XX单的XX在哪填」。'
            }}
          </p>
          <div class="opts">
            <button v-for="o in res.options || []" :key="o" class="chip" type="button" @click="pickOption(o)">{{ o }}</button>
          </div>
        </div>

        <div v-if="res.kind === 'menu'" class="card">
          <h4>在哪儿打开</h4>
          <p class="strong">{{ res.menu?.full }}</p>
          <ImageZoom v-if="res.url" class="shotbox" :src="res.url" alt="菜单位置（已圈出）" />
          <p v-if="res.others?.length" class="sub">也可能是：{{ res.others.join('；') }}</p>
        </div>

        <div v-if="res.kind === 'guide'" class="card">
          <h4>照着做</h4>
          <p v-for="(s, i) in res.steps || []" :key="i" class="step">{{ i + 1 }}. {{ s }}</p>
          <div class="shotbar">
            <button class="btn ghost small" type="button" @click="goPage(res.path)">{{ res.actionLabel || '去这个页面' }}</button>
          </div>
        </div>

        <div v-if="res.kind === 'field'" class="card">
          <h4>在这一步填</h4>
          <p class="strong">{{ res.field?.menu }}</p>
          <div v-if="res.url" class="shotbar">
            <ImageZoom class="shotbox" :src="res.url" alt="字段位置（已圈出）" />
          </div>
          <p v-if="res.note" class="sub">{{ res.note }}</p>
        </div>

        <div v-if="res.kind !== 'kb' && res.kind !== 'field' && res.kind !== 'menu' && res.kind !== 'guide' && res.kind !== 'open' && res.kind !== 'clarify' && res.kind !== 'intro' && res.intent !== 'unknown'" class="card">
          <h4>在哪儿看</h4>
          <ul class="whereList">
            <li v-for="(g, i) in guideList" :key="i">
              <span>{{ g.text }}</span>
              <button v-if="g.code || g.name" class="btn ghost small" type="button" :disabled="locating" @click="markMenu(g.code, g.name)">
                在易助里标出来
              </button>
              <button v-if="i === 0" class="btn ghost small" type="button" :disabled="shooting" @click="shoot">
                {{ shooting ? '截图...' : '截一张易助当前界面' }}
              </button>
            </li>
          </ul>
          <div v-if="shotMsg" class="sub" style="margin-top:6px">{{ shotMsg }}</div>
          <div v-if="markMsg" class="sub" style="margin-top: 6px">{{ markMsg }}（{{ markCode }}）</div>
          <ImageZoom v-if="markUrl" class="shotbox" :src="markUrl" alt="易助菜单位置（放大）" />
          <a v-if="markFull" class="sub" :href="markFull" target="_blank" rel="noreferrer" style="display: inline-block; margin-top: 4px">
            看整屏截图
          </a>
          <ImageZoom v-if="shotUrl" class="shotbox" :src="shotUrl" alt="易助当前界面截图" />
        </div>

        <div v-if="res.kind !== 'kb' && res.kbEntries?.length" class="card">
          <h4>知识库里也有一条</h4>
          <div v-for="(e, i) in res.kbEntries" :key="i" class="kbmini">
            <ul class="kansBig">
              <li v-for="(a, j) in e.answer" :key="j">{{ stripPrefix(a) }}</li>
            </ul>
            <p v-if="e.note" class="ksrc"><span class="ktag">{{ e.note }}</span></p>
          </div>
        </div>

        <div v-if="res.abilities?.length" class="card">
          <h4>我现在能帮你这些</h4>
          <ul class="ablist">
            <li v-for="a in res.abilities" :key="a.label">
              <span class="abl">{{ a.label }}</span>
              <button class="chip sm" type="button" @click="submit(a.example)">{{ a.example }}</button>
            </li>
          </ul>
        </div>

        <div v-if="res.suggestions?.length && !res.abilities?.length" class="card">
          <h4>也可能是这些原因</h4>
          <div class="chips">
            <button v-for="s in res.suggestions" :key="s" class="chip" @click="missed(s)">{{ s }}</button>
          </div>
        </div>

        <div v-if="res.next.length" class="card">
          <h4>下一步</h4>
          <div class="nextlist">
            <div v-for="(n, i) in res.next" :key="i" class="nextbox">
              <span class="nnum">{{ i + 1 }}</span><span class="ntext">{{ n }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.kblist {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.kbhint {
  margin: 0;
  font-size: 12px;
  color: var(--ink-3);
}
.kbrow {
  background: var(--paper-2);
  border: 1px solid var(--line-soft);
  border-radius: var(--r-sm);
  overflow: hidden;
}
.kbrow.on {
  border-color: var(--seal-line);
  box-shadow: 0 2px 10px rgba(168, 50, 45, 0.06);
}
.kbhead {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 11px 13px;
  cursor: pointer;
}
.kbhead:hover {
  background: var(--paper-3);
}
.kbi {
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--seal-soft);
  color: var(--seal);
  font-size: 11px;
  font-weight: 700;
  line-height: 18px;
  text-align: center;
  margin-top: 2px;
}
.kbmain {
  flex: 1;
  min-width: 0;
}
.kbt {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--ink);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.kbs {
  margin: 3px 0 0;
  font-size: 12.5px;
  color: var(--ink-3);
  line-height: 1.6;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.kbdoc {
  flex: none;
  font-size: 11px;
  color: var(--seal);
  background: var(--seal-soft);
  border-radius: 999px;
  padding: 2px 8px;
  margin-top: 1px;
}
.kbchev {
  flex: none;
  font-size: 11.5px;
  color: var(--ink-3);
  margin-top: 3px;
}
.kbbody {
  border-top: 1px dashed var(--line-soft);
  padding: 11px 13px 13px;
}
.kbacts {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 10px;
}

.kalt {
  margin: 6px 0 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: baseline;
}
.kalt-t {
  font-size: 11.5px;
  color: var(--ink-3);
}
.kalt-i {
  font-size: 12px;
  color: var(--ink-3);
  background: var(--paper-3);
  border: 1px solid var(--line-soft);
  border-radius: var(--r-xs);
  padding: 2px 8px;
}

.opts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  max-width: 100%;
}
.ablist {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ablist li {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.abl {
  flex: none;
  min-width: 128px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-2);
}
.chip.sm {
  font-size: 12.5px;
  padding: 4px 10px;
}

  .plan h3 { margin: 0 0 8px; font-size: 15px; color: var(--seal); }
  .plan .pmeta { margin: 0 0 10px; font-size: 12px; color: var(--ink-3); font-family: Consolas, monospace; }
  .plan .prow { display: flex; align-items: center; gap: 10px; }
.whereList {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.85;
  color: var(--ink-2);
}
.whereList li {
  margin: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}
.whereList li > span {
  flex: 1;
  min-width: 0;
}
.whereList li > button {
  flex: none;
}
.where {
  margin: 4px 0 10px;
  font-size: 13px;
  line-height: 1.8;
  color: var(--ink-2);
}
.shotbar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.btn.small {
  padding: 5px 12px;
  font-size: 12.5px;
}
.shot {
  display: block;
  max-width: 100%;
  max-height: 420px;
  width: auto;
  margin: 0 auto;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  box-shadow: 0 2px 10px rgba(28, 27, 25, 0.06);
}
.ask {
  flex: 1;
  min-height: 100%;
  overflow-y: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px 24px 28px;
}
.ask.compact {
  align-items: flex-start;
  justify-content: flex-start;
}
.inner {
  width: min(760px, 94vw);
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 14px;
}
.compact .inner {
  margin: 0 auto;
}
.hero {
  text-align: center;
  margin-bottom: 4px;
}
.kick {
  font-size: var(--fs-kicker);
  letter-spacing: 2px;
  color: var(--seal);
  font-weight: 700;
}
.hero h1 {
  margin: 8px 0 6px;
  font-size: 30px;
  font-weight: 800;
  color: var(--ink);
}
.sub {
  margin: 0;
  font-size: var(--fs-sub);
  color: var(--ink-3);
}
.askbox {
  background: var(--paper-2);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 12px 14px 10px;
  box-shadow: var(--shadow-pop);
}
.compact .askbox {
  box-shadow: none;
  padding: 9px 12px 8px;
}
.askrow {
  display: flex;
  gap: 10px;
  align-items: center;
}
.askrow input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  font-size: 15px;
  color: var(--ink);
  outline: none;
  padding: 4px 2px;
}
.send {
  border: 0;
  background: var(--seal);
  color: #fff;
  font-weight: 700;
  font-size: var(--fs-sub);
  padding: 8px 16px;
  border-radius: 7px;
  cursor: pointer;
}
.send:disabled {
  opacity: 0.6;
  cursor: default;
}
.hint {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--line-soft);
  font-size: var(--fs-xs);
  color: var(--ink-3);
  display: flex;
  align-items: center;
  gap: 6px;
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ok);
  display: inline-block;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: center;
}
.compact .chips {
  justify-content: flex-start;
}
.chip {
  white-space: nowrap;
  border: 1px solid var(--line);
  background: var(--paper-2);
  color: var(--ink-2);
  border-radius: 999px;
  padding: 6px 14px;
  font-size: var(--fs-xs);
  cursor: pointer;
}
.chip:hover {
  border-color: var(--seal);
  color: var(--seal);
}
.err {
  margin: 0;
  color: var(--err);
  font-size: var(--fs-sub);
  text-align: center;
}
.result {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.meta {
  margin: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: var(--fs-xs);
  color: var(--ink-3);
}
.nextbox.sumbox {
  background: #fff;
  border-left-color: var(--seal, #a8322d);
  font-size: var(--fs, 14px);
  font-weight: 500;
}
.nextbox.sumbox .ntext { font-weight: 500; }
.summ { margin-top: 2px; }

.kbrow, .chk {
  background: #fff !important;
  border: 1px solid var(--line-soft, #e8e0cf) !important;
  border-left: 3px solid var(--seal, #a8322d) !important;
  border-radius: 8px !important;
  margin-bottom: 8px;
}
.kbrow:last-child, .chk:last-child { margin-bottom: 0; }
.kblist, .chklist { background: transparent !important; border: none !important; box-shadow: none !important; }
.chk { padding: 10px 12px; }

.nextlist { display: flex; flex-direction: column; gap: 8px; }
.nextbox {
  display: flex; gap: 10px; align-items: flex-start;
  padding: 10px 12px;
  background: var(--paper-2, #faf7f0);
  border: 1px solid var(--line-soft, #e8e0cf);
  border-left: 3px solid var(--seal, #a8322d);
  border-radius: 8px;
  font-size: var(--fs-sm, 13.5px);
  line-height: 1.75;
}
.nextbox .nnum {
  flex: none; width: 18px; height: 18px; margin-top: 1px;
  border-radius: 50%; background: var(--seal, #a8322d); color: #fff;
  font-size: 11px; line-height: 18px; text-align: center; font-weight: 600;
}
.nextbox .ntext { flex: 1; color: var(--ink, #1c1b19); }

.strong.multiline { white-space: pre-wrap; line-height: 1.85; }
.strong.multiline b { color: var(--seal); font-weight: 600; }

.again {
  border: 0;
  background: transparent;
  color: var(--seal);
  font-size: var(--fs-xs);
  cursor: pointer;
  text-decoration: underline;
}
.card {
  background: var(--paper-2);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 14px 16px;
}
.card h3 {
  margin: 0 0 8px;
  font-size: var(--fs-kicker);
  letter-spacing: 1px;
  color: var(--seal);
}
.card h4 {
  margin: 0 0 10px;
  font-size: var(--fs-kicker);
  letter-spacing: 1px;
  color: var(--seal);
}
.strong {
  margin: 0;
  font-size: var(--fs-section);
  font-weight: 600;
  color: var(--ink-1);
  line-height: 1.6;
}
.item {
  display: flex;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--line-soft);
}
.item:first-of-type {
  border-top: 0;
  padding-top: 0;
}
.no {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--seal-wash);
  color: var(--seal);
  font-size: 11px;
  font-weight: 700;
  display: grid;
  place-items: center;
  flex: none;
  margin-top: 2px;
}
.item.lv-ok .no {
  background: var(--ok-wash);
  color: var(--ok);
}
.t {
  margin: 0 0 4px;
  font-size: var(--fs-body);
  font-weight: 700;
  color: var(--ink);
}
.d {
  margin: 0;
  font-size: var(--fs-sub);
  color: var(--ink-2);
  line-height: 1.7;
}
.rows {
  margin: 6px 0 0;
  font-size: var(--fs-xs);
  color: var(--ink-3);
  word-break: break-all;
}
.step {
  margin: 0 0 4px;
  font-size: var(--fs-sub);
  color: var(--ink-2);
}
.kbList {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
/** 题库答案：一律按条目列，字号字重统一 */
.kbQ {
  margin: 0 0 8px;
  font-size: var(--fs-section);
  font-weight: 600;
  color: var(--ink-1);
  line-height: 1.5;
}
.kansBig {
  margin: 0 0 6px;
  padding-left: 20px;
  font-size: var(--fs-body);
  color: var(--ink-1);
  line-height: 1.85;
}
.ktag {
  display: inline-block;
  margin-right: 6px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(28, 27, 25, 0.06);
  font-size: 11px;
  color: var(--ink-3);
}
.ksrc {
  margin: 0;
  font-size: var(--fs-xs);
  color: var(--ink-4);
  line-height: 1.6;
}

/* 再问一个：加大、做成按钮感 */
.again { font-size: 13px !important; padding: 5px 12px !important; border: 1px solid var(--line);
  border-radius: 8px; background: #fff; color: var(--seal); font-weight: 600; }
.again:hover { background: #faf6ee; }

/* 「截一张易助当前界面」与「在易助里标出来」并排，不许换行 */
.shotbar { display: flex !important; flex-wrap: nowrap !important; align-items: center;
  justify-content: space-between; gap: 10px; }
.shotbar .btn { white-space: nowrap; font-size: 12.5px; padding: 5px 10px; flex: 0 0 auto; }
.shotbar > * { flex: 0 0 auto; }

/* 「在哪儿看」每一行：文字占满，按钮固定宽，整行不换行 */
.whereList li { display: flex; align-items: center; gap: 8px; flex-wrap: nowrap; }
.whereList li > span:first-child { flex: 1 1 auto; min-width: 0; }
.whereList li .btn { flex: 0 0 auto; white-space: nowrap; font-size: 12.5px; padding: 5px 10px; }
</style>
