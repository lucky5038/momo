<script setup lang="ts">
/** 安装（02）：先把「点一下就能装」做出来。
 *  1) 探测安装包 ISO（可配置）
 *  2) 挂载 ISO，直接启动易助安装程序（主界面 / 服务端 / 客户端）
 *  3) 装完引导去做联机测试（复用系统设置里那套连库测试）
 *  自动化的下限：这一步只负责"帮客户把安装程序端到面前"，不代装、不改系统。 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { api, type InstallCopyStatus, type InstallStatus } from '../api/client'
import { errorMessage } from '../lib/error'
import { toast } from '../lib/toast'

const router = useRouter()

const st = ref<InstallStatus | null>(null)
const loading = ref(false)
const busy = ref<'' | 'mount' | 'unmount' | 'launch' | 'wizard'>('')
const statusText = ref('')
const statusKind = ref<'ok' | 'err' | 'warn' | ''>('')
let statusTimer = 0

/** 快速复制：服务器上打好补丁的 TPA 目录 → 本机 */
const copyFrom = ref('')
const copyTo = ref('D:\\TPA')
/** 客户机模式：把数据库指到服务器上（客户机不装库） */
const copyServer = ref('')
const copyDb = ref('TPASYS')
const copyIsClient = ref(true)
const copy = ref<InstallCopyStatus | null>(null)
let copyTimer = 0

function setStatus(text: string, kind: 'ok' | 'err' | 'warn' = 'ok') {
  statusText.value = text
  statusKind.value = kind
  window.clearTimeout(statusTimer)
  statusTimer = window.setTimeout(() => {
    statusText.value = ''
    statusKind.value = ''
  }, 6000)
}

const isoReady = computed(() => Boolean(st.value?.isoExists))
const mountedOk = computed(() => Boolean(st.value?.attached && st.value?.drive))
const tpaInstalled = computed(() => Boolean(st.value?.tpaDir))
const sqlReady = computed(() => (st.value?.sqlServices ?? []).some((s) => s.status === 'Running'))
const sqlAny = computed(() => (st.value?.sqlServices ?? []).length > 0)

async function loadStatus(silent = false) {
  if (!silent) loading.value = true
  try {
    st.value = await api.installStatus()
  } catch (e) {
    setStatus(errorMessage(e), 'err')
  } finally {
    loading.value = false
  }
}

async function onMount() {
  if (busy.value) return
  busy.value = 'mount'
  try {
    const r = await api.installMount(st.value?.iso)
    setStatus(`安装包已挂载到 ${r.drive}`, 'ok')
    await loadStatus(true)
  } catch (e) {
    setStatus(errorMessage(e), 'err')
  } finally {
    busy.value = ''
  }
}

async function onUnmount() {
  if (busy.value) return
  busy.value = 'unmount'
  try {
    await api.installUnmount(st.value?.iso)
    setStatus('安装包已卸载', 'ok')
    await loadStatus(true)
  } catch (e) {
    setStatus(errorMessage(e), 'err')
  } finally {
    busy.value = ''
  }
}

async function onLaunch(target: 'menu' | 'server' | 'client') {
  if (busy.value) return
  busy.value = 'launch'
  try {
    const r = await api.installLaunch(target, st.value?.iso)
    setStatus(`已启动：${r.exe}（安装程序需要管理员权限时，Windows 会弹确认框）`, 'ok')
  } catch (e) {
    setStatus(errorMessage(e), 'err')
  } finally {
    busy.value = ''
  }
}

function gotoTestConn() {
  toast('这是我们自己的连接测试，用来核对账号密码能不能通', 'ok')
  void router.push('/settings')
}

/** 易助自带的「联机向导」，不是我们软件的连接测试 */
async function onLaunchWizard() {
  if (busy.value) return
  busy.value = 'wizard'
  try {
    const r = await api.installLaunchTpa('connect')
    setStatus(`已打开易助联机向导（${r.exe}）：填服务器地址 + 数据库账号密码，测试通过再往下走`, 'ok')
  } catch (e) {
    setStatus(errorMessage(e), 'err')
  } finally {
    busy.value = ''
  }
}

/** 快速复制：拷服务器的 TPA 目录过来，免安装免补丁 */
async function onCopyStart() {
  if (!copyFrom.value.trim()) {
    setStatus('先填服务器上的 TPA 目录，例如 \\\\服务器名\\D$\\TPA', 'warn')
    return
  }
  try {
    if (copyIsClient.value && !copyServer.value.trim()) {
      setStatus('客户机要填服务器的地址或机器名，否则连不上库', 'warn')
      return
    }
    await api.installCopyStart(copyFrom.value.trim(), copyTo.value.trim() || 'D:\\TPA', {
      server: copyIsClient.value ? copyServer.value.trim() : '',
      db: copyIsClient.value ? copyDb.value.trim() : '',
    })
    setStatus('开始复制，可以放着不管，完成后会提示', 'ok')
    void pollCopy()
  } catch (e) {
    setStatus(errorMessage(e), 'err')
  }
}

async function onOpenFolder(dir: string) {
  try {
    await api.installOpenFolder(dir)
  } catch (e) {
    setStatus(errorMessage(e), 'err')
  }
}

async function onLaunchTpaAt(dir: string) {
  if (busy.value) return
  busy.value = 'wizard'
  try {
    await api.installLaunchTpa('main', dir)
    setStatus('已启动 ' + dir + ' 里的易助', 'ok')
  } catch (e) {
    setStatus(errorMessage(e), 'err')
  } finally {
    busy.value = ''
  }
}

async function onCopyCancel() {
  try {
    await api.installCopyCancel()
    await refreshCopy()
  } catch (e) {
    setStatus(errorMessage(e), 'err')
  }
}

async function refreshCopy() {
  try {
    const s = await api.installCopyStatus()
    copy.value = s
    if (s.done && s.code != null) {
      window.clearTimeout(copyTimer)
      if (s.ok) {
        setStatus('复制完成：目标机器的易助不用再装、也不用打补丁', 'ok')
        await loadStatus(true)
      } else {
        setStatus(s.summary || '复制失败，看日志', 'err')
      }
    }
  } catch {
    /* 轮询失败不打扰用户 */
  }
}

async function pollCopy() {
  window.clearTimeout(copyTimer)
  await refreshCopy()
  if (copy.value?.running) {
    copyTimer = window.setTimeout(() => void pollCopy(), 1500)
  }
}

const copyElapsed = computed(() => {
  const ms = copy.value?.elapsedMs ?? 0
  const s = Math.floor(ms / 1000)
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`
})

onMounted(() => {
  void loadStatus()
  void pollCopy()
})

onUnmounted(() => {
  window.clearTimeout(statusTimer)
  window.clearTimeout(copyTimer)
})
</script>

<template>
  <section class="wrap">
    <header class="head">
      <div>
        <h2>易助安装</h2>
        <p class="desc">把安装包挂起来、把安装程序端到面前；装完顺手做联机测试。</p>
      </div>
      <button class="btn ghost" :disabled="loading" @click="loadStatus()">
        {{ loading ? '检测中…' : '重新检测' }}
      </button>
    </header>

    <p v-if="statusText" class="status" :class="statusKind">{{ statusText }}</p>

    <div class="card">
      <div class="cardHead">
        <span class="kicker">01 安装包</span>
        <span class="tags">
          <span class="tag" :class="isoReady ? 'ok' : 'err'">{{ isoReady ? '已找到' : '未找到' }}</span>
          <span v-if="st?.attached" class="tag ok">已挂载 {{ st.drive }}</span>
        </span>
      </div>
      <p class="path" :title="st?.iso">{{ st?.iso || '（没有配置安装包路径）' }}</p>
      <p class="hint">
        <template v-if="isoReady">
          {{ st?.isoSizeMB }} MB · 默认在「下载\YZ安装」，也可以放到软件的 install 目录
        </template>
        <template v-else>
          没找到安装包 ISO。把它放到 <code>D:\下载\YZ安装\TPA_9.0_Setup.iso</code>
          或软件的 <code>install\TPA_9.0_Setup.iso</code>，也可以用环境变量 <code>NB_TPA_ISO</code> 指定。
        </template>
      </p>
      <div class="acts">
        <button class="btn" :disabled="!isoReady || !!busy" @click="onMount">
          {{ busy === 'mount' ? '挂载中…' : st?.attached ? '重新挂载' : '挂载安装包' }}
        </button>
        <button class="btn ghost" :disabled="!mountedOk || !!busy" @click="onUnmount">
          {{ busy === 'unmount' ? '卸载中…' : '卸载安装包' }}
        </button>
      </div>
    </div>

    <div class="card">
      <div class="cardHead">
        <span class="kicker">02 开始装</span>
        <span class="tags">
          <span class="tag" :class="mountedOk ? 'ok' : 'err'">{{ mountedOk ? '可以装了' : '先挂载安装包' }}</span>
        </span>
      </div>
      <p class="hint">
        服务器装「服务端」，客户机装「客户端」；给客户机装的时候也可以直接拷服务器的 TPA 目录（不用打补丁）。
      </p>
      <div class="acts">
        <button class="btn" :disabled="!mountedOk || !!busy" @click="onLaunch('menu')">
          {{ busy === 'launch' ? '启动中…' : '打开安装程序' }}
        </button>
        <button class="btn ghost" :disabled="!mountedOk || !st?.hasServer || !!busy" @click="onLaunch('server')">
          只装服务端
        </button>
        <button class="btn ghost" :disabled="!mountedOk || !st?.hasClient || !!busy" @click="onLaunch('client')">
          只装客户端
        </button>
      </div>
      <p class="hint dim">安装程序会自己弹 UAC，需要管理员权限。</p>
    </div>

    <div class="card">
      <div class="cardHead">
        <span class="kicker">03 快速复制（客户机最省事）</span>
        <span class="tags">
          <span v-if="copy?.running" class="tag warn">复制中 {{ copyElapsed }}</span>
          <span v-else-if="copy?.done && copy?.ok" class="tag ok">复制完成</span>
          <span v-else-if="copy?.done && copy?.code != null" class="tag err">复制失败</span>
          <span v-else class="tag">免安装 · 免补丁</span>
        </span>
      </div>
      <p class="hint">
        <strong>只有服务端才装数据库，客户机不装库。</strong>所以客户机不是简单拷过来就行：文件拷过来之后，
        还要把「连哪台服务器上的库」写进去。这里会自动帮你改好配置文件，你只需要填服务器地址。
      </p>
      <label class="check">
        <input v-model="copyIsClient" type="checkbox" :disabled="copy?.running" />
        <span>这是客户机（数据库在服务器上，本机不装库）</span>
      </label>
      <div class="fields">
        <label class="field">
          <span>服务器上的 TPA 目录</span>
          <input v-model="copyFrom" placeholder="\\服务器名\D$\TPA" :disabled="copy?.running" />
        </label>
        <label class="field">
          <span>复制到本机</span>
          <input v-model="copyTo" placeholder="D:\TPA" :disabled="copy?.running" />
        </label>
        <label v-if="copyIsClient" class="field">
          <span>服务器地址（数据库在哪台机器）</span>
          <input v-model="copyServer" placeholder="192.168.5.4 或 服务器机器名" :disabled="copy?.running" />
        </label>
        <label v-if="copyIsClient" class="field">
          <span>数据库名</span>
          <input v-model="copyDb" placeholder="TPASYS" :disabled="copy?.running" />
        </label>
      </div>
      <div class="acts">
        <button class="btn" :disabled="copy?.running" @click="onCopyStart">开始复制</button>
        <button v-if="copy?.running" class="btn ghost" @click="onCopyCancel">取消</button>
      </div>
      <div v-if="copy?.done && copy?.ok" class="result">
        <p class="where">
          客户端的易助在这里：<code>{{ copy.to }}</code>
          <span class="dim" v-if="copy.stats">（{{ copy.stats.files }} 个文件 · {{ (copy.stats.bytes / 1048576).toFixed(0) }} MB）</span>
        </p>
        <p class="howto">
          以后就用这个目录里的 <code>TpaMain.exe</code> 启动；<strong>给别的机器装，把这个目录再拷一次就行</strong>
          （同样是拷过去 + 改服务器地址，或者等「导出客户端包」做好后用 U 盘带）。
        </p>
        <div class="acts">
          <button class="btn ghost" @click="onOpenFolder(copy.to)">打开这个目录</button>
          <button class="btn ghost" :disabled="!!busy" @click="onLaunchTpaAt(copy.to)">用这个目录启动易助</button>
        </div>
      </div>
      <p v-if="copy?.summary" class="hint dim">{{ copy.summary }}</p>
      <pre v-if="copy?.log?.length" class="log">{{ copy.log.slice(-6).join('\n') }}</pre>
    </div>

    <div class="card">
      <div class="cardHead">
        <span class="kicker">04 装完做联机测试</span>
        <span class="tags">
          <span class="tag" :class="sqlReady ? 'ok' : sqlAny ? 'warn' : 'err'">
            {{ sqlReady ? '数据库在跑' : sqlAny ? '数据库已装未启动' : '未发现 SQL Server' }}
          </span>
        </span>
      </div>
      <p class="hint">
        这里打开的是<strong>易助自带的「联机向导」</strong>：填服务器地址 + 数据库账号密码，点「联机测试」，通过后再进下一步。
      </p>
      <div class="acts">
        <button class="btn" :disabled="!tpaInstalled || !!busy" @click="onLaunchWizard">
          {{ busy === 'wizard' ? '启动中…' : '打开易助联机向导' }}
        </button>
        <button class="btn ghost" @click="gotoTestConn">用我们的连接测试先试一下</button>
      </div>
    </div>

    <div class="card">
      <div class="cardHead">
        <span class="kicker">本机现状</span>
        <span class="tags">
          <span class="tag" :class="tpaInstalled ? 'ok' : 'warn'">{{ tpaInstalled ? '已装易助' : '未装易助' }}</span>
        </span>
      </div>
      <dl class="facts">
        <div class="row">
          <dt>易助目录</dt>
          <dd>{{ st?.tpaDir || '—' }}</dd>
        </div>
        <div class="row">
          <dt>程序版本</dt>
          <dd>{{ st?.tpaVersion || '—' }}</dd>
        </div>
        <div class="row">
          <dt>待打补丁</dt>
          <dd>{{ st?.patches?.length ? st.patches.join('、') : '—' }}</dd>
        </div>
        <div class="row">
          <dt>SQL 服务</dt>
          <dd>
            <template v-if="st?.sqlServices?.length">
              <span v-for="s in st.sqlServices" :key="s.name" class="svc">{{ s.name }} · {{ s.status }}</span>
            </template>
            <template v-else>未发现（客户服务器要先装 SQL Server 2008 R2 或以上）</template>
          </dd>
        </div>
        <div class="row">
          <dt>系统</dt>
          <dd>{{ st?.osName || '—' }}<template v-if="st?.freeGB"> · 剩余 {{ st.freeGB }} GB</template></dd>
        </div>
      </dl>
    </div>
  </section>
</template>

<style scoped>
.wrap {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 22px 26px;
}
.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
h2 {
  margin: 0;
  font-size: 22px;
  letter-spacing: 0.5px;
}
.desc {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--ink-3);
}
.status {
  margin: 0;
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 13px;
  background: var(--paper-3);
  border: 1px solid var(--line-soft);
  color: var(--ink-2);
}
.status.ok {
  border-color: rgba(58, 122, 74, 0.28);
  background: rgba(58, 122, 74, 0.06);
  color: #3a7a4a;
}
.status.warn {
  border-color: rgba(176, 120, 30, 0.3);
  background: rgba(176, 120, 30, 0.07);
  color: #9a6a15;
}
.status.err {
  border-color: rgba(168, 50, 45, 0.3);
  background: rgba(168, 50, 45, 0.06);
  color: var(--seal);
}
.card {
  background: var(--paper-2);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 14px 16px 15px;
}
.cardHead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}
.kicker {
  font-size: 12px;
  letter-spacing: 1.2px;
  color: var(--ink-3);
}
.tags {
  display: flex;
  gap: 6px;
}
.tag {
  font-size: 11.5px;
  padding: 2px 8px;
  border-radius: 20px;
  border: 1px solid var(--line-soft);
  color: var(--ink-3);
}
.tag.ok {
  color: #3a7a4a;
  border-color: rgba(58, 122, 74, 0.3);
  background: rgba(58, 122, 74, 0.07);
}
.tag.warn {
  color: #9a6a15;
  border-color: rgba(176, 120, 30, 0.32);
  background: rgba(176, 120, 30, 0.08);
}
.tag.err {
  color: var(--seal);
  border-color: rgba(168, 50, 45, 0.32);
  background: rgba(168, 50, 45, 0.07);
}
.path {
  margin: 0 0 6px;
  font-size: 12.5px;
  color: var(--ink-2);
  word-break: break-all;
}
.hint {
  margin: 0 0 10px;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--ink-3);
}
.hint.dim {
  opacity: 0.75;
  margin: 10px 0 0;
}
code {
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(28, 27, 25, 0.05);
}
.acts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.btn {
  padding: 8px 16px;
  font-size: 13px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: var(--seal);
  color: #fff;
  cursor: pointer;
}
.btn.ghost {
  background: transparent;
  border-color: var(--line);
  color: var(--ink-2);
}
.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.result {
  margin: 10px 0 6px;
  padding: 10px 12px;
  border: 1px dashed var(--line);
  border-radius: 8px;
  background: rgba(28, 27, 25, 0.02);
}
.result .where {
  margin: 0 0 6px;
  font-size: 13px;
  color: var(--ink-1);
}
.result .howto {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--ink-3);
}
.result code {
  padding: 1px 5px;
  font-size: 12px;
  background: rgba(28, 27, 25, 0.06);
  border-radius: 4px;
}
.check {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: var(--ink-2);
  margin: 0 0 10px;
}
.fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin: 0 0 10px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--ink-3);
}
.field input {
  padding: 7px 10px;
  font-size: 13px;
  color: var(--ink-1);
  background: var(--paper-1);
  border: 1px solid var(--line);
  border-radius: 7px;
}
.field input:disabled {
  opacity: 0.6;
}
.log {
  margin: 8px 0 0;
  padding: 8px 10px;
  max-height: 120px;
  overflow: auto;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--ink-3);
  background: rgba(28, 27, 25, 0.04);
  border-radius: 7px;
  white-space: pre-wrap;
}
.facts {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.facts .row {
  display: flex;
  gap: 12px;
  font-size: 12.5px;
}
.facts dt {
  width: 92px;
  flex: none;
  color: var(--ink-3);
}
.facts dd {
  margin: 0;
  color: var(--ink-2);
  word-break: break-all;
}
.svc {
  margin-right: 12px;
  white-space: nowrap;
}
</style>
