<script setup lang="ts">
/** 安装（02）：先把「点一下就能装」做出来。
 *  1) 探测安装包 ISO（可配置）
 *  2) 挂载 ISO，直接启动易助安装程序（主界面 / 服务端 / 客户端）
 *  3) 装完引导去做联机测试（复用系统设置里那套连库测试）
 *  自动化的下限：这一步只负责"帮客户把安装程序端到面前"，不代装、不改系统。 */
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { api, type InstallStatus } from '../api/client'
import { errorMessage } from '../lib/error'
import { toast } from '../lib/toast'

const router = useRouter()

const st = ref<InstallStatus | null>(null)
const loading = ref(false)
const busy = ref<'' | 'mount' | 'unmount' | 'launch'>('')
const statusText = ref('')
const statusKind = ref<'ok' | 'err' | 'warn' | ''>('')
let statusTimer = 0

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
  toast('装完先做联机测试：填服务器地址 + 数据库账号密码', 'ok')
  void router.push('/settings')
}

onMounted(() => void loadStatus())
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
        <button class="btn" :disabled="!isoReady || !!busy || mountedOk" @click="onMount">
          {{ busy === 'mount' ? '挂载中…' : '挂载安装包' }}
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
        <span class="kicker">03 装完做联机测试</span>
        <span class="tags">
          <span class="tag" :class="sqlReady ? 'ok' : sqlAny ? 'warn' : 'err'">
            {{ sqlReady ? '数据库在跑' : sqlAny ? '数据库已装未启动' : '未发现 SQL Server' }}
          </span>
        </span>
      </div>
      <p class="hint">
        装完打开易助会弹联机向导：服务器地址 + 数据库账号密码，测试通过再进下一步。
        这一步和我们「系统设置」里的连接测试是同一套。
      </p>
      <div class="acts">
        <button class="btn" @click="gotoTestConn">去联机测试</button>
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
