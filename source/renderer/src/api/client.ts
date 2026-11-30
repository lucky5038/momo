/** 后端 API 统一封装：所有页面只从这里取数据，不再散落 fetch。
 *  开发态由 Vite 代理 /api → 127.0.0.1:8787；生产态由 app.js 同源提供。
 *
 *  两条失败通道都要认：
 *   1. HTTP 非 2xx（后端 sendJSON 400/403/500）
 *   2. HTTP 200 但 `{ ok: false, error, hint }`（test-conn 等接口就是这种）
 *  统一抛 ApiError，页面只需要 catch 一次。 */

export class ApiError extends Error {
  status: number
  /** 后端给的排障建议（如「账号或密码错误」「防火墙未拦截 1433」），可能为空 */
  hint: string

  constructor(message: string, status: number, hint = '') {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.hint = hint
  }
}

function pickString(data: unknown, keys: string[]): string {
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>
    for (const k of keys) {
      if (typeof rec[k] === 'string' && rec[k]) return rec[k] as string
    }
  }
  return ''
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      ...init,
    })
  } catch (e) {
    throw new ApiError(e instanceof Error ? e.message : '无法连接后端服务', 0)
  }

  const text = await res.text()
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }

  const error = pickString(data, ['error', 'message', 'msg'])
  const hint = pickString(data, ['hint'])
  if (!res.ok) throw new ApiError(error || `请求失败（HTTP ${res.status}）`, res.status, hint)

  // 200 + ok:false：业务失败，同样当错误抛，避免"假成功"
  if (data && typeof data === 'object' && (data as { ok?: boolean }).ok === false) {
    throw new ApiError(error || '操作未成功', res.status, hint)
  }

  return data as T
}

export function post<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

export interface DbConfig {
  server: string
  user: string
  password: string
  database: string
  backupDir: string
}

export type ImplKind = 'plans' | 'reqs' | 'tests' | 'rules' | 'checklists'

export interface ImplProject {
  version: number
  customer: string
  db: string
  server: string
  goalDate: string
  createdAt: string
  updatedAt: string
  steps: Record<string, { status?: string; note?: string; updatedAt?: string }>
}

export interface DbInfo {
  name: string
  state?: string
}

export interface DbListPayload {
  ok?: boolean
  databases: DbInfo[]
  server?: string
  currentDb?: string
}

export interface MetaPayload {
  docs: unknown[]
  srcs: unknown[]
}

export interface RunPayload {
  [key: string]: unknown
}

export interface CredRecord {
  user: string
  pass: string
  /** 该服务器上次用的账套：后端 /api/save-config 会写进 prefs[server].db */
  db?: string
}

export interface CredPrefs {
  user?: string
  pass?: string
  db?: string
}

export interface CredsPayload {
  ok?: boolean
  data?: Record<string, CredRecord | undefined> & {
    _last?: CredRecord
    _lastServer?: string
    prefs?: Record<string, CredPrefs>
  }
}

/** 后端 onboardingState()（app.js:1024-1090 附近）：判断本机是否还没配过数据库 */
export interface OnboardingState {
  ok?: boolean
  configured?: boolean
  onboardingDone?: boolean
  needsSetup?: boolean
  existingInstall?: boolean
  newInstall?: boolean
  freshInstall?: boolean
}

export const api = {
  // 连接与配置
  config: () => request<DbConfig>('/api/config'),
  saveConfig: (body: Partial<DbConfig>) => post<{ ok?: boolean }>('/api/save-config', body),
  /** dryRun=true 只探活，不写配置、不切主连接池 */
  testConn: (body: Partial<DbConfig> & { dryRun?: boolean }) =>
    post<{ ok?: boolean; error?: string; hint?: string; autoApplied?: boolean; note?: string }>('/api/test-conn', body),
  databases: (body?: Partial<DbConfig>) => post<DbListPayload>('/api/databases', body),
  /** GET 分支：不传参数、只列当前配置那台服务器的账套（旧版 initDbConn 用它兜底） */
  databasesGet: () => request<DbListPayload>('/api/databases'),
  switchDb: (database: string) => post<{ ok?: boolean; database?: string; server?: string }>('/api/switch-db', { database }),
  /** 不传 dir：后端弹原生目录选择框 */
  setBackupDir: (dir?: string) =>
    post<{ ok?: boolean; canceled?: boolean; backupDir?: string; error?: string }>('/api/backup-dir', dir ? { dir } : {}),

  // 凭据记忆（旧版「保存配置」同时写 creds.json，重启才不会被旧凭据覆盖）
  creds: () => request<CredsPayload>('/api/creds'),
  saveCreds: (body: Record<string, CredRecord>) => post<{ ok?: boolean }>('/api/creds/save', body),


  // 元数据与字典（泛型由调用方给强类型，避免页面里 `as unknown as`）
  meta: <T = MetaPayload>(body?: unknown) => post<T>('/api/meta', body),

  // 首次使用向导
  onboarding: () => request<OnboardingState>('/api/onboarding'),
  finishOnboarding: () => post<OnboardingState>('/api/onboarding'),

  // 主流程
  run: <T = Record<string, unknown>>(body: RunPayload) => post<T>('/api/run', body),
  clearColumn: <T = Record<string, unknown>>(body: RunPayload) => post<T>('/api/clear-column', body),
  openForm: (path: string) => post<{ ok: boolean; file: string }>('/api/open-form', { path }),
  ask: (q: string, ctx?: { doc?: string; label?: string }) => post<AskResponse>('/api/ask', { q, ctx }),
  /** 主界面「可以问这些」：知识库里真有答案的题，随机给几条 */
  kbQuestions: (limit = 8) =>
    request<{ ok?: boolean; total?: number; items: { question: string; short: string; source: string }[] }>(
      `/api/kb/questions?limit=${limit}`,
    ),

  // 安装（易助服务端 / 客户端）
  installStatus: () => request<InstallStatus>('/api/install/status'),
  installMount: (iso?: string) => post<{ ok: boolean; drive: string }>('/api/install/mount', { iso }),
  installUnmount: (iso?: string) => post<{ ok: boolean }>('/api/install/unmount', { iso }),
  installLaunch: (target: 'menu' | 'server' | 'client', iso?: string) =>
    post<{ ok: boolean; exe: string; target: string }>('/api/install/launch', { target, iso }),
  installLaunchTpa: (tool: 'connect' | 'main' | 'update' = 'connect', dir?: string) =>
    post<{ ok: boolean; exe: string }>('/api/install/launch-tpa', { tool, dir }),
  installCopyStart: (from: string, to: string, opts?: { server?: string; db?: string; port?: string }) =>
    post<{ ok: boolean; from: string; to: string }>('/api/install/copy-start', { from, to, ...opts }),
  installCopyStatus: () => request<InstallCopyStatus>('/api/install/copy-status'),
  installOpenFolder: (dir: string) => post<{ ok: boolean; dir: string }>('/api/install/open-folder', { dir }),
  installCopyCancel: () => post<{ ok: boolean }>('/api/install/copy-cancel', {}),

  // 界面取证（L1）：截当前易助窗口，给诊断结论配证据
  uiCapture: () =>
    post<{ ok: boolean; title?: string; w?: number; h?: number; url?: string; error?: string }>('/api/ui/capture', {}),
  uiOpen: (code: string, name = '') =>
    request<{ ok: boolean; code?: string; name?: string; rect?: number[]; url?: string; error?: string }>(
      '/api/ui/open?code=' + encodeURIComponent(code) + '&name=' + encodeURIComponent(name),
    ),
  uiLocate: (code: string, name = '') =>
    request<{ ok: boolean; code?: string; name?: string; rect?: number[]; url?: string; urlZoom?: string; error?: string }>(
      '/api/ui/locate?code=' + encodeURIComponent(code) + '&name=' + encodeURIComponent(name),
    ),
  uiFields: (code: string) =>
    request<{ ok: boolean; code?: string; count?: number; labels?: string[] }>(
      '/api/ui/fieldlist?code=' + encodeURIComponent(code),
    ),
  uiField: (code: string, label: string) =>
    request<{ ok: boolean; label?: string; count?: number; url?: string; error?: string; matched?: { label: string; x: number; y: number; w: number; h: number }[] }>(
      '/api/ui/field?code=' + encodeURIComponent(code) + '&label=' + encodeURIComponent(label),
    ),


  // 实施档案（方案 / 需求 / 用例 / 规则 / 点检表）
  implProject: () => request<{ ok: boolean; project: ImplProject }>('/api/impl/project?what=project'),
  implSaveProject: (patch: Partial<ImplProject>) =>
    post<{ ok: boolean; project: ImplProject }>('/api/impl/project?what=project', { patch }),
  implList: (kind: ImplKind) =>
    request<{ ok: boolean; items: { id: string; title: string; status?: string; updatedAt: string }[] }>(
      `/api/impl/?kind=${kind}`,
    ),
  implGet: (kind: ImplKind, id: string) =>
    request<{ ok: boolean; item: Record<string, unknown> }>(`/api/impl/?kind=${kind}&id=${encodeURIComponent(id)}`),
  implSave: (kind: ImplKind, id: string, item: Record<string, unknown>) =>
    post<{ ok: boolean; item: Record<string, unknown> }>(`/api/impl/?kind=${kind}`, { id, item }),
  implDelete: (kind: ImplKind, id: string) =>
    request<{ ok: boolean; deleted: boolean }>(`/api/impl/?kind=${kind}&id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
}

export interface InstallCopyStatus {
  running: boolean
  done: boolean
  code?: number | null
  ok?: boolean
  from: string
  to: string
  elapsedMs: number
  log: string[]
  summary: string
  stats?: { files: number; bytes: number } | null
}

export interface InstallSqlService {
  name: string
  status: string
}

export interface InstallStatus {
  iso: string
  isoFound: boolean
  isoExists: boolean
  isoSizeMB: number
  attached: boolean
  drive: string
  hasLauncher: boolean
  hasServer: boolean
  hasClient: boolean
  tpaDir: string
  tpaVersion: string
  patches: string[]
  sqlServices: InstallSqlService[]
  osName: string
  freeGB: number
  candidates: string[]
}

export interface AskCheck {
  level: 'err' | 'warn' | 'ok'
  title: string
  detail: string
  rows: string[]
}

export interface AskKbEntry {
  kind?: string
  options?: string[]
  /** 客户原话（清单标题） */
  title?: string
  /** 一句解法摘要 */
  summary?: string
  /** 识别的单据名 / 程序代号 */
  doc?: string
  docCode?: string
  question: string
  questionRaw?: string
  answer: string[]
  /** 同一问题的其他记录（清洗时合并进来的备选说法） */
  alt?: string[]
  negative: boolean
  source: string
  note: string
  score: number
}

export interface AskResponse {
  ok?: boolean
  /** kb = 命中本地知识库；其它为实时查库的诊断 */
  kind?: 'kb' | string
  intent: string
  question: string
  title: string
  summary: string
  checks: AskCheck[]
  next: string[]
  suggestions?: string[]
  /** 不会答时列出的能力清单（后端 ASK_ABILITIES） */
  abilities?: { label: string; example: string }[]
  entries?: AskKbEntry[]
  /** 该去看哪个界面（后端按易助菜单快照给出的精确路径） */
  where?: string[]
  /** 实时诊断结果里附带的题库条目（有出处，作补充） */
  kbEntries?: AskKbEntry[]
  /** kind='field' 时：字段在哪儿填（含已圈好的截图） */
  field?: { doc: string; code: string; label: string; menu: string }
  /** kind='menu' 时：这张单在哪个菜单 */
  menu?: { name: string; code: string; full: string }
  others?: string[]
  /** kind='guide' 时：照着做的步骤 + 去哪个页面 */
  steps?: string[]
  /** kind='guide' 时：按钮文案 */
  actionLabel?: string
  /** kind='clarify' 时：反问哪张单，给出候选 */
  options?: string[]
  path?: string
  url?: string
  note?: string
  alt?: string[]
  elapsedMs?: number
}