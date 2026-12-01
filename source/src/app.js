// N-B助手 独立应用版
// 功能：启动 HTTP 服务 + 自动打开 Edge 应用窗口（无浏览器标签栏，像独立软件）
// 窗口关闭后自动退出，不留后台进程
//
// 启动方式：双击"N-B助手.exe"
// 无需手动打开浏览器

const http = require('http');
const fs = require('fs');
const path = require('path');

// 便携版：配置写在 exe 旁边；安装版：配置写在用户数据目录（不受安装目录残留影响）。
function resolveBaseDir() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return process.env.PORTABLE_EXECUTABLE_DIR;
  if (process.env.CHZ_ELECTRON) {
    try {
      const electron = require('electron');
      // 安装版统一用用户数据目录，避免安装目录里的旧 config.js 被带出来
      return electron.app.getPath('userData');
    } catch (_) {}
  }
  try { if (process.pkg) return path.dirname(process.execPath); } catch (_) {}
  return __dirname;
}
const BASE_DIR = resolveBaseDir();

// 兼容旧入口：若从 exe 同级目录运行时，可自动补齐 config.js。
(function ensureConfig() {
  const cfgPath = path.join(BASE_DIR, 'config.js');
  if (fs.existsSync(cfgPath)) { fs.chmodSync(cfgPath, 0o666); return; }
  fs.writeFileSync(cfgPath, [
'// 首次运行自动生成。可编辑此文件后重启工具。',
'module.exports = {',
  '  db: { server: \'\', user: \'sa\', password: \'\', database: \'DSB\', options: { encrypt: false, trustServerCertificate: true, instanceName: null } },',
  '  backupDir: \'D:\\\\TPA\\\\SQL2008\',',
  '  httpPort: 8787',
'};',
  ].join('\n'), 'utf8');
  console.log('[N-B助手] 已生成配置文件: ' + cfgPath);
})();
const { spawn, exec } = require('child_process');

// ====== 配置 ======
const CONFIG = require('./config');
const PORT = CONFIG.httpPort || 8787;
const APP_URL = 'http://localhost:' + PORT;

// mssql
// autochain_detect.js 已合并到本文件
const PUBLIC_HTML = require('../public_inline');
let sql;
try { sql = require('mssql'); }
catch (e) { sql = require('mssql'); }

const { docs: DOC_ITEMS, srcs: SRC_ITEMS } = require('./dicts');
const sqlgen = require('./sqlgen')(sql);
const chainBuilder = require('./chain');
const fieldDict = require('./field-dict');
const { createCleaningService, MASTER_TABLES } = require('./cleaning');
const createImpl = require('./impl');
const createUi = require('./ui');
const embed = require('./embed');
const CLEANING_TEMPLATES_DIR = process.env.NB_CLEANING_TEMPLATES_DIR || path.join(BASE_DIR, 'cleaning', 'templates');
const cleaningService = createCleaningService(BASE_DIR, { templatesDir: CLEANING_TEMPLATES_DIR });

// ====== 日志 ======

// 优先从 exe 所在目录读取外部 config.js（保存配置后写在这里），读不到再退回打包内嵌版
(function _reloadConfig(){
  try{
    const ext = path.join(BASE_DIR, 'config.js');
    if (fs.existsSync(ext)) {
      delete require.cache[require.resolve('./config')];
      const extCfg = require(ext);
      CONFIG.db = extCfg.db || CONFIG.db;
      if (extCfg.backupDir) CONFIG.backupDir = extCfg.backupDir;
      if (extCfg.httpPort) CONFIG.httpPort = extCfg.httpPort;
      console.log('[config] 已加载外部 config.js: ' + ext);
    }
  } catch(e){ console.log('[config] 外部 config.js 读取失败，用内嵌版: ' + e.message); }
})();
const DEBUG_LOG = path.join(BASE_DIR, "server_debug.log");
// 注: 打包模式下静态资源走 /$snapshot, 持久化文件(配置)写 BASE_DIR
// 简化：静态文件用 APP_BASE 解析
function dbg(msg) { try { fs.appendFileSync(DEBUG_LOG, '[' + new Date().toISOString() + '] ' + msg + '\n'); } catch (_) {} }

// ====== 数据库连接池 ======
let pool = null;
let CUR_CONFIG = null;

function makeConnConfig(over) { return Object.assign({}, CONFIG.db, over || {}); }
function poolKey(cfg) { return JSON.stringify({ server: cfg.server, user: cfg.user, password: cfg.password, database: cfg.database, instanceName: cfg.options?.instanceName || null }); }

// 连接池操作串行化，避免切换账套时并发请求用旧配置把池子切回去
let poolLock = Promise.resolve();
function withPoolLock(fn) {
  const run = poolLock.then(fn, fn);
  poolLock = run.then(() => {}, () => {});
  return run;
}

async function _getPoolUnlocked(cfgOverride) {
  const cfg = cfgOverride || CUR_CONFIG || CONFIG.db;
  const key = poolKey(cfg);
  if (pool && pool._chzKey === key && !pool._broken) return pool;
  if (pool) { try { await pool.close(); } catch (e) {} pool = null; }
  const o = {
    server: cfg.server, user: cfg.user, password: cfg.password, database: cfg.database,
    options: { encrypt: !!cfg.options?.encrypt, trustServerCertificate: cfg.options?.trustServerCertificate !== false },
    // 快连模式：缩短连接/请求超时，连不上时快速失败并抛错回前端，避免启动卡 60s
    connectionTimeout: 4000, requestTimeout: 30000
  };
  if (cfg.options?.instanceName) o.options.instanceName = cfg.options.instanceName;
  const newPool = new sql.ConnectionPool(o);
  pool = await newPool.connect();
  pool._chzKey = key; pool._broken = false;
  try { await pool.request().query('SELECT 1 AS ok'); }
  catch (e) { try { await pool.close(); } catch (_) {} pool = null; CUR_CONFIG = null; throw new Error('数据库连接验证失败: ' + e.message); }
  CUR_CONFIG = cfg;
  // 旧品牌触发器名兼容：把 trg_*_momo 原地重命名为 trg_*_nb。
  // sp_rename 只改对象名，不重建触发器，因此保留原定义、启用状态和执行顺序。
  try { await migrateLegacyTriggerNames(pool); }
  catch (e) { dbg('[trig] 旧触发器改名失败: ' + e.message); }
  return pool;
}

function getPool(cfgOverride) { return withPoolLock(() => _getPoolUnlocked(cfgOverride)); }

async function switchPool(cfg) {
  return withPoolLock(async () => {
    CONFIG.db.database = cfg.database; // 后续断线重连也指向目标账套
    CUR_CONFIG = cfg;                  // 切换期间并发请求立即使用目标配置
    if (pool) { try { await pool.close(); } catch (_) {} pool = null; }
    return _getPoolUnlocked(cfg);
  });
}

function resetPool() {
  return withPoolLock(async () => {
    if (pool) { try { await pool.close(); } catch (_) {} pool = null; CUR_CONFIG = null; }
  });
}
function markBroken() { if (pool) { pool._broken = true; pool = null; CUR_CONFIG = null; } }

// 读取连接池实际所在的库名。切库只改配置、没真正重连时，这里能立刻暴露。
async function poolDbName(p) {
  try {
    const r = await p.request().query('SELECT DB_NAME() AS db');
    return (r.recordset[0] && r.recordset[0].db) || '';
  } catch (_) { return ''; }
}

// 写操作前确认连接池真在目标账套；不一致就按目标账套重建连接池。
async function ensurePoolDb(expected) {
  let p = await getPool();
  const actual = await poolDbName(p);
  if (expected && actual && actual.toLowerCase() !== String(expected).toLowerCase()) {
    dbg('[db] pool=' + actual + ' expected=' + expected + '，重建连接池');
    p = await switchPool(makeConnConfig({ database: expected }));
    if (typeof CUR_DOCS !== 'undefined') { CUR_DOCS = DOC_ITEMS; CUR_SRCS = SRC_ITEMS; }
    const after = await poolDbName(p);
    if (after && after.toLowerCase() !== String(expected).toLowerCase()) {
      throw new Error('账套不一致：当前连接=' + after + '，目标=' + expected);
    }
  }
  return p;
}

// ===== 全单据链路注册表（只读诊断，第一阶段）=====
const CHAIN_REGISTRIES = {};
const CHAIN_BUILDS = {};
async function getChainRegistry() {
  const cfg = CUR_CONFIG || CONFIG.db;
  const regKey = (cfg.server || '') + '|' + (cfg.database || '');
  if (CHAIN_REGISTRIES[regKey]) return CHAIN_REGISTRIES[regKey];
  if (CHAIN_BUILDS[regKey]) return CHAIN_BUILDS[regKey];
  CHAIN_BUILDS[regKey] = (async () => {
    const file = path.join(BASE_DIR, 'chain_registry.json');
    let store = {};
    try { if (fs.existsSync(file)) store = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) { store = {}; }
    const cached = store[regKey];
    if (cached && cached.version === chainBuilder.REGISTRY_VERSION && cached.generatedAt &&
        (Date.now() - Date.parse(cached.generatedAt) < 24 * 3600 * 1000)) {
      CHAIN_REGISTRIES[regKey] = cached;
      return cached;
    }
    const p = await getPool();
    const reg = await chainBuilder.buildRegistry(p);
    reg.server = cfg.server;
    reg.database = cfg.database;
    CHAIN_REGISTRIES[regKey] = reg;
    store[regKey] = reg;
    try { fs.writeFileSync(file, JSON.stringify(store, null, 2)); } catch (_) {}
    return reg;
  })();
  try {
    return await CHAIN_BUILDS[regKey];
  } finally {
    delete CHAIN_BUILDS[regKey];
  }
}
function reverseChainPath(path, docs) {
  return path.slice().reverse().map(e => {
    if (e.internal) return { ...e, from: e.to, to: e.from, internal: true };
    const fromMeta = docs[e.to] || {};
    const toMeta = docs[e.from] || {};
    const rev = {
      ...e,
      from: e.to,
      to: e.from,
      fromNo: e.toJoinCol || (e.link && e.link.toNo) || fromMeta.docNo || null,
      toJoinCol: e.fromNo || toMeta.docNo || null,
      fromSeq: e.toSeqCol || null,
      toSeqCol: e.fromSeq || null,
      fromCode: null,
      toCode: e.fromCode || null,
      reverse: true
    };
    if (e.joinSql) {
      rev.joinSql = String(e.joinSql)
        .replace(/\{a\}/g, '\u0000')
        .replace(/\{b\}/g, '{a}')
        .replace(/\u0000/g, '{b}');
    }
    return rev;
  });
}
function resolvedChainPaths(registry, from, to) {
  let paths = chainBuilder.findAllPaths(registry, from, to);
  if (!paths.length) {
    paths = chainBuilder.findAllPaths(registry, to, from)
      .map(path => reverseChainPath(path, registry.docs || {}));
  }
  paths = paths.filter(path => path.length && path.every(e => e.internal || (e.link && e.link.status !== 'ambiguous')));
  // 复合关联已经把多跳关系收进一条 SQL 条件，不能再和普通多跳路径一起聚合取值。
  const compound = paths.filter(path => path.some(e => e.joinSql));
  if (compound.length) {
    const min = Math.min(...compound.map(path => path.length));
    return compound.filter(path => path.length === min);
  }
  return paths;
}
function pruneInvoicePaths(paths) {
  let kept = Array.isArray(paths) ? paths.slice() : [];
  for (let depth = 0; depth < 8 && kept.length; depth++) {
    const groups = new Map();
    kept.forEach(path => {
      if (path.length <= depth) return;
      const key = path.slice(0, depth).map(e => e.from + '>' + e.to + ':' + (e.code || '')).join('|');
      (groups.get(key) || groups.set(key, []).get(key)).push(path);
    });
    if (!groups.size) break;
    const next = kept.filter(path => path.length <= depth);
    for (const group of groups.values()) {
      // 只在“采购发票来源列”之间做剪枝（GSB003/GSB037），
      // 不能把 JDB013=14/A0 的免检/检验分支当成重复路径剪掉。
      const external = group.filter(path => !path[depth].internal && path[depth].fromCode && path[depth].fromCode.startsWith('GSB'));
      const nonExternal = group.filter(path => !external.includes(path));
      const fields = new Set(external.map(path => path[depth].fromCode));
      if (fields.size > 1) {
        const minRemaining = Math.min(...external.map(path => path.length - depth));
        external.forEach(path => { if (path.length - depth === minRemaining) next.push(path); });
        next.push(...nonExternal);
      } else {
        next.push(...group);
      }
    }
    kept = next;
  }
  return kept;
}
function builtUpdateSqls(built) {
  return Array.isArray(built && built.updateSqls) ? built.updateSqls : [built && built.updateSql];
}
async function handleChains(req, res) {
  try {
    const r = await getChainRegistry();
    sendJSON(res, 200, { ok: true, ...r });
  } catch (e) {
    sendJSON(res, 500, { error: '链路识别失败: ' + e.message });
  }
}
async function handleChainPath(req, res) {
  try {
    const u = new URL(req.url, 'http://localhost');
    const from = u.searchParams.get('from');
    const to = u.searchParams.get('to');
    if (!from || !to) return sendJSON(res, 400, { error: '缺少 from/to' });
    const registry = await getChainRegistry();
    const chain = chainBuilder.findPath(registry, from, to);
    sendJSON(res, 200, { ok: true, from, to, found: !!chain, path: chain || [] });
  } catch (e) {
    sendJSON(res, 500, { error: '链路查找失败: ' + e.message });
  }
}
async function handleChainPreview(req, res) {
  let built = null;
  try {
    const u = new URL(req.url, 'http://localhost');
    const from = u.searchParams.get('from');
    const to = u.searchParams.get('to');
    const tgt = u.searchParams.get('tgt');
    const val = u.searchParams.get('val');
    if (!from || !to || !tgt || !val) return sendJSON(res, 400, { error: '缺少 from/to/tgt/val' });
    const registry = await getChainRegistry();
    const paths = resolvedChainPaths(registry, from, to);
    if (!paths.length) return sendJSON(res, 200, { ok: true, found: false, from, to, path: [] });
    built = paths.length === 1
      ? sqlgen.buildChainSQL(from, tgt, val, 'fill', true, paths[0], registry.docs)
      : sqlgen.buildChainMultiSQL(from, tgt, val, 'fill', true, paths, registry.docs);
    const p = await getPool();
    const cnt = await p.request().query(built.cntSql);
    const total = cnt.recordset[0] ? cnt.recordset[0].n : 0;
    let sample = [];
    if (total > 0) sample = (await p.request().query(built.previewSql)).recordset.slice(0, 50);
    sendJSON(res, 200, {
      ok: true, found: true, from, to, tgt, val, path: paths[0], paths,
      totalRows: total, sample, previewSql: built.previewSql,
      updateSql: built.updateSql, updateSqls: built.updateSqls,
      channelNote: built.channelNote
    });
  } catch (e) {
    sendJSON(res, 500, { error: '链路预览失败: ' + e.message, previewSql: built && built.previewSql });
  }
}
async function handleChainPaths(req, res) {
  try {
    const u = new URL(req.url, 'http://localhost');
    const from = u.searchParams.get('from');
    const to = u.searchParams.get('to');
    if (!from || !to) return sendJSON(res, 400, { error: '缺少 from/to' });
    const registry = await getChainRegistry();
    const paths = chainBuilder.findAllPaths(registry, from, to);
    sendJSON(res, 200, { ok: true, from, to, count: paths.length, paths });
  } catch (e) {
    sendJSON(res, 500, { error: '链路列举失败: ' + e.message });
  }
}

function sendJSON(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }
function readBody(req) { return new Promise((res, rej) => { let d = ''; req.on('data', c => d += c); req.on('end', () => res(d)); req.on('error', rej); }); }

// 实施档案（方案/需求/用例/规则/点检表）落盘在 BASE_DIR\impl
const IMPL = createImpl(BASE_DIR);

/** 易助菜单快照（source/kb/menu.json）：程序代号 → 菜单路径，用于「在哪儿看」给出精确路径 */
let menuCache = null;
function loadMenu() {
  if (menuCache) return menuCache;
  const file = path.join(__dirname, '..', 'kb', 'menu.json');
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    menuCache = Array.isArray(j.items) ? j.items : [];
  } catch (e) {
    menuCache = [];
  }
  return menuCache;
}
function menuSearch(q, limit) {
  const key = String(q || '').toLowerCase();
  if (!key) return [];
  const hits = [];
  for (const it of loadMenu()) {
    const name = String(it.name || '');
    const full = String(it.full || name);
    let score = 0;
    if (name === q) score = 100;
    else if (name.toLowerCase() === key) score = 95;
    else if (name.includes(q)) score = 80 - name.length / 10;
    else if (full.includes(q)) score = 60 - full.length / 20;
    if (score > 0) hits.push({ ...it, score });
  }
  hits.sort((a, b) => b.score - a.score || a.name.length - b.name.length);
  return hits.slice(0, limit);
}
/** 按程序代号取菜单路径，如 PURCC03 → 采购管理 → 采购管理 → 采购底稿 */
function menuPath(code) {
  const hit = loadMenu().find((it) => it.code === code);
  return hit ? hit.full : '';
}
// 界面取证（L1）：截当前易助窗口，给诊断结论配证据
const UI = createUi({ runPS, baseDir: BASE_DIR });

// 语义索引：后台建/读，失败不影响主流程（askKb 会退回纯字面匹配）
setTimeout(function () {
  try {
    const kb = loadKb();
    embed.prepare(kb.docs, BASE_DIR, function (m) { console.log(m); });
  } catch (e) { console.log('[embed] skip: ' + e.message); }
}, 3000);

function backupPathNow(cfg) {
  const ts = new Date().toISOString().replace(/[:.]/g, '_');
  const c = cfg || CUR_CONFIG || CONFIG.db;
  // 备份目录：优先 config.backupDir（确保存在），否则用用户临时目录
  let dir = (c && c.backupDir) || CONFIG.backupDir;
  if (dir) { try { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); } catch (_) { dir = null; } }
  if (!dir) { dir = path.join(os.tmpdir(), 'nb_backup'); try { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); } catch (_) {} }
  return path.join(dir, (c.database || 'DSB') + '_backup_' + ts + '.bak');
}

// 清理备份目录里超过 3 天的 .bak 文件（备份策略：只保留最近 3 天）
function cleanOldBackups(daysOld, dirOverride) {
  const dir = dirOverride || (CUR_CONFIG && CUR_CONFIG.backupDir) || CONFIG.backupDir || 'D:\\TPA\\SQL2008';
  const keepMs = (daysOld || 3) * 24 * 60 * 60 * 1000;
  const cutoff = Date.now() - keepMs;
  const result = { dir, removed: 0, failed: 0 };
  try {
    if (!fs.existsSync(dir)) return result;
    const files = fs.readdirSync(dir);
    for (const f of files) {
      if (!f.toLowerCase().endsWith('.bak')) continue;
      // 只清理本工具生成的 <库名>_backup_<ISO时间>.bak，绝不碰 ERP/用户自己的 .bak
      if (!/^.+_backup_\d{4}-\d{2}-\d{2}T/.test(f)) continue;
      const fp = path.join(dir, f);
      const st = fs.statSync(fp);
      if (st.mtimeMs < cutoff) {
        try { fs.unlinkSync(fp); result.removed++; }
        catch (e) { result.failed++; dbg('[backup-clean] unlink failed ' + f + ': ' + e.message); }
      }
    }
    if (result.removed > 0) dbg('[backup-clean] removed ' + result.removed + ' old .bak (>3d) from ' + dir);
  } catch (e) {
    result.failed++;
    result.error = e.message;
    dbg('[backup-clean] error: ' + e.message);
  }
  return result;
}

let backupLock = Promise.resolve();
async function backupDatabaseWithCleanup(pool, cfg, source) {
  const run = backupLock.then(async () => {
    const dbPath = backupPathNow(cfg);
    const dbName = String((cfg && cfg.database) || 'DSB').replace(/]/g, ']]');
    const filePath = dbPath.replace(/'/g, "''");
    let ok = false;
    let error = '';
    try {
      const req = new sql.Request(pool);
      req.timeout = 600000;
      await req.query("BACKUP DATABASE [" + dbName + "] TO DISK=N'" + filePath + "' WITH INIT, COMPRESSION");
      ok = true;
      dbg('[' + source + '] backup ok ' + dbPath);
    } catch (e) {
      error = e.message;
      dbg('[' + source + '] backup failed (non-fatal): ' + error);
    }
    const cleanup = cleanOldBackups(3);
    return { ok, path: dbPath, error, cleanup };
  });
  backupLock = run.then(() => {}, () => {});
  return run;
}

let CUR_DOCS = DOC_ITEMS, CUR_SRCS = SRC_ITEMS;

// ====== API handlers ======

async function handleDatabases(req, res) {
  let tmp = null;
  try {
    // 允许 POST body 指定 server/user/password（界面改完直接刷新账套列表，无需先保存）
    let over = {};
    try {
      const cl = parseInt(req.headers['content-length'] || '0', 10);
      if (req.method === 'POST' && cl > 0) {
        const b = JSON.parse(await readBody(req));
        if (b.server || b.user || b.password) over = { server: b.server, user: b.user, password: b.password };
      }
    } catch (_) {}

    // 先尝试连 master（最完整）；失败则回退到当前已保存的连接池
    let pool;
    try {
      const cfg = makeConnConfig(over);
      const o = { server: cfg.server, user: cfg.user, password: cfg.password, database: 'master',
        options: { encrypt: !!cfg.options?.encrypt, trustServerCertificate: cfg.options?.trustServerCertificate !== false } };
      if (cfg.options?.instanceName) o.options.instanceName = cfg.options.instanceName;
      tmp = await new sql.ConnectionPool(o).connect();
      pool = tmp;
      dbg('[databases] master ok');
    } catch (masterErr) {
      dbg('[databases] master failed (' + masterErr.message + '), falling back to current pool');
      // 回退：用当前已保存配置的连接池（不需要 master 权限）
      if (tmp) { try { await tmp.close(); } catch (_) {} tmp = null; }
      pool = await getPool();
    }

    // 账套列表优先只取 TPASYS 已登记的公司库，隐藏 DEMO/TPAStandard/DSCSYS 等公用库。
    // 某些旧环境没有 TPASYS 或当前账号无权限，再退回“排除已知公用库”的列表。
    const baseSql =
      "SELECT d.name, d.state_desc FROM sys.databases d " +
      "WHERE d.state_desc = N'ONLINE' AND d.database_id > 4 " +
      "AND d.name NOT IN (N'master',N'tempdb',N'model',N'msdb',N'ReportServer',N'ReportServerTempDB')";
    let r;
    try {
      r = await pool.request().query(
        baseSql +
        " AND EXISTS (SELECT 1 FROM TPASYS.dbo.TPABAA c WHERE c.BAA001 = d.name) ORDER BY d.name"
      );
      if (!r.recordset.length) throw new Error('TPASYS 未登记账套');
      if (process.env.NB_DEBUG) dbg('[databases] filtered by TPASYS registry');
    } catch (registryErr) {
      if (process.env.NB_DEBUG) dbg('[databases] registry unavailable: ' + registryErr.message);
      r = await pool.request().query(
        baseSql +
        " AND d.name NOT IN (N'TPASYS',N'TPAStandard',N'DSCSYS',N'DEMO',N'Leader',N'report') ORDER BY d.name"
      );
    }
    const usedMaster = !!tmp;
    let actualDb = '';
    if (!usedMaster) { try { const d = await pool.request().query('SELECT DB_NAME() AS db'); actualDb = (d.recordset[0] && d.recordset[0].db) || ''; } catch (_) {} }
    if (tmp) { try { await tmp.close(); } catch (_) {} }
    const cfg2 = over.server ? makeConnConfig(over) : (CUR_CONFIG || CONFIG.db);
    sendJSON(res, 200, {
      ok: true,
      databases: r.recordset.map(row => ({ name: row.name, state: row.state_desc })),
      server: cfg2.server,
      currentDb: actualDb || (CUR_CONFIG || CONFIG.db).database
    });
  } catch (e) {
    if (tmp) { try { await tmp.close(); } catch (_) {} }
    sendJSON(res, 500, { error: e.message });
  }
}

async function handleSwitchDb(req, res) {
  const b = JSON.parse(await readBody(req));
  if (!b.database) return sendJSON(res, 400, { error: '缺少 database' });
  try {
    const cfg = makeConnConfig({ database: b.database });
    await switchPool(cfg);
    // 以 DB_NAME() 为准校验，不能只看配置对象
    const pNow = await getPool();
    const actual = await poolDbName(pNow);
    if (!actual || String(actual).toLowerCase() !== String(b.database).toLowerCase()) {
      return sendJSON(res, 500, { error: '账套切换未生效：实际连接=' + (actual || '未知') + '，目标=' + b.database });
    }
    CUR_DOCS = DOC_ITEMS; CUR_SRCS = SRC_ITEMS;
    sendJSON(res, 200, { ok: true, database: actual, server: cfg.server });
  } catch (e) { sendJSON(res, 500, { error: '连接失败: ' + e.message }); }
}

async function handleTestConn(req, res) {
  const b = JSON.parse(await readBody(req));
  const dryRun = b.dryRun === true;
  let tmp = null;
  try {
    const cfg = makeConnConfig(b.database ? { database: b.database } : undefined);
    // 允许前端传入 server/user/password 覆盖默认配置（支持远程数据库测试）
    if (b.server || b.user || b.password) {
      Object.assign(cfg, { server: b.server || cfg.server, user: b.user || cfg.user, password: b.password !== undefined ? b.password : cfg.password });
    }
    const dbName = b.database || cfg.database;
    const o = { server: cfg.server, user: cfg.user, password: cfg.password, database: dbName,
      options: { encrypt: !!cfg.options?.encrypt, trustServerCertificate: cfg.options?.trustServerCertificate !== false },
      connectionTimeout: 15000, requestTimeout: 30000 };
    if (cfg.options?.instanceName) o.options.instanceName = cfg.options.instanceName;
    tmp = await new sql.ConnectionPool(o).connect();
    await tmp.request().query('SELECT 1 AS ok'); await tmp.close(); tmp = null;
    if (dryRun) {
      return sendJSON(res, 200, { ok: true, dryRun: true, autoApplied: false, server: cfg.server, database: dbName });
    }
    // 测试成功后，把新连接参数写进配置并重连主池（界面操作即时生效，无需重启）
    // 注意：响应头只允许发一次——先合并 autoApplied 再统一 sendJSON，避免「Cannot write headers」双写错误
    let autoApplied = false;
    let applyNote = '';
    try {
      const targetCfg = makeConnConfig({ server: cfg.server, user: cfg.user, password: cfg.password, database: dbName });
      // 先真正切换连接池，成功后再落配置，避免“配置已改、池子还是旧库”
      await switchPool(targetCfg);
      writeConfigFile(path.join(BASE_DIR, 'config.js'), targetCfg, (CUR_CONFIG && CUR_CONFIG.backupDir) || CONFIG.backupDir, CONFIG.httpPort);
      CONFIG.db = Object.assign({}, CONFIG.db, { server: cfg.server, user: cfg.user, password: cfg.password, database: dbName });
      autoApplied = true;
    } catch (applyErr) {
      applyNote = '连接参数已测试通过，主连接应用失败: ' + applyErr.message;
    }
    sendJSON(res, 200, { ok: true, server: cfg.server, database: dbName, autoApplied, note: applyNote || undefined });
  } catch (e) {
    if (tmp) { try { await tmp.close(); } catch (_) {} }
    let hint = '';
    const msg = (e.message || '').toLowerCase();
    if (msg.includes('login') || msg.includes('password') || msg.includes('reject') || msg.includes('credential')) {
      hint = '（账号或密码错误，请检查 sa 密码）';
    } else if (msg.includes('econnrefused') || msg.includes('etimedout') || msg.includes('timeout')) {
      hint = '（无法连接到服务器，请确认 SQL Server 正在运行且防火墙未拦截 1433 端口）';
    } else if (msg.includes('ename') || msg.includes('enotfound')) {
      hint = '（找不到主机，请检查服务器地址是否正确）';
    } else if (msg.includes('encrypt') || msg.includes('tls') || msg.includes('ssl')) {
      hint = '（TLS 加密协商失败，请确认 SQL Server 网络配置）';
    } else if (msg.includes('does not exist')) {
      hint = '（数据库不存在，请确认账套名称）';
    }
    sendJSON(res, 200, { ok: false, error: (e.message || '未知错误').slice(0, 200), hint, server: (CUR_CONFIG || CONFIG.db).server, database: b.database || (CUR_CONFIG || CONFIG.db).database });
  }
}

// 易助的自定义字段是各表 960–995 号段（自定文字/自定数字/预留）。
// 目标列只允许写这一段，避免覆盖 JDB004 这类系统默认字段。
function isCustomColumn(col) {
  const m = String(col || '').trim().match(/^([A-Za-z][A-Za-z0-9_]*?)(\d{3})$/);
  if (!m) return false;
  const n = Number(m[2]);
  return n >= 960 && n <= 995;
}

async function handleMeta(req, res) {
  let p, docs, srcs;
  // 切换账套/服务器瞬间连接池可能处于重建窗口：连接类错误时强制开新池，最多重试 6 次
  // 快连模式：连接类错误仅做 1 次快速重连（300ms），避免启动时 6×2s 傻等
  const connErr = m => /Connection|ECONNCLOSED|ECONNRESET|database|验证|login|lock/i.test(m||'');
  let lastErr = null;
  // 快连模式：首连成功就立即返回，不做任何重试等待。仅对瞬时半死池做 1 次快速重连（300ms）。
  // 这样启动时能瞬间连通，避免 6×2s 傻等。
  for (let attempt = 0; attempt < 2; attempt++) {
    let usedPool = null;
    try {
      usedPool = await getPool();
      p = usedPool;
      docs = await sqlgen.scanDocs(p); srcs = await sqlgen.scanSrcs(p); lastErr = null; break;
    } catch (e) {
      lastErr = e;
      if (!connErr(e.message)) throw e;
      // 只在“失败的池仍是当前池”时才重置，避免切换账套后把新池误关掉
      if (!usedPool || usedPool === pool) await resetPool();
      if (attempt < 1) await new Promise(r => setTimeout(r, 300));
    }
  }
  if (lastErr) return sendJSON(res, 500, { error: '数据库连接失败: ' + lastErr.message });
  const srcAllCols = {}, tgtAllCols = {};
  const srcIds = srcs.map(x => x.id), tgtIds = docs.map(x => x.sub);
  // 分批列扫描：SQL Server 单语句参数上限约 2100，但大批量 bind 容易触发
  // "@0 未声明" 一类绑定问题。按 500 个/批切分，既稳又快。
  const COL_SCAN_SQL = "SELECT t.name tbl, c.name col, c.max_length maxLen, CONVERT(varchar(200),s.value) [desc] FROM sys.columns c JOIN sys.tables t ON c.object_id=t.object_id LEFT JOIN sys.extended_properties s ON s.major_id=t.object_id AND s.minor_id=c.column_id AND s.name=N'MS_Description' WHERE";
  const CHUNK = 500;
  async function scanColsBatch(idList, extraWhere, collector) {
    for (let off = 0; off < idList.length; off += CHUNK) {
      const part = idList.slice(off, off + CHUNK);
      const r = p.request();
      part.forEach((id, i) => r.input('p' + i, sql.NVarChar, id));
      const where = ' t.name IN (' + part.map((_, i) => '@p' + i).join(',') + ')' + (extraWhere ? ' AND ' + extraWhere : '');
      const rr = await r.query(COL_SCAN_SQL + where + " ORDER BY t.name, c.column_id");
      for (const row of rr.recordset) collector(row);
    }
  }
  if (srcIds.length) await scanColsBatch(srcIds, null, (row) => { (srcAllCols[row.tbl] = srcAllCols[row.tbl] || []).push({ col: row.col, maxLen: row.maxLen, desc: row.desc }); });
  if (tgtIds.length) await scanColsBatch(tgtIds, 'c.column_id>=4', (row) => { const k = docs.find(d => d.sub === row.tbl)?.id; if (k) (tgtAllCols[k] = tgtAllCols[k] || []).push({ col: row.col, maxLen: row.maxLen, desc: row.desc, custom: isCustomColumn(row.col) }); });
  CUR_DOCS = docs; CUR_SRCS = srcs;
  // 只排除同一单据家族（头/单/选配），不按业务流向排除下游：
  // 只要字段能关联、数据能流通，反向直接取值也允许。
  const srcExcluded = {};
  for (const d of docs) {
    const famEx = docs.filter(x => x.id !== d.id && sameFamily(x.id, d.id)).map(x => x.id);
    if (famEx.length) srcExcluded[d.id] = famEx;
  }
  // 返回真实 DB_NAME()，避免“界面显示 DSB、实际连着 XBK”
  const actualDb = (await poolDbName(p)) || (CUR_CONFIG || CONFIG.db).database;
  sendJSON(res, 200, { docs, srcs, srcAllCols, tgtAllCols, srcExcluded, currentDb: actualDb, server: (CUR_CONFIG || CONFIG.db).server, user: (CUR_CONFIG || CONFIG.db).user || '', password: (CUR_CONFIG || CONFIG.db).password || '', hasPassword: !!(CUR_CONFIG || CONFIG.db).password });
}

// 检测同表已启用的 ERP 触发器是否写目标列。
// ERP 触发器分两类：保存触发（AFTER INSERT/UPDATE）与审核触发（审核动作时触发）。
// 工具触发器形如 UPDATE b SET b.<col>，用别名 b，按定义排除，不能按名称 trg_ 排除（ERP 也可能用 trg_）。
const FIELD_DICT_CACHE = new Map();
async function handleFieldDicts(req, res) {
  try {
    const p = await ensurePoolDb((CUR_CONFIG || CONFIG.db).database);
    const cfg = CUR_CONFIG || CONFIG.db;
    const key = (cfg.server || '') + '|' + (cfg.database || '') + '|' + chainBuilder.REGISTRY_VERSION;
    const hit = FIELD_DICT_CACHE.get(key);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return sendJSON(res, 200, hit.data);
    const reg = await getChainRegistry();
    const hints = [...new Set(Object.values(fieldDict.FIELD_HINTS).flat())];
    const byHint = {};
    if (hints.length) {
      const req = p.request();
      hints.forEach((h, i) => req.input('h' + i, sql.NVarChar, h));
      const r = await req.query(
        `SELECT t.name tbl,c.name col,CONVERT(varchar(200),ep.value) d,SUM(pr.rows) n
         FROM sys.columns c JOIN sys.tables t ON c.object_id=t.object_id
         JOIN sys.partitions pr ON pr.object_id=t.object_id AND pr.index_id IN (0,1)
         LEFT JOIN sys.extended_properties ep ON ep.major_id=t.object_id AND ep.minor_id=c.column_id AND ep.name=N'MS_Description'
         WHERE t.is_ms_shipped=0 AND ep.value IN (${hints.map((_, i) => '@h' + i).join(',')})
         GROUP BY t.name,c.name,CONVERT(varchar(200),ep.value)`
      );
      for (const row of r.recordset) (byHint[row.d] = byHint[row.d] || []).push(row);
    }
    const q = x => '[' + String(x).replace(/]/g, ']]') + ']';
    const sampleMemo = new Map();
    async function sample(tbl, col) {
      const mk = tbl + '.' + col;
      if (sampleMemo.has(mk)) return sampleMemo.get(mk);
      let out = [];
      try {
        out = (await p.request().query(
          `SELECT TOP 30 CAST(${q(col)} AS nvarchar(100)) v,COUNT(*) n
           FROM [dbo].${q(tbl)}
           WHERE ${q(col)} IS NOT NULL AND CAST(${q(col)} AS nvarchar(100))<>N''
           GROUP BY CAST(${q(col)} AS nvarchar(100)) ORDER BY n DESC`
        )).recordset;
      } catch (_) {}
      const vals = out.map(x => String(x.v));
      sampleMemo.set(mk, vals);
      return vals;
    }
    const sections = [];
    for (const [name, codeMap] of Object.entries(fieldDict.DICT)) {
      const codes = Object.entries(codeMap);
      if (name === 'Source') {
        sections.push({ name, codeCount: codes.length, status: 'special', codes: reg.sourceCodes, columns: [], binding: null });
        continue;
      }
      if (name === 'TableID') {
        const matched = codes.filter(([c]) => !!reg.docs[c]).length;
        sections.push({
          name, codeCount: codes.length,
          status: matched === codes.length ? 'bound' : (matched ? 'partial' : 'no-match'),
          coverage: codes.length ? matched / codes.length : null,
          columns: [], binding: null,
          codes: codes.map(([code, label]) => ({ code, label, exists: !!reg.docs[code] })),
          unmatched: codes.filter(([c]) => !reg.docs[c]).map(([c]) => c)
        });
        continue;
      }
      const cand = [];
      for (const h of (fieldDict.FIELD_HINTS[name] || [])) for (const row of (byHint[h] || [])) cand.push(row);
      const seen = new Set(), columns = [];
      for (const c of cand) {
        const k = c.tbl + '.' + c.col;
        if (seen.has(k)) continue;
        seen.add(k);
        const vals = await sample(c.tbl, c.col);
        const labelSet = new Set(Object.values(codeMap));
        const isMatch = v => Object.prototype.hasOwnProperty.call(codeMap, v) || labelSet.has(v);
        const good = vals.filter(isMatch);
        const bad = vals.filter(v => !isMatch(v));
        columns.push({
          table: c.tbl, column: c.col, desc: c.d, rows: Number(c.n || 0),
          distinct: vals.length, matched: good.length,
          coverage: vals.length ? good.length / vals.length : null,
          values: vals.slice(0, 10), unmatched: bad.slice(0, 20)
        });
      }
      columns.sort((a, b) => (b.coverage ?? -1) - (a.coverage ?? -1) || b.matched - a.matched || b.rows - a.rows);
      const best = columns.find(c => c.coverage === 1) || columns[0] || null;
      sections.push({
        name, codeCount: codes.length, columns, binding: best,
        status: !columns.length ? 'no-column' : (best && best.coverage === 1 ? 'bound' : (best && best.coverage > 0 ? 'partial' : 'no-match')),
        coverage: best ? best.coverage : null,
        codes: codes.map(([code, label]) => ({ code, label })),
        unmatched: best ? best.unmatched : []
      });
    }
    const data = {
      ok: true, database: cfg.database, version: chainBuilder.REGISTRY_VERSION,
      generatedAt: new Date().toISOString(),
      sections,
      accountingSourceCodes: (reg.unknownSourceCodes || []).map(x => ({
        code: x.code, label: fieldDict.ACCOUNTING_SOURCE_CODES.has(x.code) ? '会计专用（待补）' : '未收录'
      }))
    };
    FIELD_DICT_CACHE.set(key, { at: Date.now(), data });
    sendJSON(res, 200, data);
  } catch (e) { sendJSON(res, 500, { error: '字段字典核对失败: ' + e.message }); }
}

async function detectTrigConflict(pool, tbl, tgtCol) {
  try {
    const r = await pool.request().input('t', sql.NVarChar, tbl)
      .query("SELECT o.name, m.definition [sql] FROM sys.triggers o JOIN sys.sql_modules m ON m.object_id=o.object_id WHERE o.parent_id=OBJECT_ID(@t) AND o.is_disabled=0");
    const conflicts = [];
    const tgt = String(tgtCol || '').toUpperCase();
    for (const row of r.recordset) {
      const def = String(row.sql || '');
      if (/UPDATE\s+b\s+SET\s+b\./i.test(def)) continue; // 工具自建触发器
      const up = def.toUpperCase();
      const event = /FOR\s+INSERT/.test(up) ? 'INSERT' : (/FOR\s+UPDATE/.test(up) ? 'UPDATE' : 'OTHER');
      const kind = /审核|AUDIT/.test(up) ? 'audit' : (event === 'UPDATE' ? 'save' : 'other');
      const setCols = [...up.matchAll(/\bSET\s+(?:\[?[A-Z0-9_]+\]?\.)?\[?([A-Z0-9_]+)\]?\s*=/g)].map(m => m[1]);
      if (setCols.includes(tgt)) conflicts.push({ trigName: row.name, col: tgtCol, event, kind });
    }
    return conflicts;
  } catch (e) {
    dbg('[conflict] detect failed: ' + e.message);
    return [];
  }
}

function conflictLabel(c) {
  return (c.kind === 'audit' ? '审核触发' : (c.kind === 'save' ? '保存触发' : '系统触发')) + ' ' + c.trigName;
}


async function pkColumns(p, table) {
  try {
    const r = await p.request().input('t', sql.NVarChar, table)
      .query("SELECT c.name FROM sys.index_columns ic JOIN sys.indexes i ON ic.object_id=i.object_id AND ic.index_id=i.index_id JOIN sys.columns c ON ic.object_id=c.object_id AND ic.column_id=c.column_id WHERE i.is_primary_key=1 AND ic.object_id=OBJECT_ID(@t) ORDER BY ic.key_ordinal");
    return r.recordset.map(x => x.name);
  } catch (_) { return []; }
}

async function columnType(p, table, col) {
  try {
    const r = await p.request().input('t', sql.NVarChar, table).input('c', sql.NVarChar, col)
      .query("SELECT TYPE_NAME(c.system_type_id) typ FROM sys.columns c JOIN sys.tables t ON c.object_id=t.object_id WHERE t.name=@t AND c.name=@c");
    return (r.recordset[0] && r.recordset[0].typ) || '';
  } catch (_) { return ''; }
}
function typeFamily(typ) {
  const t = String(typ || '').toLowerCase();
  if (/char|text/.test(t)) return 'text';
  if (/int|decimal|numeric|money|float|real|bit/.test(t)) return 'number';
  if (/date|time/.test(t)) return 'date';
  if (/uniqueidentifier/.test(t)) return 'guid';
  return 'other';
}
function typeWarningFor(tgtTable, tgtCol, tgtType, srcId, srcCol, srcType) {
  const tf = typeFamily(tgtType), sf = typeFamily(srcType);
  if (tf === sf || !tf || !sf) return '';
  if ((tf === 'number' || tf === 'date') && sf === 'text') {
    return '类型提示：目标 ' + tgtTable + '.' + tgtCol + ' 是 ' + tgtType + '，来源 ' + srcId + '.' + srcCol + ' 是 ' + srcType + '，文本不是纯数字/日期时执行会失败。';
  }
  if (tf === 'number' && sf === 'date') {
    return '类型提示：目标 ' + tgtTable + '.' + tgtCol + ' 是数值，来源 ' + srcId + '.' + srcCol + ' 是日期，转换可能失败。';
  }
  return '';
}

async function verifyColsForTrig(p, doc, tgtCol, srcTable, srcValCol) {
  const c1 = await p.request().input('t', sql.NVarChar, doc.sub).input('c', sql.NVarChar, tgtCol)
    .query('SELECT 1 AS ok FROM sys.columns c JOIN sys.tables t ON c.object_id=t.object_id WHERE t.name=@t AND c.name=@c');
  if (!c1.recordset.length) throw new Error('目标列 [' + tgtCol + '] 在表 ' + doc.sub + ' 中不存在');
  if (srcValCol && srcTable) {
    const c2 = await p.request().input('t', sql.NVarChar, srcTable).input('c', sql.NVarChar, srcValCol)
      .query('SELECT 1 AS ok FROM sys.columns c JOIN sys.tables t ON c.object_id=t.object_id WHERE t.name=@t AND c.name=@c');
    if (!c2.recordset.length) throw new Error('来源列 [' + srcValCol + '] 在表 ' + srcTable + ' 中不存在');
  }
}

// 单据 id 前缀匹配：判断某 id 是否属于某"单据家族"（头档+单身+选配+变更...）
// 例：'DCSIBA' 家族 = DCSIBA/DCSIBB/DCSIBC/DCSICB... 简化为前 4 字符匹配
// 子档家族映射：头档 id → 同家族的所有子档 id（手维护，避免前缀误判）
// 例：DCSIBA(订单单头) 家族 = [DCSIBA, DCSIBB(单身), DCSIBC(选配)]
const FAMILY = {
  DCSHAA: ['DCSHAA','DCSHAB'],           // 询价：头+单
  DCSHBA: ['DCSHBA','DCSHBB'],           // 请购：头+单
  DCSHCA: ['DCSHCA','DCSHCB','DCSHCC'],  // 采购底稿：头+单+子单
  DCSHDA: ['DCSHDA','DCSHDB'],          // 采购单：头+单
  DCSHEA: ['DCSHEA','DCSHEB','DCSHEC'], // 核价单
  DCSHFA: ['DCSHFA','DCSHFB'],          // 采购变更单
  DCSIAA: ['DCSIAA','DCSIAB','DCSIAC','DCSIAD'], // 报价单
  DCSIBA: ['DCSIBA','DCSIBB','DCSIBC'], // 订单
  DCSICA: ['DCSICA','DCSICB','DCSICC'], // 订单变更
  DCSDAA: ['DCSDAA','DCSDAB','DCSDAC'], // 订单合同
  DCSIDA: ['DCSIDA','DCSIDB','DCSIDC'], // 订单合同(另一档)
  JSKJCA: ['JSKJCA','JSKJCB'],          // 收料单
  JSKJDA: ['JSKJDA','JSKJDB'],          // 进货单
  JSKJEA: ['JSKJEA','JSKJEB'],          // 验退退出单
  JSKJFA: ['JSKJFA','JSKJFB'],          // 进货退出单
  JSKKAA: ['JSKKAA','JSKKAB'],          // 借出单
  JSKKBA: ['JSKKBA','JSKKBB'],          // 借出还入单
  JSKKEA: ['JSKKEA','JSKKEB','JSKKEC'], // 销货单
  JSKKFA: ['JSKKFA','JSKKFB'],          // 销退单
  JSKKFC: ['JSKKFC','JSKKFD','JSKKFE'], // 到款核销
  JSKLHA: ['JSKLHA','JSKLHB'],          // 入库单
  JSKLIA: ['JSKLIA','JSKLIB'],          // 出库单
  QMSMCA: ['QMSMCA','QMSMCB'],          // 委外进货检验
  QMSMBA: ['QMSMBA','QMSMBB'],          // 委外进货收料
  QMSMFA: ['QMSMFA','QMSMFB'],          // 进货检验
  QMSMDA: ['QMSMDA','QMSMDB'],          // 委外进货验退退回
  QMSMAA: ['QMSMAA','QMSMAB'],          // 生产检验
  SGMRCA: ['SGMRCA','SGMRCB','SGMRCC'], // 生产入/出库
  SGMRAA: ['SGMRAA','SGMRAB','SGMRAC','SGMRAD'], // 工单
  SGMRBA: ['SGMRBA','SGMRBB','SGMRBC','SGMRBD'], // 领/退料
  SGMREA: ['SGMREA','SGMREB','SGMREC'], // 委外单
  SGMRFA: ['SGMRFA','SGMRFB','SGMRFC','SGMRFD'], // 送/退料
  SGMRGB: ['SGMRGB','SGMRGC'],          // 委外进/退货
  SGMRLA: ['SGMRLA','SGMRLB'],          // 副产品入库
  YSFGGA: ['YSFGGA','YSFGGB'],          // 销售开票
  YSFGAA: ['YSFGAA','YSFGAB'],          // 其他应收
  YSFGEA: ['YSFGEA','YSFGEB'],          // 应收开账
  YSFGDA: ['YSFGDA','YSFGDB','YSFGDC'], // 收款单
  YSFGHA: ['YSFGHA','YSFGHB','YSFGHC'], // 收款核销单
  YSFGNA: ['YSFGNA','YSFGNB'],          // 其他应付
  YSFGQA: ['YSFGQA','YSFGQB','YSFGQC'], // 付款单
  YSFGRA: ['YSFGRA','YSFGRB'],          // 应付开账
  YSFGSA: ['YSFGSA','YSFGSB','YSFGSC','YSFGSD'], // 采购发票
  YSFGTA: ['YSFGTA','YSFGTB','YSFGTC'], // 付款核销单
  YYSOBA: ['YYSOBA','YYSOBB'],          // 销项凭证
};
// 反向索引：子档 → 家族 id
const _famRev = {};
for (const [head, members] of Object.entries(FAMILY)) {
  for (const m of members) _famRev[m] = head;
}
// 判断两个 id 是否属于同一业务单据家族（精确匹配，无前缀误判）
function sameFamily(a, b) {
  if (!a || !b) return false;
  const fa = _famRev[a] || a;
  const fb = _famRev[b] || b;
  return fa === fb;
}

// ===== 自动链式取值检测（合并自 autochain_detect.js）=====
const AUTO_CHAIN = {
  'JSKLOA': { mid: 'TPADEA', midKey: 'DEA001', midWh: 'DEA008', srcWh: 'LOA002' }
};
async function detectAutoChains(pool, db) {
  if (_autoChainCache && _autoChainCache.db === db) return _autoChainCache.chains;

  const chains = {};
  try {
    // 找所有含"仓库"维度列的中间表
    const whTables = await pool.request().query(
      "SELECT t.name AS tbl, c.name AS whCol, " +
      "CONVERT(varchar(60), ep.value) AS whDesc, " +
      "(SELECT c2.name FROM sys.columns c2 WHERE c2.object_id=t.object_id AND c2.column_id=1) AS keyCol " +
      "FROM sys.columns c " +
      "JOIN sys.tables t ON c.object_id=t.object_id " +
      "LEFT JOIN sys.extended_properties ep ON ep.major_id=t.object_id AND ep.minor_id=c.column_id AND ep.name=N'MS_Description' " +
      "WHERE t.is_ms_shipped=0 AND c.column_id >= 2 " +
      "AND (CONVERT(varchar(60),ep.value) LIKE N'%仓库%' OR CONVERT(varchar(60),ep.value) LIKE N'%主仓%') " +
      "ORDER BY t.name"
    );

    // 所有来源表（库存/领料/物料类）
    const srcTables = await pool.request().query(
      "SELECT t.name AS tbl, " +
      "(SELECT c.name FROM sys.columns c WHERE c.object_id=t.object_id AND c.column_id=1) AS c1, " +
      "(SELECT c.name FROM sys.columns c WHERE c.object_id=t.object_id AND c.column_id=2) AS c2, " +
      "CONVERT(varchar(60), ep2.value) AS tblDesc " +
      "FROM sys.tables t " +
      "LEFT JOIN sys.extended_properties ep2 ON ep2.major_id=t.object_id AND ep2.minor_id=0 AND ep2.name=N'MS_Description' " +
      "WHERE t.is_ms_shipped=0 ORDER BY t.name"
    );

    const candidates = whTables.recordset;

    for (const st of srcTables.recordset) {
      if (!st.tbl || !st.c1 || !st.c2) continue;
      const tblDesc = st.tblDesc || '';
      // 来源表描述含库存/领料/物料/仓库类才进入匹配
      if (!/库存|领料|物料|仓库|主仓|数量/.test(tblDesc)) continue;
      // c1 后缀 001（品号键）
      if (st.c1.slice(-3) !== '001') continue;

      for (const cand of candidates) {
        if (!cand.tbl || !cand.keyCol || !cand.whCol) continue;
        if (cand.keyCol.slice(-3) !== '001') continue;
        const whDescMatch = /仓库|主仓/.test(cand.whDesc || '');
        if (!whDescMatch) continue;

        chains[st.tbl] = {
          mid: cand.tbl,
          midKey: cand.keyCol,
          midWh: cand.whCol,
          srcWh: st.c2
        };
        break;
      }
    }

    _autoChainCache = { db, chains };
    if (Object.keys(chains).length > 0) {
      console.log('[autoChain] detected: ' + JSON.stringify(chains));
    }
  } catch (e) {
    console.log('[autoChain] detect error: ' + e.message);
  }
  return chains;
}

async function getEffectiveChainDyn(chain, srcId, srcValCol, pool, CUR_SRCS) {
  if (chain && chain.src2Id) return chain;

  // 尝试 DB 自动检测（pool.database 是 mssql pool 的属性）
  let detected = null;
  try {
    const db = (pool && pool.options && pool.options.database) || null;
    const chains = await detectAutoChains(pool, db);
    if (chains[srcId]) detected = chains[srcId];
  } catch (e) {
    console.log('[autoChain] getEffectiveChainDyn error: ' + e.message);
  }

  if (detected) {
    return { src2Id: detected.mid, src2Key: detected.midKey, src2ValCol: detected.midWh, srcJoinKey: detected.srcWh, _auto: true };
  }

  // 回退白名单
  const autoC = AUTO_CHAIN[srcId];
  if (autoC && (srcValCol === 'LOA003' || srcValCol === 'LOA004')) {
    return { src2Id: autoC.mid, src2Key: autoC.midKey, src2ValCol: autoC.midWh, srcJoinKey: autoC.srcWh, _white: true };
  }
  return null;
}
async function getEffectiveChain(chain, srcId, srcValCol, CUR_SRCS, pool) {
  if (chain && chain.src2Id) return chain;
  const detected = await getEffectiveChainDyn(chain, srcId, srcValCol, pool, CUR_SRCS);
  if (detected) return detected;
  const autoC = AUTO_CHAIN[srcId];
  if (autoC && (srcValCol === 'LOA003' || srcValCol === 'LOA004')) {
    return { src2Id: autoC.mid, src2Key: autoC.midKey, src2ValCol: autoC.midWh, srcJoinKey: autoC.srcWh };
  }
  return null;
}

async function handleClearColumn(req, res) {
  const b = JSON.parse(await readBody(req));
  const docs = CUR_DOCS || DOC_ITEMS;
  const doc = (docs || []).find(d => d.id === b.docId);
  const col = String(b.tgtCol || '').trim();
  if (!doc) return sendJSON(res, 400, { error: '目标单据不存在' });
  if (!/^[A-Za-z0-9_]+$/.test(col)) return sendJSON(res, 400, { error: '目标字段不合法' });
  if (!isCustomColumn(col)) return sendJSON(res, 400, { error: '系统默认字段不允许清除，只能清除自定义字段（960–995）' });
  const p = await ensurePoolDb((CUR_CONFIG || CONFIG.db).database);
  const meta = (await p.request()
    .input('t', sql.NVarChar, doc.sub)
    .input('c', sql.NVarChar, col)
    .query("SELECT OBJECT_SCHEMA_NAME(t.object_id) sch FROM sys.tables t JOIN sys.columns c ON c.object_id=t.object_id WHERE t.name=@t AND c.name=@c")
  ).recordset[0];
  if (!meta) return sendJSON(res, 404, { error: '目标字段 ' + doc.sub + '.' + col + ' 不存在' });
  const q = v => '[' + String(v).replace(/]/g, ']]') + ']';
  const table = q(meta.sch || 'dbo') + '.' + q(doc.sub);
  const column = q(col);
  const countRow = (await p.request().query(
    "SELECT COUNT_BIG(1) AS n FROM " + table + " WHERE " + column + " IS NOT NULL AND CAST(" + column + " AS nvarchar(max)) <> N''"
  )).recordset[0];
  const count = Number(countRow ? countRow.n : 0);
  if (!b.confirm) {
    return sendJSON(res, 200, { ok: true, preview: true, doc: doc.name, table: doc.sub, column: col, count });
  }
  if (count === 0) return sendJSON(res, 200, { ok: true, count: 0, affected: 0, message: '该列没有可清除的值' });
  const cfg = CUR_CONFIG || CONFIG.db;
  const backup = await backupDatabaseWithCleanup(p, cfg, 'clearColumn');
  if (!backup.ok) return sendJSON(res, 500, { error: '数据库备份失败，已中止清除: ' + backup.error, backupPath: backup.path, backupOk: false });
  const clearRes = await p.request().query(
    "UPDATE " + table + " SET " + column + "=NULL WHERE " + column + " IS NOT NULL AND CAST(" + column + " AS nvarchar(max)) <> N''"
  );
  const affected = (clearRes.rowsAffected || []).reduce((sum, n) => sum + Number(n || 0), 0);
  sendJSON(res, 200, { ok: true, count, affected, backupPath: backup.path, backupOk: backup.ok, removedOldBackups: backup.cleanup.removed });
}

async function handleRun(req, res) {
  const b = JSON.parse(await readBody(req));
  const { docId, tgtCol, srcId, srcValCol, partyKey, mode, confirm, force, chain, createTrigger, triggerTimeMode, mergeDisplay } = b;
  if (tgtCol && !isCustomColumn(tgtCol)) {
    return sendJSON(res, 400, { error: '系统默认字段不支持带值，请选择目标单据的自定义字段（960–995）' });
  }
  // 写操作前先确认真实连接库，避免“界面选 DSB、SQL 落到 XBK”
  try { await ensurePoolDb((CUR_CONFIG || CONFIG.db).database); }
  catch (e) { return sendJSON(res, 500, { error: '账套校验失败: ' + e.message }); }
  const isInvoiceDate = docId === 'YSFGSB';
  if (isInvoiceDate && (!tgtCol || !srcId || !srcValCol)) return sendJSON(res, 400, { error: '请选择目标列、来源档和来源值列' });
  if (!isInvoiceDate && docId && srcId && docId === srcId) {
    return sendJSON(res, 400, { error: '来源档不能与单据主表相同，请选择其他来源档。' });
  }
  if (CUR_DOCS === DOC_ITEMS || CUR_SRCS === SRC_ITEMS) {
    const p0 = await getPool();
    CUR_DOCS = await sqlgen.scanDocs(p0);
    CUR_SRCS = await sqlgen.scanSrcs(p0);
  }
  async function buildMapping(mapping, runMode, runForce) {
    const mTgtCol = String(mapping.tgtCol || '').trim();
    const mSrcId = String(mapping.srcId || '').trim();
    const mSrcValCol = String(mapping.srcValCol || '').trim();
    if (!mTgtCol || !mSrcId || !mSrcValCol) throw new Error('多字段映射缺少目标列、来源档或来源值列');
    if (!isCustomColumn(mTgtCol)) throw new Error('系统默认字段不支持带值，请选择自定义字段（960–995）');
    const targetDoc = CUR_DOCS.find(d => d.id === docId);
    if (!targetDoc) throw new Error('目标单据 ' + docId + ' 不存在');
    await verifyColsForTrig(await getPool(), targetDoc, mTgtCol, mSrcId, mSrcValCol);
    // 合并显示要读取并追加已有值，必须让底层查询包含“已有值”的行；
    // 否则目标列已有值时预览为 0 行、执行也不会追加。
    const effectiveForce = !!runForce || !!mergeDisplay;
    let out;
    if (isInvoiceDate) {
      const p0 = await getPool();
      const useMixedNumber = !mergeDisplay && mTgtCol === 'GSB960' && mSrcValCol === 'HDB001';
      const useMixedTime = !mergeDisplay && mTgtCol === 'GSB961' && mSrcValCol === 'HDB902';
      const useMergedTime = mergeDisplay && mTgtCol === 'GSB960' && mSrcValCol === 'HDB902';
      if (useMixedNumber || useMixedTime || useMergedTime) {
        out = (useMixedTime || useMergedTime)
          ? sqlgen.buildInvoiceMixedTimeSQL(mTgtCol, runMode, runForce)
          : sqlgen.buildInvoiceMixedNumberSQL(mTgtCol, runMode, runForce);
      } else {
        const reg = await getChainRegistry();
        const autoPaths = pruneInvoicePaths(resolvedChainPaths(reg, docId, mSrcId));
        if (!autoPaths.length) {
          const codes = await p0.request().query(
            "SELECT DISTINCT GSB003 AS code FROM dbo.YSFGSB WHERE ISNULL(GSB003,'') <> '' ORDER BY GSB003"
          );
          const shown = codes.recordset.map(x => x.code).join(', ') || '无来源数据';
          throw new Error('采购发票到 ' + mSrcId + ' 没有可用链路，当前发票来源代码: ' + shown);
        }
        out = autoPaths.length === 1
          ? sqlgen.buildChainSQL(docId, mTgtCol, mSrcValCol, runMode, runForce, autoPaths[0], reg.docs)
          : sqlgen.buildChainMultiSQL(docId, mTgtCol, mSrcValCol, runMode, runForce, autoPaths, reg.docs, {
              aggregateDistinct: !!mergeDisplay
            });
      }
    } else {
      const mappingChain = mapping.chain || (mSrcId === srcId ? chain : null);
      out = sqlgen.buildSQL(docId, mTgtCol, mSrcId, mSrcValCol, partyKey, runMode, effectiveForce, mappingChain, { docs: CUR_DOCS, srcs: CUR_SRCS });
      const aggregatePurchase = (docId === 'YSFGQB' || docId === 'YSFGQA') && (mSrcId === 'DCSHDA' || mSrcId === 'DCSHDB');
      let autoPaths = [];
      let autoRegistry = null;
      try {
        autoRegistry = await getChainRegistry();
        autoPaths = resolvedChainPaths(autoRegistry, docId, mSrcId);
      } catch (autoErr) {
        dbg('[autoChain] lookup failed: ' + autoErr.message);
      }
      const internalPath = autoPaths.length > 0 && autoPaths.every(path => path.length && path.every(edge => edge.internal));
      // 单跳适配边（重工单/委外变更等）方向与默认“单号键”不同，必须优先走注册表，
      // 否则会按来源单号错连，出现“有映射但预览 0 行”。
      const registryOneHop = autoPaths.length === 1 && autoPaths[0].length === 1 &&
        ['adapter', 'head-reference', 'field-override'].includes(autoPaths[0][0].link && autoPaths[0][0].link.status);
      if (!autoPaths.length && ['TPADEA'].includes(mSrcId)) {
        out.chainWarning = '来源是品号主档，但当前单据没有找到“主件品号→品号主档”的链路；直接按品号关联可能取到子件品名，请先补主档解析边。';
      }
      if (out.channelName === '默认键' || internalPath || registryOneHop) {
        try {
          if (autoPaths.length === 1) {
            out = sqlgen.buildChainSQL(docId, mTgtCol, mSrcValCol, runMode, effectiveForce, autoPaths[0], autoRegistry.docs);
          } else if (autoPaths.length > 1) {
            out = sqlgen.buildChainMultiSQL(docId, mTgtCol, mSrcValCol, runMode, effectiveForce, autoPaths, autoRegistry.docs, {
              aggregateDistinct: !!mergeDisplay || aggregatePurchase
            });
          }
        } catch (autoErr) {
          dbg('[autoChain] fallback to base: ' + autoErr.message);
          out.chainWarning = '自动链路不可用，已退回基础通道: ' + autoErr.message;
        }
      }
      // 单头 + 合并显示：一条单头会匹配多条单身，必须真正聚合，不能只靠 UPDATE JOIN。
      // 单身档（如 SGMRHB）也可能一张单头对应多条来源，不能因为没有 seqCol 就跳过聚合。
      if (mergeDisplay && autoPaths.length === 1 && autoRegistry && autoRegistry.docs) {
        try {
          const pk = await pkColumns(await getPool(), targetDoc.sub);
          if (pk.length) out = sqlgen.buildChainMergeSQL(docId, mTgtCol, mSrcValCol, runMode, effectiveForce, autoPaths[0], autoRegistry.docs, pk, '   ');
        } catch (mergeErr) {
          dbg('[headerMerge] fallback: ' + mergeErr.message);
          out.chainWarning = '表头合并聚合失败，已退回普通合并: ' + mergeErr.message;
        }
      }
    }
    if (!isInvoiceDate) {
      const pType = await getPool();
      const tType = await columnType(pType, targetDoc.sub, mTgtCol);
      const sType = await columnType(pType, mSrcId, mSrcValCol);
      if (tType && sType) out.typeWarning = typeWarningFor(targetDoc.sub, mTgtCol, tType, mSrcId, mSrcValCol, sType);
    }
    return out;
  }

  const extraMappings = Array.isArray(b.mappings)
    ? b.mappings.filter(m => m && (m.tgtCol || m.srcId || m.srcValCol))
    : [];
  const allMappings = [{ tgtCol, srcId, srcValCol, chain }, ...extraMappings];
  const targetNames = allMappings.map(m => String(m.tgtCol || '').trim()).filter(Boolean);
  if (new Set(targetNames).size !== targetNames.length) {
    return sendJSON(res, 400, { error: '多字段映射中存在重复目标列，请合并为一个映射' });
  }
  let builtResults;
  try {
    builtResults = [];
    for (const mapping of allMappings) builtResults.push(await buildMapping(mapping, mode, force));
  } catch (e) {
    return sendJSON(res, 400, { error: e.message });
  }
  let built = builtResults[0];
  const multiMappingNote = builtResults.length > 1
    ? allMappings.map(m => m.tgtCol + '←' + m.srcId + '.' + m.srcValCol).join('；')
    : '';

  if (built.channels && built.channels.length > 1) {
    // 通道优先级：单号键 > 单号+序号 > 默认键（品号）
    // 空表数据行数无意义，按通道名称优先级选择
    const chCount = built.channels.length;
    const priority = { '进货单关联采购源头': 9, '进货单头经单身关联采购单头': 8, '进货单头经单身关联采购底稿': 8, '检验分流': 7, '前置优先_计划兜底': 6, '计划来源单号键': 5, '计划编号键': 4, '单号键': 3, '单号+序号': 2, '默认键': 1 };
    const sorted = [...built.channels].sort((a, b) =>
      (priority[b.channelName] || 0) - (priority[a.channelName] || 0));
    built = sorted[0];
    // 传播 isFallback 标记（前置优先_计划兜底 通道用 LEFT JOIN + ISNULL 生成触发器）
    if (built.channelName === '前置优先_计划兜底' || built.channelName === '检验分流') built.isFallback = true;
    built.channelNote = '自动匹配通道: ' + built.channelName + '（优先级最高，共' + chCount + '个通道）';
    delete built.channels; // 避免前端误读
  }
  if (multiMappingNote) built.channelNote = (built.channelNote ? built.channelNote + ' | ' : '') + '多字段: ' + multiMappingNote;
  if (mergeDisplay) built.channelNote = (built.channelNote ? built.channelNote + ' | ' : '') + '合并显示: 目标值 + 本次值（重复值自动跳过）';
  // 通道切换后保留类型提示
  built.typeWarning = builtResults.map(x => x.typeWarning).filter(Boolean).join('；') || undefined;
  built.isHeaderMerge = builtResults.some(x => x.isHeaderMerge || x.isMergeAggregated);
  built.chainWarning = builtResults.map(x => x.chainWarning).filter(Boolean).join('；') || undefined;

  const p = await getPool();
  // 精确性守卫：同一目标行匹配多条来源行时，只有“值完全一致”才允许；不一致直接拒绝。
  if (!isInvoiceDate && !mergeDisplay) {
    const guardDoc = CUR_DOCS.find(d => d.id === docId);
    const guardPk = guardDoc ? await pkColumns(p, guardDoc.sub) : [];
    const checkBuilds = allMappings.length > 1 ? builtResults : [built];
    for (const cb of checkBuilds) {
      if (!cb.updateSql) continue;
      const dq = sqlgen.buildDuplicateCheckSql(cb.updateSql, guardPk);
      if (!dq) continue;
      try {
        const dr = await p.request().query(dq);
        const bad = dr.recordset.filter(r => Number(r.d) > 1);
        if (bad.length) {
          return sendJSON(res, 400, {
            error: '来源匹配多条且值不一致，无法保证精确取值。请改用带序号/仓库的唯一键，或使用聚合/合并显示。',
            duplicates: bad.slice(0, 10)
          });
        }
        if (dr.recordset.length) dbg('[run] 来源多行但值一致，可安全填入: ' + dr.recordset.length + ' 组');
      } catch (e) { dbg('[run] duplicate check skipped: ' + e.message); }
    }
  }
  if (!confirm) {
    const pr = await p.request().query(built.cntSql);
    const totalRows = pr.recordset[0].n; let sample = [];
    if (totalRows > 0) { const sr = await p.request().query(built.previewSql); sample = sr.recordset.slice(0, 50); }
    // 合并显示的真实语义：保留目标旧值，追加本次值，重复值跳过。
    // 预览必须展示执行后的最终值，而不是只展示来源值。
    if (mergeDisplay) {
      const mergeText = (current, next, sep) => {
        if (next === null || next === undefined || String(next) === '') return current;
        const c = (current === null || current === undefined) ? '' : String(current);
        const n = String(next);
        if (!c) return n;
        if ((' ' + c).includes(' ' + n)) return c;
        return c + sep + n;
      };
      sample = sample.map(row => ({ ...row, '应带': mergeText(row['现值'], row['应带'], '   ') }));
    }
    return sendJSON(res, 200, { preview: true, mappingCount: builtResults.length, totalRows, partyNote: built.partyNote, joins: built.joins, channelNote: built.channelNote || '', chainNote: built.chainNote || '', typeWarning: built.typeWarning || undefined, chainWarning: built.chainWarning || undefined, mergeNote: mergeDisplay ? (built.isHeaderMerge ? '合并显示：表头聚合来源值后追加到旧值' : '合并显示：保留旧值，追加本次值（重复值跳过）') : undefined, previewSql: built.previewSql, updateSql: built.updateSql, updateSqls: built.updateSqls, sample, note: mergeDisplay ? '合并显示（保留旧值+本次值）' : (force ? '强制覆盖(实时最新)' : (mode === 'fix' ? '纠正错值' : '只填空(幂等)')) });
  }

  const cfg = CUR_CONFIG || CONFIG.db;
  const backup = await backupDatabaseWithCleanup(p, cfg, 'handleRun');
  const bp = backup.path;
  if (!backup.ok) {
    return sendJSON(res, 500, { error: '数据库备份失败，已中止执行（未写库）: ' + backup.error, backupPath: bp, backupOk: false });
  }
  const doc = CUR_DOCS.find(d => d.id === docId);
  const tblName = 'dbo.' + doc.sub;
  const targetCols = new Set(allMappings.map(m => String(m.tgtCol).toUpperCase()));
  const trigRows = await p.request().input('t', sql.NVarChar, tblName).query(
    "SELECT o.name, m.definition sql FROM sys.triggers o JOIN sys.sql_modules m ON m.object_id=o.object_id WHERE o.parent_id=OBJECT_ID(@t) AND o.is_disabled=0"
  );
  // 只禁用“确实写目标列”的触发器；ERP 的其它保存/审核触发器继续正常运行。
  const enTrigs = trigRows.recordset
    .filter(r => sqlgen.triggerTargetColumns(r.sql).some(c => targetCols.has(String(c).toUpperCase())))
    .map(r => r.name);
  let affectedRows = 0;
  let clearedRows = 0;
  let updateSqls = builtResults.flatMap(builtUpdateSqls).filter(Boolean);
  if (mergeDisplay && !built.isHeaderMerge) updateSqls = updateSqls.map(sql => sqlgen.appendUpdateSql(sql, '   '));
  let tx = null;
  let after = null;
  // 禁用/清空/更新/恢复放在同一个事务里：进程崩溃或连接断开时 SQL Server 会整体回滚，
  // 不会留下“ERP 触发器被永久禁用”或“旧值已清但新值未写”的状态。
  try {
    tx = new sql.Transaction(p);
    await tx.begin();
    for (const tn of enTrigs) { await new sql.Request(tx).query("DISABLE TRIGGER [dbo].[" + tn + "] ON [dbo].[" + doc.sub + "]"); }
    if (force && !mergeDisplay) {
      const cols = [...new Set(allMappings.map(m => String(m.tgtCol)))];
      for (const col of cols) {
        const q = '[' + col.replace(/]/g, ']]') + ']';
        const cr = await new sql.Request(tx).query('UPDATE [dbo].[' + doc.sub + '] SET ' + q + "=NULL WHERE " + q + " IS NOT NULL AND CAST(" + q + " AS nvarchar(max)) <> N''");
        clearedRows += (cr.rowsAffected || []).reduce((sum, n) => sum + Number(n || 0), 0);
      }
    }
    for (const updateSql of updateSqls) {
      const ur = await new sql.Request(tx).query(updateSql);
      affectedRows += (ur.rowsAffected || []).reduce((sum, n) => sum + Number(n || 0), 0);
    }
    for (const tn of enTrigs) { await new sql.Request(tx).query("ENABLE TRIGGER [dbo].[" + tn + "] ON [dbo].[" + doc.sub + "]"); }
    await tx.commit();
    dbg('[handleRun] UPDATE OK cleared=' + clearedRows + ' affected=' + affectedRows + ' statements=' + updateSqls.length + ' disabled=' + enTrigs.join(','));
  } catch (updErr) {
    if (tx) { try { await tx.rollback(); } catch (_) {} }
    dbg('[handleRun] UPDATE FAILED: ' + updErr.message);
    return sendJSON(res, 500, { error: '执行更新失败: ' + updErr.message, backupPath: bp, updateSql: built.updateSql, updateSqls: built.updateSqls });
  }
  try {
    const afterNo = doc.docNo || doc.colNo || doc.refCol || doc.keyCol;
    after = await p.request().query("SELECT TOP 20 b.[" + afterNo + "] docNo, b.[" + tgtCol + "] filled FROM [dbo].[" + doc.sub + "] b WHERE b.[" + tgtCol + "] IS NOT NULL AND CAST(b.[" + tgtCol + "] AS nvarchar(max))<>N'' ORDER BY b.[" + afterNo + "]");
  } catch (e) { dbg('[handleRun] after sample failed: ' + e.message); after = { recordset: [] }; }

  let triggerResult = null;

  if (createTrigger && docId === 'YSFGQB' && (srcId === 'DCSHDA' || srcId === 'DCSHDB')) {
    triggerResult = {
      ok: true,
      skipped: true,
      allowForce: false,
      note: '付款单身汇总依赖 YSFGQC 冲账行，已自动跳过触发器。请保存付款单后使用执行更新。'
    };
  }
  if (createTrigger && !triggerResult) {
    try {
      const mixedInvoiceNumber = isInvoiceDate && tgtCol === 'GSB960';
      const multiFieldTrigger = allMappings.length > 1;
      const effChain = await getEffectiveChain(chain, srcId, srcValCol, CUR_SRCS, p);
      const srcForVerify = effChain ? srcId : srcId;
      if (multiFieldTrigger) {
        for (const mapping of allMappings) await verifyColsForTrig(p, doc, mapping.tgtCol, null, null);
      } else {
        await verifyColsForTrig(p, doc, tgtCol, mixedInvoiceNumber ? null : srcForVerify, mixedInvoiceNumber ? null : srcValCol);
      }
      if (mixedInvoiceNumber && triggerTimeMode && triggerTimeMode !== 'none') {
        await verifyColsForTrig(p, doc, 'GSB961', null, null);
      }

      const trgName = 'trg_' + doc.sub + '_nb';

      // B 方案：检测同表已启用的系统触发器是否已在写目标列
      let conflicts = [];
      for (const target of [...new Set(allMappings.map(m => m.tgtCol))]) {
        conflicts.push(...await detectTrigConflict(p, doc.sub, target));
      }
      if (mixedInvoiceNumber && triggerTimeMode && triggerTimeMode !== 'none') {
        conflicts.push(...await detectTrigConflict(p, doc.sub, 'GSB961'));
      }
      conflicts = [...new Map(conflicts.map(c => [c.trigName + '|' + c.col, c])).values()];
      if (conflicts.length && !b.forceCreateTrigger) {
        // 默认跳过建触发器，但允许用户传 forceCreateTrigger=true 强制
        const conflictText = conflicts.map(c => conflictLabel(c) + ' 写 ' + c.col).join('；');
        triggerResult = { ok: true, skipped: true, allowForce: true, conflict: conflicts.map(c => c.trigName),
          conflictDetail: conflicts,
          note: 'ERP 触发器已写入目标列，为避免取值冲突已跳过建立工具触发器：' + conflictText + '。如确认需要可勾选强制创建。' };
        sendJSON(res, 200, { ok: true, mappingCount: builtResults.length, affected: affectedRows, cleared: clearedRows, backupPath: bp, backupOk: backup.ok, removedOldBackups: backup.cleanup.removed, sampleAfter: after.recordset, updateSql: built.updateSql, updateSqls: built.updateSqls, triggerResult });
        return;
      }
      if (conflicts.length && b.forceCreateTrigger) {
        dbg('[trig] force create despite conflict: ' + conflicts.map(c => c.trigName).join(','));
      }

      const pkCols = await p.request().input('t', sql.NVarChar, doc.sub).query("SELECT c.name FROM sys.index_columns ic JOIN sys.indexes i ON ic.object_id=i.object_id AND ic.index_id=i.index_id JOIN sys.columns c ON ic.object_id=c.object_id AND ic.column_id=c.column_id WHERE i.is_primary_key=1 AND ic.object_id=OBJECT_ID(@t) ORDER BY ic.key_ordinal");
      const pkNames = pkCols.recordset.map(r => r.name);
      if (pkNames.length === 0) throw new Error('表 ' + doc.sub + ' 没有主键，无法创建触发器');
      const pkJoin = pkNames.map(c => 'i.[' + c + ']=b.[' + c + ']').join(' AND ');
      // 注：pkJoin 用主键做 b/inserted 匹配（新增单据主键由 ERP 分配，正确）；
      // 单据主档关联列 refCol 用于 s2/s1 与 b 的 JOIN，已正确使用 doc.refCol

      // 触发器 JOIN 必须和实际 buildSQL 选中的通道保持一致
      let joinSql;
      const s1 = CUR_SRCS.find(x => x.id === srcId);
      const s1Key = s1 ? s1.key[0] : (srcId.slice(3, 6) + '001');
      if (effChain && effChain.src2Id) {
        const s2 = CUR_SRCS.find(x => x.id === effChain.src2Id);
        const s2Key = effChain.src2Key || (s2 ? s2.key[0] : (effChain.src2Id.slice(3, 6) + '001'));
        const srcWh = effChain.srcJoinKey || 'LOA002';
        const s2Wh = effChain.src2ValCol || 'DEA008';
        joinSql = 'JOIN [dbo].[' + srcId + '] s1 ON s1.' + s1Key + ' = b.' + (doc.refCol || doc.keyCol) +
          ' AND CAST(s1.' + srcWh + ' AS varchar(50)) = CAST(s2m.' + s2Wh + ' AS varchar(50))';
      } else {
        // 用 buildSQL 选中通道的 JOIN 条件（与预览/执行保持一致）
        const chJoins = built.joins || [];
        if (chJoins.length) {
          joinSql = 'JOIN [dbo].[' + srcId + '] s1 ON ' +
            chJoins.map(j => {
              // 来源表别名 s.→s1.；中间表别名 s2.→s2m.（与 chain2SqlForTrig 一致）
              return j.split('s2.').join('s2m.').replace(/\bs\./g, 's1.');
            }).join(' AND ');
        } else {
          joinSql = 'JOIN [dbo].[' + srcId + '] s1 ON s1.' + s1Key + ' = b.' + (doc.refCol || doc.keyCol);
        }
      }

      const finalValExpr = 's1.[' + srcValCol + ']';
      // 只在 INSERT 时触发（新增单据才带值）；UPDATE 不触发，避免 ERP 判定"异动"
      const trigWhere = "(b.[" + tgtCol + "] IS NULL OR CAST(b.[" + tgtCol + "] AS nvarchar(max))=N'')";
      // 触发器 SQL 里需要叠加主表 JOIN（built.mJoinSql），否则单号键通道的 s1 无法关联到主表维度
      const mJoinForTrig = built.mJoinSql || '';
      // 中间表 JOIN（chain2Sql）统一别名 s2m，且只在自动链式场景（chJoins 不含 s2m 引用）时出现一次
            
      const chJoinsHasS2m = (built.joins || []).some(j => j.includes('s2.')) || built.joins && built.joins.some(j => j.includes('s2m.'));
      const chain2ForTrig = !chJoinsHasS2m && (built.chain2Sql ? built.chain2Sql.replace(/\bs2\./g, 's2m.').replace(/\bs2 ON/g, 's2m ON') :
        (effChain && effChain.src2Id ? ' JOIN [dbo].[' + effChain.src2Id + '] s2m ON s2m.' + (effChain.src2Key || '') + ' = b.' + (doc.refCol || doc.keyCol) : ''));

      const chain2ForTrigStr = (typeof chain2ForTrig === 'string' ? chain2ForTrig : '');
      const MID_TBL_MAP = { '计划来源单号键': { tbl: 'SGMRIB', on: 's2m.RIB001 = b.RAA026' } };
      const chosenChName = built.channelName || '';
      const midSpec2 = MID_TBL_MAP[chosenChName];
      const midJoinForTrig = (chJoinsHasS2m && midSpec2) ? (' JOIN [dbo].[' + midSpec2.tbl + '] s2m ON ' + midSpec2.on) : '';

      // 前置优先_计划兜底：两条互斥路径用 LEFT JOIN + ISNULL，不能用 AND 连接
      //   前置路径：  s1.IBA001 = b.RAA011
      //   计划路径：  s2m.RIB001 = b.RAA026 → s2m.RIB004 → s1b.IBA001
      let trigSql;
      if (mergeDisplay) {
        const mergeBuilt = await buildMapping(allMappings[0], 'fill', true);
        trigSql = sqlgen.buildMultiFieldTriggerSQL(doc.sub, trgName, pkJoin,
          builtUpdateSqls(mergeBuilt).filter(Boolean).map(s => sqlgen.dedupeTriggerUpdate(s, doc.sub, pkNames)));
        dbg('[trig] 合并显示触发器 SQL: ' + trigSql);
      } else if (multiFieldTrigger) {
        const specialTimeMode = mixedInvoiceNumber && ['separate', 'combined'].includes(triggerTimeMode) ? triggerTimeMode : null;
        if (specialTimeMode) {
          const triggerStatements = [
            sqlgen.buildInvoiceMixedNumberTriggerUpdateSQL(doc.sub, tgtCol, pkJoin, specialTimeMode)
          ];
          for (const mapping of allMappings.slice(1)) {
            const triggerBuilt = await buildMapping(mapping, 'fill', !!force);
            triggerStatements.push(...builtUpdateSqls(triggerBuilt).map(sql => sqlgen.applyInsertedFilter(sqlgen.dedupeTriggerUpdate(sql, doc.sub, pkNames), pkJoin)));
          }
          trigSql = sqlgen.buildTriggerFromStatements(doc.sub, trgName, triggerStatements);
        } else {
          const triggerBuilds = [];
          for (const mapping of allMappings) triggerBuilds.push(await buildMapping(mapping, 'fill', !!force));
          trigSql = sqlgen.buildMultiFieldTriggerSQL(doc.sub, trgName, pkJoin,
            triggerBuilds.flatMap(builtUpdateSqls).filter(Boolean).map(s => sqlgen.dedupeTriggerUpdate(s, doc.sub, pkNames)));
        }
        dbg('[trig] 多字段触发器 SQL: ' + trigSql);
      } else if (mixedInvoiceNumber) {
        trigSql = sqlgen.buildInvoiceMixedNumberTriggerSQL(doc.sub, trgName, tgtCol, pkJoin, triggerTimeMode);
        dbg('[trig] 采购发票混合来源单号 SQL: ' + trigSql);
      } else {
        // 触发器统一复用预览/执行的 UPDATE SQL（普通通道、链路、兜底都一样），
        // 只额外加 inserted 过滤，避免触发器另拼 JOIN 与预览不一致。
        const trigBuilt = await buildMapping(allMappings[0], 'fill', !!force);
        const trigStatements = [];
        for (const u of builtUpdateSqls(trigBuilt).filter(Boolean)) {
          const guard = sqlgen.buildUniquenessGuard(u, pkJoin, pkNames, doc.sub + '.' + tgtCol);
          if (guard) trigStatements.push(guard);
          trigStatements.push(sqlgen.applyInsertedFilter(sqlgen.dedupeTriggerUpdate(u, doc.sub, pkNames), pkJoin));
        }
        trigSql = sqlgen.buildTriggerFromStatements(doc.sub, trgName, trigStatements, doc.sub + '.' + tgtCol);
        dbg('[trig] 统一触发器 SQL: ' + trigSql);
      }
      dbg('[trig] SQL: ' + trigSql);

      // 统一校验触发器 SQL 里 FROM/JOIN 引用的表都在当前账套存在，
      // 取代原先手工维护的 joinTables 列表（手工列表容易和生成逻辑脱节）。
      const referencedTables = [...new Set([...trigSql.matchAll(/(?:FROM|JOIN)\s+\[dbo\]\.\[([A-Za-z0-9_]+)\]/gi)].map(m => m[1]))];
      for (const jt of referencedTables) {
        const tchk = await p.request().input('t', sql.NVarChar, jt).query('SELECT OBJECT_ID(@t) AS id');
        if (!tchk.recordset[0].id) throw new Error('表 ' + jt + ' 在数据库 ' + cfg.database + ' 中不存在（触发器 SQL 引用了它）');
      }

      const allTriggers = (await p.request().input('t', sql.NVarChar, doc.sub).query(
        "SELECT o.name, m.definition sql FROM sys.triggers o JOIN sys.sql_modules m ON m.object_id=o.object_id WHERE o.parent_id=OBJECT_ID(@t)"
      )).recordset;
      // 只合并工具形态的触发器（UPDATE b SET b.），绝不按名字误删 ERP 触发器
      const existingTools = allTriggers.filter(t => /UPDATE\s+b\s+SET\s+b\./i.test(String(t.sql || '')));
      // 跨表重复：旧版把“写单头字段”的触发器挂在单身表上，会与当前单头触发器重复。
      // 只清理“目标表=当前目标表、写入列都在本次目标列内”的工具触发器；写 RBB* 单身字段的不动。
      const allToolTriggers = (await p.request().query(
        "SELECT o.name, OBJECT_NAME(o.parent_id) tbl, CONVERT(nvarchar(max),m.definition) sql FROM sys.triggers o JOIN sys.sql_modules m ON m.object_id=o.object_id WHERE o.parent_class=1"
      )).recordset.filter(t => /^trg_.+_(momo|nb)$/i.test(t.name));
      const targetTableOf = (sqlText) => {
        const m = String(sqlText || '').match(/\bFROM\s+\[dbo\]\.\[([A-Za-z0-9_]+)\]\s+b\b/i);
        return m ? m[1] : null;
      };
      const dupTools = allToolTriggers.filter(t => {
        if (t.tbl === doc.sub) return false;
        if (!/UPDATE\s+b\s+SET\s+b\./i.test(String(t.sql || ''))) return false;
        if (targetTableOf(t.sql) !== doc.sub) return false;
        const cols = sqlgen.triggerTargetColumns(t.sql).map(c => String(c).toUpperCase());
        return cols.length > 0 && cols.every(c => targetCols.has(c));
      });
      const mergedSql = existingTools.length
        ? sqlgen.mergeTriggerDefinitions(doc.sub, trgName, existingTools, trigSql, {
          mergeTargets: mergeDisplay ? [tgtCol] : [],
          replaceTargets: mergeDisplay ? [] : [tgtCol],
          separator: '   '
        })
        : trigSql;
      const triggerTx = new sql.Transaction(p);
      try {
        await triggerTx.begin();
        for (const old of existingTools) await new sql.Request(triggerTx).query('DROP TRIGGER [dbo].[' + old.name + ']');
        for (const old of dupTools) await new sql.Request(triggerTx).query('DROP TRIGGER [dbo].[' + old.name + ']');
        await new sql.Request(triggerTx).query(mergedSql);
        const verified = await new sql.Request(triggerTx).input('n', sql.NVarChar, trgName).query("SELECT OBJECT_ID(@n,'TR') AS id");
        if (!verified.recordset[0] || !verified.recordset[0].id) throw new Error('触发器创建后未找到 ' + trgName);
        await triggerTx.commit();
        let orderLast = false;
        try {
          if (await canSetTriggerLast(p, doc.sub, trgName)) {
            await p.request().query("EXEC sp_settriggerorder @triggername = N'" + String(trgName).replace(/'/g, "''") + "', @order = 'Last', @stmttype = 'INSERT'");
            orderLast = true;
          } else { dbg('[trig] ERP 已有 Last INSERT 触发器，保留原顺序'); }
        } catch (e2) { dbg('[trig] set order failed: ' + e2.message); }
        dbg('[trig] created OK ' + trgName + ' merged=' + existingTools.length + ' dupRemoved=' + dupTools.map(t => t.name).join(','));
        triggerResult = { ok: true, name: trgName, mergedExisting: existingTools.length, removedDuplicates: dupTools.map(t => t.name), orderLast, conflict: conflicts.length ? conflicts.map(c => c.trigName) : undefined, conflictDetail: conflicts.length ? conflicts : undefined, conflictNote: conflicts.length ? ('注意：' + conflicts.map(c => conflictLabel(c) + ' 写 ' + c.col).join('；')) : undefined };
      } catch (createErr) {
        try { await triggerTx.rollback(); } catch (_) {}
        dbg('[trig] CREATE FAILED: ' + createErr.message);
        triggerResult = { ok: false, error: '创建触发器失败: ' + createErr.message };
      }
    } catch (te) {
      dbg('[trig] outer error: ' + te.message + '\n' + te.stack);
      triggerResult = { ok: false, error: te.message };
    }
  }

  sendJSON(res, 200, { ok: true, mappingCount: builtResults.length, affected: affectedRows, cleared: clearedRows, backupPath: bp, backupOk: backup.ok, removedOldBackups: backup.cleanup.removed, sampleAfter: after.recordset, updateSql: built.updateSql, updateSqls: built.updateSqls, triggerResult });
}

// 触发器管理
// 品牌从奶蕉助手/Momo 演进到 N-B助手时，把旧工具触发器名后缀 _momo 原地改成 _nb。
// 只处理工具形态（UPDATE b SET b.）的触发器，不碰 ERP 自带触发器。
async function migrateLegacyTriggerNames(p) {
  const rows = (await p.request().query(
    "SELECT o.name, CONVERT(nvarchar(max),m.definition) sql FROM sys.triggers o JOIN sys.sql_modules m ON m.object_id=o.object_id WHERE o.parent_class=1"
  )).recordset.filter(t => /^trg_.+_momo$/i.test(t.name) && /UPDATE\s+b\s+SET\s+b\./i.test(String(t.sql || '')));
  for (const row of rows) {
    const oldName = row.name;
    const newName = oldName.replace(/_momo$/i, '_nb');
    try {
      const exists = await p.request().input('n', sql.NVarChar, newName).query('SELECT OBJECT_ID(@n, \'TR\') AS id');
      if (exists.recordset[0] && exists.recordset[0].id) {
        dbg('[trig] 已存在新名，跳过改名: ' + oldName + ' -> ' + newName);
        continue;
      }
      const esc = (s) => String(s).replace(/]/g, ']]');
      await p.request().query("EXEC sp_rename N'[dbo].[" + esc(oldName) + "]', N'" + esc(newName) + "', N'OBJECT';");
      dbg('[trig] 已改名: ' + oldName + ' -> ' + newName);
    } catch (e) {
      dbg('[trig] 改名失败 ' + oldName + ': ' + e.message);
    }
  }
  return rows.length;
}

async function trigList(req, res) { const p = await ensurePoolDb((CUR_CONFIG || CONFIG.db).database); const r = await p.request().query("SELECT o.name, OBJECT_NAME(o.parent_id) tbl, o.is_disabled [disabled], m.definition [sql] FROM sys.triggers o JOIN sys.sql_modules m ON m.object_id=o.object_id WHERE o.parent_class=1 ORDER BY o.name");
  // 为每个触发器自动生成中文说明
  const docNames = {};
  try {
    const dRes = await p.request().query("SELECT t.name, CONVERT(varchar(200), s.value) desc FROM sys.tables t LEFT JOIN sys.extended_properties s ON s.major_id=t.object_id AND s.minor_id=0 AND s.name=N'MS_Description' WHERE t.is_ms_shipped=0 AND t.name LIKE N'%B'");
    for (const row of dRes.recordset) if (row.desc) docNames[row.name] = row.desc;
  } catch (_) {}
  const tblDesc = {};
  try {
    const tRes = await p.request().query("SELECT t.name, CONVERT(varchar(200), s.value) desc FROM sys.tables t LEFT JOIN sys.extended_properties s ON s.major_id=t.object_id AND s.minor_id=0 AND s.name=N'MS_Description' WHERE t.is_ms_shipped=0");
    for (const row of tRes.recordset) if (row.desc) tblDesc[row.name] = row.desc;
  } catch (_) {}
  const triggers = r.recordset.map(row => {
    // 解析 UPDATE 目标列 + JOIN 来源表
    const sql = row.sql || '';
    const targetColumns = [...new Set(sqlgen.triggerTargetColumns(sql))];
    const tgtCol = targetColumns[0] || '';
    const joinTables = [...sql.matchAll(/JOIN\s+\[dbo\]\.\[?(\w+)/gi)].map(m => m[1]);
    const srcTbl = joinTables[0] || '';
    const tblDescStr = tblDesc[row.tbl] || '';
    const srcDesc = tblDesc[srcTbl] || '';
    let desc = '';
    if (targetColumns.length && srcTbl) {
      desc = (tblDescStr || row.tbl) + ' 自动填充 ' + targetColumns.join('、') + '（来源 ' + (srcDesc || srcTbl) + '）';
    } else if (targetColumns.length) {
      desc = (tblDescStr || row.tbl) + ' 自动填充 ' + targetColumns.join('、');
    } else {
      desc = (tblDescStr || row.tbl) + ' 触发器';
    }
    // 本工具触发器按 SQL 形态识别（UPDATE b SET b.），不再按名字误判 ERP 的 trg_ 触发器
    const isTool = /UPDATE\s+b\s+SET\s+b\./i.test(sql);
    return { name: row.name, tbl: row.tbl, disabled: row.disabled, sql: row.sql, desc, isTool, targetColumns, fieldCount: targetColumns.length };
  });
  let dbName = '';
  try { const d = await p.request().query('SELECT DB_NAME() AS db'); dbName = (d.recordset[0] && d.recordset[0].db) || ''; } catch (_) {}
  sendJSON(res, 200, { triggers, database: dbName, server: (CUR_CONFIG || CONFIG.db).server });
}

async function trigBuild(req, res) {
  const b = JSON.parse(await readBody(req));
  const { trgName, onTable, tgtTable, tgtCol, chain, mode } = b;
  if (!onTable || !tgtTable || !tgtCol || !Array.isArray(chain) || !chain.length) return sendJSON(res, 400, { error: '缺少 onTable/tgtTable/tgtCol/chain' });
  const p = await getPool();
  for (const c of chain) { const chk = await p.request().input('t', sql.NVarChar, c.tbl).query('SELECT OBJECT_ID(@t) id'); if (!chk.recordset[0].id) return sendJSON(res, 400, { error: '表不存在: ' + c.tbl }); }
  const joins = [];
  for (let i = 0; i < chain.length; i++) { const c = chain[i]; const a = 's' + i;
    if (i === 0) joins.push('JOIN [dbo].[' + c.tbl + '] s0 ON ' + c.joinCols.map(x => 's0.' + x.left + ' = b.' + x.right).join(' AND ') + ' ');
    else joins.push('JOIN [dbo].[' + c.tbl + '] ' + a + ' ON ' + c.joinCols.map(x => a + '.' + x.left + ' = s' + (i - 1) + '.' + x.right).join(' AND ') + ' ');
  }
  const lastA = 's' + (chain.length - 1); const lastVal = '[' + chain[chain.length - 1].valueCol + ']';
  const where = mode === 'force' ? '1=1' : ("(b.[" + tgtCol + "] IS NULL OR CAST(b.[" + tgtCol + "] AS nvarchar(max))=N'')");
  // 只在 INSERT 时触发（新增单据才带值），WHERE 固定用 fill 条件避免异动
  // 单据主档关联列：优先取字典里该单据的 refCol（工单/领退料等主档列不在 001/002 位置）；没有则退回 pfx+001
  const refColForTrig = (CUR_DOCS && CUR_DOCS.find) ? ((CUR_DOCS.find(d => d.sub === onTable) || {}).refCol) : null;
  const keyL = refColForTrig || (onTable.slice(3, 6) + '001');
  const keyR = onTable.slice(3, 6) + '002';
  const trigWhere = "(b.[" + tgtCol + "] IS NULL OR CAST(b.[" + tgtCol + "] AS nvarchar(max))=N'')";
  const trigSql = 'CREATE TRIGGER [dbo].[' + trgName + '] ON [dbo].[' + onTable + '] AFTER INSERT AS BEGIN SET NOCOUNT ON; UPDATE b SET b.[' + tgtCol + '] = ' + lastA + '.' + lastVal + ' FROM [dbo].[' + tgtTable + '] b JOIN inserted i ON i.[' + keyL + ']=b.[' + keyL + '] AND i.[' + keyR + ']=b.[' + keyR + '] ' + joins.join(' ') + ' WHERE ' + trigWhere + '; END;'
  const previewSql = "SELECT TOP 200 b.[" + keyL + "] doc, b.[" + keyR + "] seq, b.[" + tgtCol + "] now, " + lastA + '.' + lastVal + " willBe FROM [dbo].[" + tgtTable + "] b " + joins.join(' ') + ' WHERE ' + where + ';';
  sendJSON(res, 200, { previewSql, triggerSql: trigSql, mode: mode || 'fill' });
}

async function canSetTriggerLast(pool, onTable, trgName) {
  try {
    const r = await pool.request().input('t', sql.NVarChar, onTable).input('n', sql.NVarChar, trgName)
      .query("SELECT o.name FROM sys.triggers o WHERE o.parent_id=OBJECT_ID(@t) AND o.is_disabled=0 AND o.name<>@n AND OBJECTPROPERTY(o.object_id,'ExecIsLastInsertTrigger')=1");
    return r.recordset.length === 0;
  } catch (_) { return true; }
}

async function trigCreate(req, res) {
  const b = JSON.parse(await readBody(req)); const { trgName, onTable, trigSql, confirm, force } = b;
  if (!trgName || !onTable || !trigSql) return sendJSON(res, 400, { error: '缺少参数' });
  let p = await getPool();
  const dropSql = "IF OBJECT_ID(N'" + trgName + "','TR') IS NOT NULL DROP TRIGGER [dbo].[" + trgName + '];';
  if (!confirm) return sendJSON(res, 200, { preview: true, dropSql, createSql: trigSql });
  const cfg = CUR_CONFIG || CONFIG.db;
  // 执行前确认当前连接池真的连在目标账套上，避免把触发器建到旧库
  let dbNow = '';
  try { const q = await p.request().query('SELECT DB_NAME() AS db'); dbNow = q.recordset[0] && q.recordset[0].db || ''; } catch (_) {}
  if (dbNow && cfg.database && String(dbNow).toLowerCase() !== String(cfg.database).toLowerCase()) {
    dbg('[trigCreate] pool db=' + dbNow + ' target=' + cfg.database + '，正在重建连接池');
    p = await switchPool(cfg);
    try { const q = await p.request().query('SELECT DB_NAME() AS db'); dbNow = q.recordset[0] && q.recordset[0].db || ''; } catch (_) {}
  }
  // 与 ERP 触发器冲突检查：目标列已被保存/审核触发器写入时，默认阻止创建
  try {
    const tgtCols = [...new Set(sqlgen.triggerTargetColumns(trigSql))];
    const conflicts = [];
    for (const col of tgtCols) conflicts.push(...await detectTrigConflict(p, onTable, col));
    if (conflicts.length) {
      const text = conflicts.map(c => conflictLabel(c) + ' 写 ' + c.col).join('；');
      if (!force) return sendJSON(res, 409, { error: 'ERP 触发器已写入目标列，已阻止创建：' + text, conflicts });
      dbg('[trigCreate] force create despite conflict: ' + text);
    }
  } catch (e) { dbg('[trigCreate] conflict check failed: ' + e.message); }

  const backup = await backupDatabaseWithCleanup(p, cfg, 'trigCreate');
  const bp = backup.path;
  if (!backup.ok) return sendJSON(res, 500, { error: '数据库备份失败，已中止创建触发器: ' + backup.error, backupPath: bp, backupOk: false });
  const triggerTx = new sql.Transaction(p);
  try {
    await triggerTx.begin();
    await new sql.Request(triggerTx).query(dropSql);
    await new sql.Request(triggerTx).query(trigSql);
    const v = await new sql.Request(triggerTx).input('n', sql.NVarChar, trgName).query("SELECT OBJECT_ID(@n,'TR') AS id");
    if (!v.recordset[0] || !v.recordset[0].id) throw new Error('触发器创建后未找到 ' + trgName);
    await triggerTx.commit();
  } catch (e) {
    try { await triggerTx.rollback(); } catch (_) {}
    return sendJSON(res, 500, { error: '创建触发器失败（原触发器已保留）: ' + e.message, backupPath: bp, backupOk: backup.ok });
  }
  // 创建后复核：必须能在当前账套里找到该触发器
  let verified = false, verifyDb = dbNow;
  try {
    const v = await p.request().input('n', sql.NVarChar, trgName).query("SELECT OBJECT_ID(@n,'TR') AS id, DB_NAME() AS db");
    const row = v.recordset[0] || {};
    verified = !!row.id; verifyDb = row.db || dbNow;
  } catch (e) { dbg('[trigCreate] 复核失败: ' + e.message); }
  if (!verified) {
    return sendJSON(res, 500, { error: '触发器创建后未在数据库 ' + (verifyDb || cfg.database) + ' 中找到，请检查当前连接的账套', database: verifyDb });
  }
  // 让工具触发器在 INSERT 事件中排最后：ERP 保存触发先执行，工具只补仍然为空的列。
  let orderSet = false;
  try {
    if (await canSetTriggerLast(p, onTable, trgName)) {
      await p.request().query("EXEC sp_settriggerorder @triggername = N'" + String(trgName).replace(/'/g, "''") + "', @order = 'Last', @stmttype = 'INSERT'");
      orderSet = true;
    } else { dbg('[trigCreate] ERP 已有 Last INSERT 触发器，保留原顺序'); }
  } catch (e) { dbg('[trigCreate] set trigger order failed: ' + e.message); }
  sendJSON(res, 200, { ok: true, backupPath: bp, backupOk: backup.ok, removedOldBackups: backup.cleanup.removed, name: trgName, database: verifyDb, server: cfg.server, verified: true, orderLast: orderSet });
}

async function trigToggle(req, res) {
  const b = JSON.parse(await readBody(req));
  if (!b.trgName) return sendJSON(res, 400, { error: '缺少 trgName' });
  const p = await ensurePoolDb((CUR_CONFIG || CONFIG.db).database);
  const tblRow = await p.request().input('n', sql.NVarChar, b.trgName).query(
    "SELECT OBJECT_SCHEMA_NAME(o.parent_id) AS sch, OBJECT_NAME(o.parent_id) AS tbl, m.definition AS sql FROM sys.triggers o JOIN sys.sql_modules m ON m.object_id=o.object_id WHERE o.name=@n"
  );
  const info = tblRow.recordset[0];
  const tbl = info ? info.tbl : null;
  const sch = (info && info.sch) || 'dbo';
  if (!tbl) return sendJSON(res, 404, { error: '触发器 ' + b.trgName + ' 不存在或无法找到所属表' });
  if (!/UPDATE\s+b\s+SET\s+b\./i.test(String((info && info.sql) || ''))) {
    return sendJSON(res, 403, { error: '系统默认触发器为只读，禁止停用/启用' });
  }
  const op = b.enable ? 'ENABLE' : 'DISABLE';
  const quote = v => '[' + String(v).replace(/]/g, ']]') + ']';
  await p.request().query(op + ' TRIGGER ' + quote(sch) + '.' + quote(b.trgName) + ' ON ' + quote(sch) + '.' + quote(tbl));
  sendJSON(res, 200, { ok: true, enabled: !!b.enable });
}

async function trigDrop(req, res) {
  const b = JSON.parse(await readBody(req)); if (!b.trgName) return sendJSON(res, 400, { error: '缺少 trgName' });
  const p = await ensurePoolDb((CUR_CONFIG || CONFIG.db).database);
  if (!b.confirm) return sendJSON(res, 200, { preview: true, dropSql: 'DROP TRIGGER [dbo].[' + b.trgName + '];' });
  const defRow = (await p.request().input('n', sql.NVarChar, b.trgName).query(
    "SELECT OBJECT_SCHEMA_NAME(o.parent_id) sch, m.definition sql FROM sys.triggers o JOIN sys.sql_modules m ON m.object_id=o.object_id WHERE o.name=@n"
  )).recordset[0];
  if (!defRow) return sendJSON(res, 404, { error: '触发器 ' + b.trgName + ' 不存在' });
  if (!/UPDATE\s+b\s+SET\s+b\./i.test(String(defRow.sql || ''))) {
    return sendJSON(res, 403, { error: '系统默认触发器为只读，禁止删除' });
  }
  const cfg = CUR_CONFIG || CONFIG.db;
  const backup = await backupDatabaseWithCleanup(p, cfg, 'trigDrop');
  const bp = backup.path;
  if (!backup.ok) return sendJSON(res, 500, { error: '数据库备份失败，已中止删除触发器: ' + backup.error, backupPath: bp, backupOk: false });
  const sch = defRow.sch || 'dbo';
  const quote = v => '[' + String(v).replace(/]/g, ']]') + ']';
  await p.request().query("DROP TRIGGER " + quote(sch) + '.' + quote(b.trgName));
  sendJSON(res, 200, { ok: true, backupPath: bp, backupOk: backup.ok, removedOldBackups: backup.cleanup.removed });
}

// 生成标准 config.js 内容（首次运行 / 保存配置都用它）
function writeConfigFile(cfgPath, db, backupDir, httpPort) {
  const text = ['// 数据库连接配置。可在工具界面的「数据库连接」区修改并保存，',
    '// 也可手动编辑本文件后重启工具。',
    'module.exports = {',
    '  db: {',
    '    server: ' + JSON.stringify(db.server || '') + ',',
    '    user: ' + JSON.stringify(db.user || 'sa') + ',',
    '    password: ' + JSON.stringify(db.password || '') + ',',
    '    database: ' + JSON.stringify(db.database || 'DSB') + ',',
    '    options: { encrypt: false, trustServerCertificate: true, instanceName: ' + JSON.stringify((db.options && db.options.instanceName) || null) + ' }',
    '  },',
    '  backupDir: ' + JSON.stringify(backupDir || 'D:\\TPA\\SQL2008') + ',',
    '  httpPort: ' + (httpPort || 8787),
    '};'].join('\n') + '\n';
  try { fs.writeFileSync(cfgPath, text, 'utf8'); fs.chmodSync(cfgPath, 0o666); } catch (_) { fs.writeFileSync(cfgPath, text, 'utf8'); }
}


// 只读返回当前连接配置（供前端启动时回填，即使 /api/meta 连不上也能拿到 server）
function handleConfig(req, res) {
  const c = CUR_CONFIG || CONFIG.db;
  sendJSON(res, 200, {
    server: c.server || '', user: c.user || '',
    password: c.password || '', database: c.database || '',
    // 当前生效的备份目录（首次弹窗/保存配置写入 config.js 后即为真实值）
    backupDir: CONFIG.backupDir || ''
  });
}
// 备份路径：GET 返回当前值；POST 不传 dir 时弹出原生目录选择框
const FIRST_OPEN_FLAG = () => path.join(BASE_DIR, 'first_open.flag');
const ONBOARDING_FLAG = () => path.join(BASE_DIR, 'onboarding_done.flag');
const FRESH_INSTALL_FLAG = () => path.join(BASE_DIR, 'fresh_install.flag');

function onboardingState() {
  const c = CONFIG.db || {};
  const configured = !!(String(c.server || '').trim() && String(c.user || '').trim() && String(c.database || '').trim());
  const done = fs.existsSync(ONBOARDING_FLAG());
  // 安装器只在全新安装时写这个标记；覆盖升级不会写。
  const freshInstall = fs.existsSync(FRESH_INSTALL_FLAG());
  return {
    ok: true,
    configured,
    onboardingDone: done,
    // 只要已经有完整连接配置，就不再拦截进入工作台。
    // fresh_install.flag 只用于标记来源，不能覆盖已有配置；否则改名/覆盖安装后会反复弹引导。
    needsSetup: !configured,
    existingInstall: configured,
    newInstall: !configured && !done,
    freshInstall
  };
}

async function handleOnboarding(req, res) {
  if (req.method === 'GET') return sendJSON(res, 200, onboardingState());
  try {
    fs.writeFileSync(ONBOARDING_FLAG(), new Date().toISOString(), 'utf8');
    try { if (fs.existsSync(FRESH_INSTALL_FLAG())) fs.unlinkSync(FRESH_INSTALL_FLAG()); } catch (_) {}
    return sendJSON(res, 200, { ok: true, ...onboardingState(), onboardingDone: true });
  } catch (e) {
    return sendJSON(res, 500, { error: '写入引导完成标记失败: ' + e.message });
  }
}

// 首次打开标记：跟着配置目录走（便携版=exe 旁，安装版=用户数据目录）
async function handleFirstOpen(req, res) {
  if (req.method === 'GET') {
    return sendJSON(res, 200, { ok: true, seen: fs.existsSync(FIRST_OPEN_FLAG()) });
  }
  try {
    fs.writeFileSync(FIRST_OPEN_FLAG(), new Date().toISOString(), 'utf8');
    sendJSON(res, 200, { ok: true });
  } catch (e) {
    sendJSON(res, 500, { error: '写入首次打开标记失败: ' + e.message });
  }
}

async function handleBackupDir(req, res) {
  if (req.method === 'GET') {
    return sendJSON(res, 200, { ok: true, backupDir: CONFIG.backupDir || '' });
  }
  let body = {};
  try { body = JSON.parse((await readBody(req)) || '{}') || {}; } catch (_) { body = {}; }
  let dir = String(body.dir || '').trim();
  if (!dir) {
    let electron = null;
    try { electron = require('electron'); } catch (_) {}
    if (!electron || !electron.dialog) {
      return sendJSON(res, 400, { error: '当前运行方式不支持目录选择框' });
    }
    let win = null;
    try { win = electron.BrowserWindow.getFocusedWindow(); } catch (_) {}
    const opts = { title: '选择数据库备份目录', properties: ['openDirectory', 'createDirectory'] };
    const r = win ? await electron.dialog.showOpenDialog(win, opts) : await electron.dialog.showOpenDialog(opts);
    if (r.canceled || !r.filePaths || !r.filePaths[0]) {
      return sendJSON(res, 200, { ok: true, canceled: true, backupDir: CONFIG.backupDir || '' });
    }
    dir = r.filePaths[0];
  }
  try {
    const cfg = CUR_CONFIG || CONFIG.db;
    writeConfigFile(path.join(BASE_DIR, 'config.js'), cfg, dir, CONFIG.httpPort);
    CONFIG.backupDir = dir;
    if (CUR_CONFIG) CUR_CONFIG.backupDir = dir;
    sendJSON(res, 200, { ok: true, backupDir: dir });
  } catch (e) {
    sendJSON(res, 500, { error: '保存备份路径失败: ' + e.message });
  }
}

async function handleSaveConfig(req, res) {
  const b = JSON.parse(await readBody(req));
  const { server, user, password, database } = b;
  if (!server || !user) return sendJSON(res, 400, { error: '缺少 server 或 user' });
  try {
    const cfgPath = path.join(BASE_DIR, 'config.js');
    // 整体重写 config.js（不再用正则替换，避免格式差异导致改不动）
    writeConfigFile(cfgPath, {
      server, user,
      password: password || '',
      database: database || (CUR_CONFIG ? CUR_CONFIG.database : CONFIG.db.database),
      options: (CUR_CONFIG && CUR_CONFIG.options) || CONFIG.db.options
    },
    (CUR_CONFIG && CUR_CONFIG.backupDir) || CONFIG.backupDir,
    CONFIG.httpPort
    );
    CONFIG.db.server = server; CONFIG.db.user = user; CONFIG.db.password = password || '';
    if (database) CONFIG.db.database = database;
    if (CUR_CONFIG) { CUR_CONFIG.server = server; CUR_CONFIG.user = user; CUR_CONFIG.password = password || ''; if (database) CUR_CONFIG.database = database; }
    // 保存后立即按新配置重连：不能只改配置对象，否则会出现“配置是 DSB、连接池还是 XBK”
    try {
      await switchPool(makeConnConfig({ database: database || CONFIG.db.database }));
    } catch (re) {
      return sendJSON(res, 500, { error: '配置已保存，但按新配置重连失败: ' + re.message });
    }
    const actualDb = await poolDbName(await getPool());
    if (database && actualDb && actualDb.toLowerCase() !== String(database).toLowerCase()) {
      return sendJSON(res, 500, { error: '配置已保存，但实际连接=' + actualDb + '，目标=' + database });
    }
    sendJSON(res, 200, { ok: true, database: actualDb || database || CONFIG.db.database });
    // 按服务器记忆偏好账套：prefs[server] = {user, pass, db}，只在点「保存配置」时写入
    try {
      const f = CREDS_FILE();
      let exist = {}; if (fs.existsSync(f)) { try { exist = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch (_) {} }
      exist.prefs = exist.prefs || {};
      exist.prefs[server] = { user: user || '', pass: password || '', db: database || '' };
      exist._lastServer = server;
      const dir = path.dirname(f); if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(f, JSON.stringify(exist, null, 2));
    } catch (_) {}
  } catch (e) { sendJSON(res, 500, { error: '保存失败: ' + e.message }); }
}

// 持久化凭据记忆：{server → {user, pass}}。固定存到用户配置目录，不跟随备份目录，
// 避免备份目录指向共享盘/公共目录时，把服务器账号密码一起暴露出去。
function credsFileInUserDir() {
  const appData = process.env.APPDATA || (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Roaming') : '');
  return appData ? path.join(appData, 'N-B助手', 'creds.json') : path.join(BASE_DIR, 'creds.json');
}
function credsFileLegacy() {
  return path.join((CUR_CONFIG && CUR_CONFIG.backupDir) || CONFIG.backupDir || 'D:\\TPA\\SQL2008', 'creds.json');
}
function credsFileLegacyBrands() {
  const appData = process.env.APPDATA || (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Roaming') : '');
  if (!appData) return [];
  return ['奶蕉助手', 'Momo传值助手']
    .map(name => path.join(appData, name, 'creds.json'))
    .filter(f => fs.existsSync(f));
}
// 旧版本把 creds.json 写在备份目录。首次访问时迁到用户目录，并删除旧文件（含明文密码）。
function migrateLegacyCreds() {
  const next = credsFileInUserDir();
  try {
    if (fs.existsSync(next)) return next;
    const oldBrand = credsFileLegacyBrands()[0];
    if (oldBrand) {
      fs.mkdirSync(path.dirname(next), { recursive: true });
      fs.copyFileSync(oldBrand, next);
      dbg('[creds] migrated brand path from ' + oldBrand + ' to ' + next);
      return next;
    }
    const old = credsFileLegacy();
    if (!old || old === next || !fs.existsSync(old)) return next;
    fs.mkdirSync(path.dirname(next), { recursive: true });
    try { fs.renameSync(old, next); }
    catch (_) { fs.copyFileSync(old, next); try { fs.unlinkSync(old); } catch (_) {} }
    dbg('[creds] migrated from ' + old + ' to ' + next);
    return next;
  } catch (e) {
    dbg('[creds] migrate failed: ' + e.message);
    return next;
  }
}
const CREDS_FILE = () => migrateLegacyCreds();

async function handleGetCreds(req, res) {
  try {
    const f = CREDS_FILE();
    let m = {};
    if (fs.existsSync(f)) { try { m = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch (_) {} }
    sendJSON(res, 200, { ok: true, data: m });
  } catch (e) { sendJSON(res, 200, { ok: true, data: {} }); }
}

async function handleSaveCreds(req, res) {
  const b = JSON.parse(await readBody(req));
  const m = b || {};
  try {
    const f = CREDS_FILE();
    const dir = path.dirname(f);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    // 合并已有内容
    let exist = {};
    if (fs.existsSync(f)) { try { exist = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch (_) {} }
    const merged = Object.assign({}, exist, m);
    // 额外记一份 '_last'（最近一次保存的账号密码，供界面启动时自动回填）
    const firstKey = Object.keys(m).filter(k=>k!=='_last')[0];
    if(firstKey){ merged._last = m[firstKey]; }
    fs.writeFileSync(f, JSON.stringify(merged, null, 2), 'utf8');
    sendJSON(res, 200, { ok: true });
  } catch (e) { sendJSON(res, 500, { error: '保存凭据失败: ' + e.message }); }
}


// 永久删除某台服务器的凭据记忆（磁盘 creds.json + 若该 key 是 _last 来源则一并清 _last）
async function handleDropCred(req, res) {
  const b = JSON.parse(await readBody(req));
  const key = String((b && b.key) || '').trim();
  if (!key) return sendJSON(res, 400, { error: '缺少 key' });
  try {
    const f = CREDS_FILE();
    let exist = {};
    if (fs.existsSync(f)) { try { exist = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch (_) {} }
    delete exist[key];
    // 若 _last 指向的就是被删项，则清掉 _last（避免自动带出已删项）
    if (exist._last && exist._last.user === (exist[key]||{}).user) { /* 已删，标记 */ }
    if (Object.keys(exist).length === 0 || !exist._last) { /* _last 保留其它仍有效项 */ }
    // 重新计算 _last：若还存在其它 key，取第一个；否则删 _last
    const remainKeys = Object.keys(exist).filter(k => k !== '_last');
    if (remainKeys.length === 0) delete exist._last;
    else { /* 保留现有 _last，若它是被删的则换成剩余第一项 */
      const stillValid = exist._last && remainKeys.some(k => true);
      if (!stillValid) exist._last = exist[remainKeys[0]];
    }
    const dir = path.dirname(f);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(f, JSON.stringify(exist, null, 2), 'utf8');
    sendJSON(res, 200, { ok: true, remaining: remainKeys });
  } catch (e) { sendJSON(res, 500, { error: '删除失败: ' + e.message }); }
}


async function supplierMasterMap() {
  try {
    const pool = await getPool();
    const r = await pool.request().query('SELECT DGA001 AS code, DGA002 AS name FROM TPADGA');
    return (r.recordset || []).map(x => ({ code: x.code, name: x.name }));
  } catch (_) {
    return null;
  }
}

async function masterOptions(table) {
  const def = MASTER_TABLES[table];
  if (!def) throw new Error('不支持的资料档');
  const pool = await getPool();
  const r = await pool.request().query(
    'SELECT ' + def.code + ' AS code, ' + def.name + ' AS name FROM ' + def.table +
    ' WHERE ' + def.code + " IS NOT NULL AND " + def.code + " <> '' ORDER BY " + def.code
  );
  return (r.recordset || []).map(x => ({ code: String(x.code).trim(), name: String(x.name == null ? '' : x.name).trim() }))
    .filter(x => x.code);
}

async function allMasterMaps() {
  const out = {};
  for (const table of Object.keys(MASTER_TABLES)) {
    try { out[table] = await masterOptions(table); }
    catch (_) { out[table] = []; }
  }
  return out;
}

async function handleCleaningInspect(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    // 资料档只用于“中文名称 → 系统编码”的可选转换；来源本身是编码或资料档没有的名称，
    // 保留原值，不能把导入数据当成必须已存在的主档记录。
    if (!body.masterMaps) body.masterMaps = await allMasterMaps();
    if (body.masterMap == null) body.masterMap = body.masterMaps.TPADGA || await supplierMasterMap();
    const r = await cleaningService.inspect(body);
    // 模板批注/字段名指向系统资料档时，读取当前账套的真实代码+名称，供前端做下拉。
    const tables = [...new Set((r.suggested && r.suggested.columns || [])
      .map(c => c.master && c.master.table).filter(Boolean))];
    r.masterOptions = {};
    for (const table of tables) {
      try {
        const opts = (body.masterMaps && body.masterMaps[table]) || await masterOptions(table);
        r.masterOptions[table] = opts;
        (r.suggested.columns || []).forEach(c => {
          if (c.master && c.master.table === table && !(c.options && c.options.length)) {
            const useName = c.master.valueField === 'name';
            c.options = opts.map(o => ({
              value: useName ? o.name : o.code,
              label: o.name || o.code
            }));
          }
          // 旧的模板记忆可能保存了已失效的代码（如 GYS001/00），
          // 不能让它继续覆盖当前账套资料档；清空后由用户重新选择。
          if (!c.fixed && c.defaultValue && c.options && c.options.length) {
            const hit = c.options.find(o =>
              String(o.value) === String(c.defaultValue) || String(o.label) === String(c.defaultValue));
            if (hit) c.defaultValue = hit.value;
            else c.defaultValue = '';
          }
        });
      } catch (_) {
        r.masterOptions[table] = [];
      }
    }
    sendJSON(res, 200, r);
  } catch (e) {
    sendJSON(res, 400, { error: e.message });
  }
}

async function handleCleaningTemplates(req, res) {
  try {
    sendJSON(res, 200, { ok: true, templates: cleaningService.listTemplates() });
  } catch (e) {
    sendJSON(res, 500, { error: e.message });
  }
}

async function handleCleaningTemplateImport(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    sendJSON(res, 200, await cleaningService.importTemplate(body));
  } catch (e) {
    sendJSON(res, 400, { error: e.message });
  }
}

async function handleCleaningTemplateDelete(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    sendJSON(res, 200, await cleaningService.deleteTemplate(body.id));
  } catch (e) {
    sendJSON(res, 400, { error: e.message });
  }
}

async function handleCleaningRemember(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    const r = await cleaningService.remember(body);
    sendJSON(res, 200, r);
  } catch (e) {
    sendJSON(res, 400, { error: e.message });
  }
}

async function handleCleaningPreview(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    const r = await cleaningService.preview(body);
    sendJSON(res, 200, r);
  } catch (e) {
    sendJSON(res, 400, { error: e.message });
  }
}

async function handleCleaningGenerate(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    const r = await cleaningService.generate(body);
    sendJSON(res, 200, r);
  } catch (e) {
    const code = e.code === 'VALIDATION' ? 400 : 500;
    sendJSON(res, code, { error: e.message, validation: e.validation || null });
  }
}

async function handleCleaningReveal(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    const p = path.resolve(String(body.path || ''));
    const root = path.resolve(path.join(BASE_DIR, 'cleaning'));
    const rel = path.relative(root, p);
    if (!p || rel.startsWith('..') || path.isAbsolute(rel)) return sendJSON(res, 400, { error: '路径不在清洗目录内' });
    const dir = fs.existsSync(p) && fs.statSync(p).isDirectory() ? p : path.dirname(p);
    if (!fs.existsSync(dir)) return sendJSON(res, 404, { error: '目录不存在' });
    const cp = spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' });
    cp.unref();
    sendJSON(res, 200, { ok: true, dir });
  } catch (e) {
    sendJSON(res, 500, { error: e.message });
  }
}

function trainingFormRoots() {
  const list = [];
  const env = String(process.env.NB_FORMS_ROOT || '').trim();
  if (env) list.push(env);
  try {
    list.push(path.join(require('os').homedir(), 'Desktop', '易助培训资料'));
  } catch (e) { /* ignore */ }
  list.push('D:\\HuaweiMoveData\\Users\\DX03\\Desktop\\易助培训资料');
  return list.map((p) => path.resolve(p));
}

const FORM_EXTS = ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'];

function openLocalFile(p) {
  try {
    const { shell } = require('electron');
    if (shell && typeof shell.openPath === 'function') return shell.openPath(p).then((err) => err || '');
  } catch (e) { /* 非 Electron 环境，走系统关联程序 */ }
  try {
    const cp = spawn('cmd.exe', ['/c', 'start', '', p], { detached: true, stdio: 'ignore' });
    cp.unref();
    return Promise.resolve('');
  } catch (e) {
    return Promise.resolve(e.message);
  }
}

async function handleOpenForm(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    const rel = String(body.path || '').trim();
    if (!rel) return sendJSON(res, 400, { error: '缺少 path' });
    const root = trainingFormRoots().find((r) => fs.existsSync(r));
    if (!root) return sendJSON(res, 400, { error: '没找到培训资料目录，可用环境变量 NB_FORMS_ROOT 指定' });
    const full = path.resolve(root, rel);
    const relToRoot = path.relative(root, full);
    if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
      return sendJSON(res, 400, { error: '路径不在培训资料目录内' });
    }
    if (!fs.existsSync(full)) return sendJSON(res, 404, { error: '文件不存在：' + relToRoot });
    if (FORM_EXTS.indexOf(path.extname(full).toLowerCase()) < 0) {
      return sendJSON(res, 400, { error: '只支持 pdf / word / excel / ppt 文件' });
    }
    const err = await openLocalFile(full);
    if (err) return sendJSON(res, 500, { error: err });
    sendJSON(res, 200, { ok: true, file: full });
  } catch (e) {
    sendJSON(res, 500, { error: e.message });
  }
}

// ===== N-B 一句话诊断（只读） =====
const ASK_INTENTS = [
  {
    id: 'draft-throw',
    title: '采购底稿转不出采购单',
    keywords: ['抛转', '抛不出去', '抛不了', '转采购单', '采购底稿', '底稿'],
    where: [
      '采购管理 → 采购管理 → 采购底稿（PURCC03）：看「审核」列是否已审核',
      '采购管理 → 采购管理 → 采购底稿（PURCC03）：选中底稿点工具栏【抛转】，转成采购单（采购单只做「取单」，没有抛转）'
    ]
  },
  {
    id: 'pending-approvals',
    title: '还有哪些单据卡在未审核',
    keywords: ['审核不了', '审核不过', '没审核', '未审核', '卡住', '待审'],
    where: [
      '采购管理 → 采购入库 → 进货单（PURJC06）',
      '采购管理 → 采购管理 → 采购底稿（PURCC03）',
      '工具 → 异常排除工具 → 采购 → 未审核单据检查（PURUQ01）'
    ]
  }
];

// ===== 本地知识库：题库 / 规则 / 参考说法 =====
// 目录里可以放 exam/*.json（题库）、rules.json（硬规则）、reference.json（经验说法）
const KB_DIRS = [
  path.join(__dirname, '..', 'kb'),
  process.env.NB_KB_DIR || path.join(BASE_DIR, 'kb')
];
let kbCache = null;
// [[别名, 标准写法], ...] 长词优先
let kbSyn = [];

function readKbJson(file) {
  try {
    const t = fs.readFileSync(file, 'utf8');
    return JSON.parse(t);
  } catch (e) {
    return null;
  }
}

function collectKbFiles(dir, kind, out) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch (e) {
    return;
  }
  names.forEach(function (n) {
    const full = path.join(dir, n);
    try {
      if (fs.statSync(full).isDirectory()) {
        collectKbFiles(full, kind, out);
      } else if (/\.json$/i.test(n)) {
        out.push({ kind: kind, file: full });
      }
    } catch (e) {
      /* 跳过读不到的文件 */
    }
  });
}

function loadKb() {
  // 文件没变就复用（售后问题单有 2 万多条，7MB，不能每次查询都重读）
  const files = [];
  KB_DIRS.forEach(function (dir) {
    const exam = path.join(dir, 'exam');
    collectKbFiles(exam, 'exam', files);
    ['rules.json', 'reference.json', 'faq.json', 'service.json', 'supplement.json'].forEach(function (n) {
      const f = path.join(dir, n);
      if (fs.existsSync(f)) files.push({ kind: n.replace('.json', ''), file: f });
    });
  });
  let stamp = '';
  files.forEach(function (it) {
    try {
      const st = fs.statSync(it.file);
      stamp += it.file + ':' + st.size + ':' + st.mtimeMs + ';';
    } catch (e) {
      stamp += it.file + ':0;';
    }
  });
  if (kbCache && kbCache.stamp === stamp) return kbCache;
  // 同义词：每组第一个是标准写法，别名在算相似度前先替换成标准写法
  kbSyn = [];
  KB_DIRS.forEach(function (dir) {
    const f = path.join(dir, 'synonyms.json');
    const data = fs.existsSync(f) ? readKbJson(f) : null;
    const groups = (data && data.groups) || [];
    groups.forEach(function (g) {
      if (!Array.isArray(g) || g.length < 2) return;
      const canon = String(g[0]);
      for (let i = 1; i < g.length; i++) {
        const alias = String(g[i] || '');
        if (alias && alias !== canon) kbSyn.push([alias, canon]);
      }
    });
  });
  // 长词优先，避免「报工单」被「报工」先替换掉
  kbSyn.sort(function (x, y) { return y[0].length - x[0].length; });
  const docs = [];
  files.forEach(function (it) {
    const data = readKbJson(it.file);
    if (!data) return;
    const list = Array.isArray(data) ? data : data.entries || [];
    list.forEach(function (e, i) {
      const q = e && (e.question || e.q);
      if (!q) return;
      const ans = e.answer || e.a;
      docs.push({
        id: e.id || it.kind + '-' + i,
        kind: it.kind,
        source: e.source || e.src || it.kind,
        question: String(q),
        questionRaw: e.questionRaw ? String(e.questionRaw) : '',
        questionPositive: e.questionPositive ? String(e.questionPositive) : '',
        answer: Array.isArray(ans) ? ans : ans ? [String(ans)] : [],
        negative: !!e.negative,
        note: e.note || (it.kind === 'reference' ? '参考' : ''),
        alt: Array.isArray(e.alt) ? e.alt.slice(0, 2) : []
      });
    });
  });
  kbCache = { at: Date.now(), stamp: stamp, files: files.length, docs: docs, idx: null };
  return kbCache;
}

const KB_STOP = /(请问|帮我|帮忙|麻烦|一下|这个|那个|我|想问|想知道|怎么|怎样|如何|为什么|是什么|什么|哪些|哪个|哪里|哪儿|在哪|可以|能不能|是否|有没有|需要|应该|的|了|吗|呢|呀|啊|吧|和|与|及)/g;

function kbNorm(text0) {
  const text = aliasNorm(text0);
  return String(text || '').replace(KB_STOP, '');
}

function kbBigrams(text) {
  let s = String(text).replace(/[\s，。、；：？！“”‘’（）()《》【】,.;:?!"'\-_/\\]+/g, '');
  s = kbNorm(s);
  if (kbSyn.length) {
    for (let i = 0; i < kbSyn.length; i++) {
      const alias = kbSyn[i][0];
      if (s.indexOf(alias) >= 0) s = s.split(alias).join(kbSyn[i][1]);
    }
  }
  const out = [];
  for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
  return out;
}

// 词条预先切好 bigram，并建一张「词组 → 条目下标」倒排表，
// 这样 2 万多条售后问题也只扫命中的那几百条
function kbPrep(d) {
  if (d.bg) return d;
  const set = new Set(kbBigrams(d.question));
  if (d.questionRaw) kbBigrams(d.questionRaw).forEach(function (g) { set.add(g); });
  if (d.questionPositive) kbBigrams(d.questionPositive).forEach(function (g) { set.add(g); });
  d.bg = Array.from(set);
  const ansTxt = Array.isArray(d.answer) ? d.answer.join(' ') : String(d.answer || '');
  d.bgA = kbBigrams(ansTxt);
  // 补充知识库是「要点清单」，标题很短，正文必须一起参与匹配，否则问不出细节
  if (d.source === '补充知识库') kbBigrams(ansTxt).forEach(function (g) { set.add(g); });
  d.ansLen = ansTxt.length;
  return d;
}

function kbBuildIndex(docs) {
  const idx = new Map();
  for (let i = 0; i < docs.length; i++) {
    const bg = kbPrep(docs[i]).bg;
    for (let j = 0; j < bg.length; j++) {
      const arr = idx.get(bg[j]);
      if (arr) arr.push(i);
      else idx.set(bg[j], [i]);
    }
  }
  return idx;
}

/** 问句里的「实体词」：单据名（菜单快照 + 常见单据）与模块词 */
let kbAnchorCache = null;
function kbAnchors(q) {
  if (!kbAnchorCache) {
    const names = new Set(['采购底稿', '采购单', '请购单', '进货单', '销货单', '订单', '核价单', '询价单', '委外单', '领料单', '工单', '盘点单']);
    try {
      (loadMenu() || []).forEach(function (it) {
        const nm = String(it.name || '').trim();
        if (nm.length >= 3 && nm.length <= 8) names.add(nm);
      });
    } catch (e) { /* ignore */ }
    kbAnchorCache = Array.from(names).sort(function (a, b) { return b.length - a.length; });
  }
  const hit = [];
  const s = String(q || '');
  for (const nm of kbAnchorCache) {
    if (s.indexOf(nm) >= 0) hit.push(nm);
  }
  return hit.slice(0, 3);
}

function kbTitle(q) {
  let t = String(q || '').replace(/\s+/g, ' ').replace(/[？?]+$/, '').trim();
  if (t.length > 60) t = t.slice(0, 60) + '…';
  return t;
}

function kbSummary(answer) {
  const arr = Array.isArray(answer) ? answer : [String(answer || '')];
  for (const a of arr) {
    let t = String(a || '').replace(/^[①-⑳\d.、)\s\-*]+/, '').trim();
    if (t) return t.length > 56 ? t.slice(0, 56) + '…' : t;
  }
  return '';
}

/** 从条目里认出属于哪个单据（用于清单上的标签 + 打开/标菜单按钮） */
let kbMenuNames = null;
function kbDocOf(d) {
  const txt = String(d.question || '') + ' ' + (Array.isArray(d.answer) ? d.answer.join(' ') : String(d.answer || ''));
  const hit = findDocMention(txt);
  if (hit) {
    const items = loadMenu();
    const it = items.find(function (x) { return x.name === hit.name; });
    return { name: hit.name, code: (it && it.code) || '' };
  }
  // 兜底：从菜单快照里按名字找（长名优先，避免「进货」命中「进货单明细表」）
  if (!kbMenuNames) {
    kbMenuNames = loadMenu()
      .filter(function (x) { return x.code && x.name && x.name.length >= 3 && x.name.length <= 10; })
      .sort(function (a, b) { return b.name.length - a.name.length; });
  }
  for (const it of kbMenuNames) {
    if (txt.indexOf(it.name) >= 0) return { name: it.name, code: it.code };
  }
  return null;
}

// 题库问句去掉「以下关于…描述正确的是？」这类考试腔，只留主体
function stripExamStem(text) {
  var t = String(text || '').trim();
  if (!t) return t;
  var before = t;
  t = t.replace(/^[【\[（(]?\s*(?:以下|下列|下面|上述)\s*(?:关于|有关|针对)?\s*/, '');
  t = t.replace(/^[【\[（(]?\s*(?:关于|有关|针对|对于)\s*/, '');
  t = t.replace(/\s*(?:以下|下列|下面)\s*(?=[^，,]{0,24}?(?:描述|说法|表述|叙述))/, '');
  t = t.replace(/^(?:哪项|哪个|哪些|哪几项)\s*/, '');
  t = t.replace(/\s*[，,]?\s*(?:的)?\s*(?:描述|说法|表述|叙述|说明|理解|叙述)\s*(?:中|里)?\s*(?:哪些|哪个|哪几项|何者)?\s*(?:是|为)?\s*(?:正确|不正确|错误|不对|有误)\s*(?:的)?\s*(?:是|有)?\s*[？?。.！!]*\s*$/, '');
  t = t.replace(/\s*[，,]?\s*(?:中|里)?\s*(?:哪些|哪个|哪几项)\s*(?:是|为)\s*(?:正确|不正确|错误)\s*(?:的)?\s*[？?。.！!]*\s*$/, '');
  t = t.replace(/\s*[，,][^，,]{0,16}?的\s*是\s*[？?。.！!]*\s*$/, '');
  t = t.replace(/\s*(?:哪种|哪些|哪个|哪项|何者)?\s*(?:说法|描述|表述|叙述|做法)\s*(?:是|为)?\s*(?:正确|不正确|错误|不对|有误)\s*(?:的)?\s*(?:是|有)?\s*[？?。.！!]*\s*$/, '');
  t = t.replace(/[，,]?\s*(?:以下|下列|下面)?\s*(?:哪种|哪些|哪个|哪项|哪一种|哪一些|何者)?\s*(?:说法|描述|表述|叙述|做法|行为)?\s*(?:是|为)?\s*(?:正确|不正确|错误|不对|有误).*$/, '');
  t = t.replace(/\s*(?:可以|能|需要)?(?:修改|删除|设置|使用|保存|核算)?\s*的\s*是\s*[？?。.！!]*\s*$/, '');
  t = t.replace(/\s*(?:是|为)\s*[？?。.！!]*\s*$/, '');
  t = t.replace(/[？?。.！!\s]+$/, '');
  t = t.trim();
  return t.length >= 2 ? t : before;
}

function affirmQuestion(q, ans) {
  var base = String(q || '').trim();
  var a = String(ans || '').trim();
  if (!base || !a || a.length > 20) return '';
  if (/^[\d一二三四五六七八九]+[、.．]/.test(a)) return '';
  if (/[；;]/.test(a)) return '';
  var t = base;
  t = t.replace(/以下(?:何种|哪些|哪个|哪几个)?(?:项目|单据|内容|条件|方式|情形|类型)?/, a);
  t = t.replace(/(?:以下|下列)(?:哪项|哪个|哪些|哪种|哪几种)?/, a);
  t = t.replace(/(?:哪种|哪些|哪个|哪项|什么|何者)(?:说法|项目|单据|方式)?/, a);
  t = t.replace(/[？?。.！!\s]+$/, '');
  if (t === base) return '';
  return t + '。';
}

// 通用：把「XX，以下哪种说法正确 / 是否可以…」这类考试句，压成主体（XX）
function subjectOf(text) {
  var raw = String(text || '').trim();
  var t = stripExamStem(raw);
  var head = t.split(/[，,。；;]/)[0].trim();
  head = head.replace(/(?:中|里)?\s*(?:以下|下列|下面)?\s*(?:哪种|哪些|哪个|哪项|哪几种|何者|是否可以|能否|是否|如何|怎么|怎样|什么).*$/, '');
  head = head.replace(/[？?。.！!\s]+$/, '').trim();
  if (head && head.length >= 2) return head;
  return t;
}
var ASKISH = /(?:哪种|哪些|哪个|哪项|哪几种|何者|是否可以|能否|是否|如何|怎么|怎样|什么|吗)\s*[？?]?\s*$/;

function mapKbDisplay(hits) {
  return (hits || []).map(function (h) {
    var out = Object.assign({}, h);
    var src = h.q || h.question || h.title || '';
    var clean = stripExamStem(src);
    var ansList = Array.isArray(h.answer) ? h.answer : (Array.isArray(h.a) ? h.a : []);
    var aff = (ansList.length === 1) ? affirmQuestion(clean, ansList[0]) : '';
    if (aff) clean = aff;
    else if (ASKISH.test(clean) || /哪种|哪些|哪项|是否|如何|怎么/.test(clean)) clean = subjectOf(src);
    out.qRaw = src;
    out.q = clean;
    out.question = clean;
    if (out.title) out.title = clean;
    return out;
  });
}

function askKb(q, limit, vec) {
  const kb = loadKb();
  if (!kb.docs.length) return [];
  if (!kb.idx) kb.idx = kbBuildIndex(kb.docs);
  const qSet = new Set(kbBigrams(q));
  if (!qSet.size) return [];
  // 先按倒排表圈出候选（太常见的词组不参与召回，否则等于全表扫）
  const cand = new Set();
  qSet.forEach(function (g) {
    const arr = kb.idx.get(g);
    if (!arr || arr.length > 3000) return;
    for (let i = 0; i < arr.length; i++) cand.add(arr[i]);
  });
  if (!cand.size) return [];
  const anchors = kbAnchors(q);
  // 语义召回补位：bigram 匹配不上的问法（客户用词与库内写法不同）靠向量救回来
  if (vec && vec.size) {
    vec.forEach(function (cos, id) {
      if (cos >= 0.68) cand.add(id);
    });
  }
  const scored = [];
  cand.forEach(function (id) {
    const d = kb.docs[id];
    let hit = 0;
    for (let i = 0; i < d.bg.length; i++) if (qSet.has(d.bg[i])) hit += 1;
    const coverage = qSet.size ? hit / qSet.size : 0;
    const bmOk = hit >= 3 && coverage >= 0.5;
    const cos = vec ? (vec.get(id) || 0) : 0;
    // 要么字面够像，要么语义够像；都没有就不进候选
    if (!bmOk && cos < 0.68) return;
    const dice = (2 * hit) / (qSet.size + d.bg.length);
    // 答案侧只作辅助（命中答案里的词说明方向对，但权重低）
    let hitA = 0;
    for (let i = 0; i < d.bgA.length; i++) if (qSet.has(d.bgA[i])) hitA += 1;
    const aRatio = hitA / qSet.size;
    // 长度归一：长答案天然吃亏，用 1/(1+log(1+len/200)) 折中
    const lenNorm = 1 / (1 + Math.log(1 + (d.ansLen || 0) / 200));
    const srcW = d.source === '补充知识库' ? 1.45
      : d.kind === 'exam' ? 1
      : d.kind === 'reference' ? 0.9
      : 0.98;
    let bm = (0.7 * coverage + 0.3 * dice) * lenNorm * srcW + 0.08 * Math.min(1, aRatio);
    // 语义救回来的条目：余弦占六成，字面占四成（字面 0 也能靠语义站住）
    let score = cos >= 0.68 ? 0.6 * cos + 0.4 * bm : bm;
    // 问句里有明确实体（单据/模块），命中条目必须也提到它
    if (anchors.length) {
      const txt = String(d.question || '') + ' ' + (Array.isArray(d.answer) ? d.answer.join(' ') : String(d.answer || ''));
      const hasAnchor = anchors.some(function (a) { return txt.indexOf(a) >= 0; });
      if (!hasAnchor) return;
      score += 0.03;
    }
    if (score >= 0.42) scored.push({ doc: d, score: score, cos: cos });
  });
  scored.sort(function (a, b) {
    return b.score - a.score;
  });
  // 只保留和最匹配那条差距不大的（避免拉一堆不相关的进来）
  const best = scored.length ? scored[0].score : 0;
  const out = [];
  const used = new Set();
  for (const s of scored) {
    if (s.score < best * 0.9) break;
    const key = s.doc.question.slice(0, 30);
    if (used.has(key)) continue;
    used.add(key);
    const docInfo = kbDocOf(s.doc);
    out.push({
      kind: s.doc.kind,
      question: s.doc.question,
      title: kbTitle(s.doc.question),
      summary: kbSummary(s.doc.answer),
      doc: docInfo ? docInfo.name : '',
      docCode: docInfo ? docInfo.code : '',
      questionRaw: s.doc.questionRaw,
      answer: s.doc.answer,
      alt: s.doc.alt || [],
      negative: s.doc.negative,
      source: s.doc.source,
      note: s.doc.note,
      score: Math.round(s.score * 100) / 100,
      cos: Math.round((s.cos || 0) * 1000) / 1000
    });
    if (Number.isFinite(limit) && limit > 0 && out.length >= limit) break;
  }
  return out;
}

async function readOnlyQuery(p, sql) {
  const r = await p.request().query(sql);
  return r.recordset || [];
}

function kbShort(question) {
  const s = String(question).replace(/[（(][^）)]*[）)]/g, '').replace(/[？?。.]$/, '').trim();
  return s.length > 16 ? s.slice(0, 16) + '…' : s;
}

/** 兜底建议也用知识库真题：点了必定有答案，不会出现"这个问题我还不会查" */
function kbSampleQuestions(n) {
  const kb = loadKb();
  const pool = kb.docs.filter(function (d) {
    return d.kind === 'exam' && d.answer && d.answer.length && d.question.length <= 46;
  });
  const out = [];
  const seen = new Set();
  let guard = 0;
  while (out.length < n && seen.size < pool.length && guard < 200) {
    guard += 1;
    const i = Math.floor(Math.random() * pool.length);
    if (seen.has(i)) continue;
    seen.add(i);
    out.push(pool[i].question);
  }
  return out;
}

/** 主界面「可以问这些」用：随机给几条知识库里真有答案的题 */
function handleKbQuestions(req, res) {
  const u = new URL(req.url, 'http://localhost');
  const limit = Math.max(1, Math.min(20, Number(u.searchParams.get('limit')) || 6));
  const kb = loadKb();
  const pool = kb.docs.filter(function (d) {
    return d.kind === 'exam' && d.answer && d.answer.length && d.question.length <= 46;
  });
  const picked = [];
  const seen = new Set();
  let guard = 0;
  while (picked.length < limit && seen.size < pool.length && guard < 400) {
    guard += 1;
    const i = Math.floor(Math.random() * pool.length);
    if (seen.has(i)) continue;
    seen.add(i);
    const d = pool[i];
    picked.push({ question: d.question, short: kbShort(d.question), source: d.source });
  }
  sendJSON(res, 200, { ok: true, total: pool.length, items: picked });
}

async function askDraftThrow(p) {
  const checks = [];
  const pend = await readOnlyQuery(p, "SELECT TOP 10 HCA001 AS no, CONVERT(varchar(10), HCA003, 112) AS d FROM DCSHCA WHERE HCA905 = 0 ORDER BY HCA003 DESC");
  if (pend.length) {
    checks.push({
      level: 'err',
      title: '有 ' + pend.length + ' 张底稿还没有审核',
      detail: '底稿必须先审核，才会出现在采购单的抛转列表里。',
      rows: pend.map(function (x) { return x.no + '（' + (x.d || '') + '）'; })
    });
  } else {
    checks.push({ level: 'ok', title: '底稿都审核过了', detail: '没有查到未审核的采购底稿。', rows: [] });
  }
  const zero = await readOnlyQuery(p, "SELECT COUNT(*) AS c FROM DCSHCB WHERE HCB007 = 0");
  const zc = zero.length ? Number(zero[0].c) : 0;
  if (zc > 0) {
    checks.push({
      level: 'warn',
      title: '明细里有 ' + zc + ' 行单价为 0',
      detail: '抛转时要取采购单价，没有价格的行会被拦下。',
      rows: []
    });
  } else {
    checks.push({ level: 'ok', title: '明细单价都有值', detail: '没有查到单价为 0 的明细行。', rows: [] });
  }
  const bad = checks.filter(function (c) { return c.level !== 'ok'; });
  return {
    title: '采购底稿转不出采购单',
    summary: bad.length
      ? '查到 ' + bad.length + ' 个原因，按下面的顺序处理就能抛转。'
      : '没查到明显问题，可能要看具体是哪一张底稿。',
    checks: checks,
    next: bad.length
      ? ['先在「采购底稿」里把上面几张审核掉', '再在「采购底稿」里选中它们点【抛转】，就会生成采购单']
      : ['告诉我具体是哪一张底稿（单号），我再往下查']
  };
}

async function askPendingApprovals(p) {
  const checks = [];
  const a = await readOnlyQuery(p, "SELECT COUNT(*) AS c FROM DCSHCA WHERE HCA905 = 0");
  const b = await readOnlyQuery(p, "SELECT COUNT(*) AS c FROM DCSHDA WHERE HDA905 = 0");
  const ca = a.length ? Number(a[0].c) : 0;
  const cb = b.length ? Number(b[0].c) : 0;
  checks.push({
    level: ca ? 'err' : 'ok',
    title: ca ? '采购底稿有 ' + ca + ' 张未审核' : '采购底稿都审核过了',
    detail: ca ? '底稿审核后才会出现在采购单的抛转列表里。' : '没有查到未审核的采购底稿。',
    rows: ca
      ? (await readOnlyQuery(p, "SELECT TOP 5 HCA001 AS no FROM DCSHCA WHERE HCA905 = 0 ORDER BY HCA003 DESC")).map(function (x) { return x.no; })
      : []
  });
  checks.push({
    level: cb ? 'warn' : 'ok',
    title: cb ? '进货单有 ' + cb + ' 张未审核' : '进货单都审核过了',
    detail: cb ? '这些单在仓库/财务那边还是待审状态。' : '没有查到未审核的进货单。',
    rows: cb
      ? (await readOnlyQuery(p, "SELECT TOP 5 HDA001 AS no FROM DCSHDA WHERE HDA905 = 0 ORDER BY HDA003 DESC")).map(function (x) { return x.no; })
      : []
  });
  const bad = checks.filter(function (c) { return c.level !== 'ok'; });
  return {
    title: '未审核单据清单',
    summary: bad.length ? '还有 ' + bad.length + ' 类单据没审完。' : '查到的主要单据都审核过了。',
    checks: checks,
    next: bad.length ? ['按上面列出的单号先去审核', '审核完再回到对应单据继续下一步'] : ['暂时没有需要处理的单子']
  };
}
/**
 * 「XX 在哪填」这类问题：找单据 → 找字段 → 打开单据 → 圈出来。
 * 找不到就返回 null，交给后面的「不会查」分支。
 */
function askFieldWherePickDocs(q) {
  const items = loadMenu();
  const q2 = aliasNorm(q);
  const docs = items.filter(function (it) {
    return it.code && String(it.name || '').length >= 2;
  });
  const sorted = docs.slice().sort(function (a, b) {
    return String(b.name).length - String(a.name).length;
  });
  return sorted.filter(function (d) { return q2.indexOf(String(d.name)) >= 0; }).slice(0, 2);
}

function cleanName(s0) {
  let s = String(s0 || '').trim();
  s = s.replace(/^(请问|帮我|帮忙|麻烦|那个|这个|一下|把)/, '');
  s = s.replace(/(吧|啊|呢|哦|呀|谢谢|了|一下)$/g, '');
  return s.trim();
}

const OPEN_RE = /(?:帮我|帮忙|麻烦)?\s*(?:打开|打开一下|开一下|启动|弹出)\s*([\u4e00-\u9fa5A-Za-z0-9]{2,14})/;

async function askOpenDoc(q) {
  const m = OPEN_RE.exec(q);
  if (!m) return null;
  const name = cleanName(m[1]);
  if (name.length < 2) return null;
  const hits = menuSearchSmart(name, 3);
  if (!hits.length) return null;
  const best = hits[0];
  if (!best.code) {
    return {
      kind: 'open',
      title: '没找到可打开的单据：' + best.name,
      summary: '「' + best.name + '」这个菜单没有程序代号，我打不开它。你可以按下面的路径手动点。',
      menu: { name: best.name, code: '', full: best.full || best.name },
      others: hits.slice(1).map(function (h) { return h.full || h.name; }),
      url: '',
      note: '',
      checks: [],
      next: [],
      suggestions: []
    };
  }
  let r = null;
  try { r = await UI.locate(best.code, best.name, 'open'); } catch (e) { r = { ok: false, error: e.message }; }
  const okOpen = !!(r && r.ok);
  return {
    kind: 'open',
    title: '已打开：' + best.name,
    summary: okOpen
      ? '已经在易助里帮你打开了「' + best.name + '」；没看到就看看任务栏或者上方的标签页。'
      : '没能自动打开（' + ((r && r.error) || '原因不明') + '），按下面的路径手动点开也一样。',
    menu: { name: best.name, code: best.code, full: best.full || menuPath(best.code) || best.name },
    others: hits.slice(1).map(function (h) { return h.full || h.name; }),
    url: okOpen ? '/api/ui/open.png?t=' + Date.now() : '',
    note: okOpen ? '' : ((r && r.error) || ''),
    checks: [],
    next: [],
    suggestions: []
  };
}

/** 常见单据「这是干嘛的 + 三步上手」，用于「X 有什么用」「X 我不会」这类问法 */
const DOC_INTRO = [
  { name: '采购底稿', what: '把要买的东西先汇成一张清单，作为生成采购单的依据；可以手工建，也可以从请购单/物料需求取单。', steps: ['菜单：采购管理 → 采购管理 → 采购底稿', '点【新增】或【取单】，把品号、数量、需求日期录进去', '审核通过后，到采购单里【抛转/取单】把它拉进来'], code: 'PURCC03' },
  { name: '采购单', what: '正式向供应商下单的凭证，审核之后才允许做进货。', steps: ['菜单：采购管理 → 采购管理 → 采购单', '【取单】从底稿拉进来，或手工选供应商、品号、数量、单价', '确认后【审核】，再去采购入库做进货单'], code: 'PURCC04' },
  { name: '进货单', what: '记录这次实际到了多少货、单价多少，审核后库存增加、应付挂账。', steps: ['菜单：采购管理 → 采购入库 → 进货单', '【取单】选已审核的采购单，按实际到货数量录', '有检验流程的先等 QC 判定，再【审核】入库'], code: 'PURJC06' },
  { name: '请购单', what: '使用部门提出「要买什么、要多少、什么时候要」，给采购做参考。', steps: ['菜单：采购管理 → 请购管理 → 请购单', '【新增】填品号、数量、需求日期', '审核后采购据此做底稿或采购单'], code: 'PURCC02' },
  { name: '核价单', what: '记录同一商品不同供应商的报价，勾选「定码」会把价格回写到供应商商品价格。', steps: ['菜单：采购管理 → 采购管理 → 核价单', '选供应商、品号、报价、有效期间', '要生效就勾定码并审核，价格才会被采购单取到'], code: 'PURCC05' },
  { name: '询价单', what: '向多家供应商询价、比价用，本身不影响库存和账。', steps: ['菜单：采购管理 → 采购管理 → 询价单', '录多家供应商报价', '比完价把结果带到核价单/采购单'], code: 'PURCC06' },
  { name: '销货单', what: '记录实际出货，审核后库存减少、自动挂应收。', steps: ['菜单：销售管理 → 销货管理 → 销货单', '【取单】从订单拉，或手工选客户、品号、数量', '审核后去看应收应付里的应收账款'], code: 'SALC03' },
  { name: '订单', what: '客户的订购内容（客户、料号、数量、交期），审核后采购和生产才看得到。', steps: ['菜单：销售管理 → 订单管理 → 订单', '【新增】选客户、录料号数量交期', '审核后由 MRP/采购去算需求'], code: '' },
  { name: '工单', what: '生产指令：告诉车间要做什么、做多少、什么时候完工。', steps: ['菜单：生产管理 → 工单管理 → 工单', '【新增】选品号、数量、预完工日（BOM 要在商品信息里先建）', '审核后去工单发料领料，完工再做生产入库单'], code: 'MFGCC01' },
  { name: '领料单', what: '按工单向仓库领材料，领了库存减少、工单成本增加。', steps: ['菜单：生产管理 → 工单发料 → 领料单', '【取单】选工单，按 BOM 用量领', '超耗用「超耗领料单」，别直接改数量'], code: '' },
  { name: '委外单', what: '委外加工的指令，含加工商、料、数量、预完工日。', steps: ['菜单：生产管理 → 委外管理 → 委外单', '【新增】选委外供应商、品号、数量', '送料用委外送料单，回来做委外进货单'], code: 'SGMZC02' },
  { name: '盘点单', what: '实际盘点记录，和账面比对后产生盘盈盘亏。', steps: ['菜单：存货管理 → 库存盘点 → 盘点向导', '生成盘点单后按实际点数录', '确认差异再做盈亏调整（会动库存，先备份）'], code: '' },
  { name: '其它入库单', what: '非采购、非生产的入库，比如盘盈、赠品、样机退回。', steps: ['菜单：存货管理 → 库存交易 → 其它入库单', '选仓库、品号、数量、原因', '审核后库存增加'], code: '' }
];

function findDocMention(q0) {
  const q = aliasNorm(q0);
  let best = null;
  for (const d of DOC_INTRO) {
    if (q.indexOf(d.name) >= 0 && (!best || d.name.length > best.name.length)) best = d;
  }
  return best;
}

const HELP_RE = /(我不会|不会用|不会操作|不太会|教我用|教我一下|怎么用|怎么操作|有什么用|干嘛的|干什么的|是做什么|做什么的)/;
/** 更具体的意图：问字段位置 / 问菜单位置 —— 命中时「介绍/引导」必须让位 */
const FILL_ANY_RE = /(怎么填|怎么录|怎么输入|怎么维护|在哪填|在哪录|在哪输入|在哪维护|在哪里填|在哪儿填|在哪里录|在哪儿录)/;
const MENU_ANY_RE = /(在哪个?菜单|在哪打开|在哪里打开|在哪个功能|在哪能找到|在哪儿打开|在哪个地方|在哪里\s*[？?]?$|在哪儿\s*[？?]?$)/;

function askDocIntro(q) {
  const d = findDocMention(q);
  if (!d) return null;
  const bare = q.replace(/[\s？?。.！!，,]/g, '');
  const isBare = bare === d.name;
  if (FILL_ANY_RE.test(q) || MENU_ANY_RE.test(q)) return null; // 更具体的意图优先
  if (!isBare && !HELP_RE.test(q)) return null;
  const teach = /我不会|不会用|不会操作|不太会|教我用|教我一下|怎么用|怎么操作/.test(q);
  return {
    kind: 'intro',
    title: d.name + (teach ? '：三步上手' : '：它是干嘛的'),
    summary: d.what,
    steps: d.steps,
    menu: { name: d.name, code: d.code, full: d.code ? (menuPath(d.code) || d.name) : d.name },
    path: '/train',
    actionLabel: '打开 05 培训',
    url: '',
    note: '',
    checks: [],
    next: [],
    suggestions: []
  };
}

// 已知字段名集合（来自 DFM 缓存）：用来判断「计件工资怎么录入」这种
// 没有提单据、头部也不是字段名的问题，别误判成「某个字段在哪填」
let kbLabelCache = null;
function fieldLabelSet() {
  if (kbLabelCache) return kbLabelCache;
  const set = new Set();
  const BAD = ['速查', '结束', '用户自定义', '打印', '取单'];
  try {
    const dirs = [path.join(BASE_DIR, 'kb', 'forms'), path.join(__dirname, '..', 'kb', 'forms')];
    for (const dir of dirs) {
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.json')) continue;
        let j = null;
        try { j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (_) { continue; }
        const arr = Array.isArray(j) ? j : (j.fields || []);
        for (const it of arr) {
          const lb = String((it && it.label) || '').trim();
          if (lb && lb.length <= 8 && BAD.indexOf(lb) < 0) set.add(lb);
        }
      }
    }
  } catch (_) { /* ignore */ }
  kbLabelCache = set;
  return set;
}

async function askFieldWhere(q) {
  const FILL_RE = /(怎么填|怎么录|怎么输入|怎么维护|在哪填|在哪录|在哪输入|在哪维护|在哪里填|在哪儿填|在哪里录|在哪儿录)/;
  const idx = q.search(FILL_RE);
  if (idx <= 0) return null;
  const head = q.slice(0, idx).replace(/[，,。？?\s]+$/, '');
  const docs = askFieldWherePickDocs(q);
  if (!docs.length && !fieldLabelSet().has(head)) return null;
  let label = head;
  for (const d of docs) {
    if (label.indexOf(String(d.name)) >= 0) {
      label = label.replace(String(d.name), '');
      break;
    }
  }
  label = label.replace(/^(请问|那个|这个|一下)/, '').replace(/^的+/, '').replace(/的+$/, '').trim();
  if (label.length < 2) {
    const d0 = docs[0];
    if (d0) {
      let fs = [];
      try { fs = UI.dfmFields(d0.code) || []; } catch (e) { fs = []; }
      const BAD = ['速查', '结束', '用户自定义', '打印', '取单'];
      const names = fs
        .map(function (f) { return String(f.label || '').trim(); })
        .filter(function (x) { return x && x !== d0.name && BAD.indexOf(x) < 0 && x.length <= 8; })
        .filter(function (x, i, a) { return a.indexOf(x) === i; })
        .slice(0, 12);
      return {
        kind: 'clarify',
        title: d0.name + '里，你想问哪个字段？',
        summary: '这张单里我认得这些字段，点一个我直接圈给你看；也可以在问题里写清楚字段名。',
        field: { doc: d0.name, code: d0.code, label: '' },
        options: names.length ? names : [],
        url: '',
        note: '',
        checks: [],
        next: [],
        suggestions: []
      };
    }
    return null;
  }
  if (!docs.length) {
    // 问句里没提单据：反问他哪张单，别硬猜
    const COMMON = ['采购底稿', '采购单', '进货单', '销货单', '订单', '请购单'];
    const menuAll = loadMenu() || [];
    const options = COMMON.filter(function (nm) {
      return menuAll.some(function (it) { return it.name === nm; });
    });
    return {
      kind: 'clarify',
      title: '哪张单的「' + label + '」？',
      summary: '「' + label + '」好几张单里都有，告诉我是哪张，我直接打开并圈给你看。',
      field: { label: label },
      options: options.length ? options : ['采购底稿', '采购单', '进货单'],
      url: '',
      note: '',
      checks: [],
      next: [],
      suggestions: []
    };
  }
  for (const d of docs) {
    let fields = [];
    try {
      fields = UI.dfmFields(d.code) || [];
    } catch (e) {
      fields = [];
    }
    if (!fields.length) continue;
    const hit =
      fields.find(function (f) { return f.label === label; }) ||
      fields.find(function (f) { return f.label.indexOf(label) >= 0; }) ||
      fields.find(function (f) { return label.indexOf(f.label) >= 0 && f.label.length >= 2; });
    if (!hit) continue;
    try {
      await UI.locate(d.code, d.name, 'open');
      await new Promise(function (r) { setTimeout(r, 1200); });
    } catch (e) { /* 打不开就试着直接圈 */ }
    const marked = await UI.fieldMark(d.code, hit.label);
    return {
      kind: 'field',
      title: '在哪儿填：' + hit.label,
      summary: '「' + hit.label + '」在「' + d.name + '」这张单里，已经帮你打开并圈出来了。',
      field: {
        doc: d.name,
        code: d.code,
        label: hit.label,
        menu: menuPath(d.code) || d.name
      },
      url: marked && marked.ok ? marked.url : '',
      note: marked && marked.ok ? '' : (marked && marked.error) || '',
      checks: [],
      next: [],
      suggestions: []
    };
  }
  return null;
}

/** 「XX 在哪个菜单」：按菜单快照找，再标出来 */
async function askMenuWhere(q) {
  let name = '';
  let exactOnly = false;
  const M = /([\u4e00-\u9fa5A-Za-z0-9]{2,14})\s*(?:在哪个?菜单|在哪打开|在哪里打开|在哪个功能|在哪能找到|在哪儿打开)/.exec(q);
  if (M) {
    name = M[1];
  } else {
    const M2 = /([\u4e00-\u9fa5A-Za-z0-9]{2,14})\s*(?:在\s*哪\s*里?|在\s*哪\s*儿|在哪个地方)\s*[？?]?$/.exec(q);
    if (!M2) return null;
    name = M2[1];
    exactOnly = true;
  }
  name = name.replace(/^(请问|那个|这个|一下)/, '').replace(/^的/, '').trim();
  if (name.length < 2) return null;
  const alias = aliasNorm(name);
  const searchName = alias !== name ? alias : name;
  const hits = menuSearchSmart(searchName, 3);
  if (!hits.length) return null;
  if (exactOnly && hits[0].name !== searchName) return null;
  const top = hits[0];
  let url = '';
  try {
    const r = await UI.locate(top.code, top.name, '');
    url = (r && r.ok && r.url) || '';
  } catch (e) { /* 标不出来也照常回答 */ }
  return {
    kind: 'menu',
    title: '在哪儿打开：' + top.name,
    summary: '「' + top.name + '」在「' + (top.full || top.name) + '」' + (url ? '，已经帮你在菜单里圈出来了。' : '。'),
    field: null,
    menu: { name: top.name, code: top.code, full: top.full || top.name },
    url: url,
    note: '',
    others: hits.slice(1).map(function (it) { return it.full || it.name; }),
    checks: [],
    next: [],
    suggestions: []
  };
}

/** 安装 / 连库 / 清洗 这类「该去哪、按什么顺序做」的引导 */
const ASK_GUIDES = [
  {
    id: 'install-client',
    actionLabel: '打开安装页',
    test: /装客户|客户端怎么装|怎么装|装系统|安装易助/,
    title: '客户机安装：直接拷服务器那份就行',
    path: '/install',
    steps: [
      '服务器上先把易助装好、补丁打完、能正常用',
      '把服务器上整个 TPA 目录拷到客户机（不用再装、不用再打补丁）',
      '客户机没装库，所以要让它连服务器：把 connect.xml 里的服务器地址改过去',
      '打开易助联机向导，填服务器地址 + 数据库账号密码，点「联机测试」',
      '测试通过再进系统'
    ],
    where: ['02 安装 → 快速复制', '02 安装 → 装完做联机测试']
  },
  {
    id: 'db-fail',
    actionLabel: '打开系统设置',
    test: /连不上|连不了|连接失败|打不开数据库|数据库连不/,
    title: '连不上库：先确认三件事',
    path: '/settings',
    steps: [
      '服务器地址对不对（本机就是 127.0.0.1，别人机器要写服务器的 IP 或机器名）',
      'SQL Server 服务有没有在跑（服务里看 MSSQLSERVER 是否「正在运行」）',
      '账号密码对不对（一般 sa），以及这个账号有没有可能是只读',
      '都对了还连不上，看一下防火墙有没有拦 1433'
    ],
    where: ['系统设置 → 数据库连接']
  },
  {
    id: 'clean-fail',
    actionLabel: '打开数据清洗',
    test: /清洗|导入失败|导不进去|模板/,
    title: '数据清洗：先选模板，再看校验',
    path: '/clean',
    steps: [
      '先选目标模板（一张单据一套模板）',
      '再选客户数据文件（xls/xlsx）',
      '点「读取」，系统会按列名自动匹配',
      '看下面「校验问题」，红色是必填为空，黄色是近似匹配要人确认',
      '补完默认值，点「生成」导出可直接导入的 XLS'
    ],
    where: ['07 期初 → 数据清洗与导入']
  },
  {
    id: 'base-data',
    actionLabel: '打开 05 培训',
    test: /基础资料|主数据|建档|客户信息|供应商信息|商品信息/,
    title: '主数据：客户 / 供应商 / 商品，先建这三样',
    path: '/train',
    steps: [
      '客户信息：基本信息 → 客户信息 → 客户信息（简称要短，报表列宽有限）',
      '供应商信息：基本信息 → 供应商信息 → 供应商信息（全称按营业执照抄）',
      '商品信息：基本信息 → 商品信息 → 商品信息（品号规则先定好，后面改很麻烦）',
      '仓库：基本信息 → 基本信息 → 仓库信息（存货仓/非存货仓要分清，非存货仓不暂估）',
      '建完用「清单」类报表核对一遍有没有重复'
    ],
    where: ['基本信息 → 客户信息', '基本信息 → 供应商信息', '基本信息 → 商品信息']
  },
  {
    id: 'sale-flow',
    actionLabel: '打开 05 培训',
    test: /销售|销货|接单|报价|出货/,
    title: '销售：报价 → 订单 → 销货 → 应收',
    path: '/train',
    steps: [
      '先有客户信息、商品信息（没有这两个，订单选不到东西）',
      '报价单：销售管理 → 报价管理 → 报价单（可选，客户要报价才做）',
      '订单：销售管理 → 订单管理 → 订单（客户、料号、数量、交期；审核后采购/生产才看得到）',
      '销货单：销售管理 → 销货管理 → 销货单（从订单取单，按实际出货数量录）',
      '审完销货单 → 库存减少 → 应收应付那边自动挂应收',
      '月底：应收应付 → 管理报表 → 应收账款对账单；收款后录 应收应付 → 应收账款管理 → 收款单'
    ],
    where: ['销售管理 → 订单管理 → 订单', '销售管理 → 销货管理 → 销货单']
  },
  {
    id: 'stock-count',
    actionLabel: '打开 05 培训',
    test: /盘点|盘盈亏|盘库/,
    title: '库存盘点：向导 → 盘点单 → 盈亏调整',
    path: '/train',
    steps: [
      '存货管理 → 库存盘点 → 盘点向导（生成盘点任务）',
      '存货管理 → 库存盘点 → 盘点单（按实际点数录，录错了会直接变成盈亏）',
      '存货管理 → 库存盘点 → 盘点卡（打印出来现场用）',
      '看完差异用 存货管理 → 库存盘点 → 库存盘盈亏表 核对',
      '确认无误再做盈亏调整（这一步会动库存，做之前先备份）'
    ],
    where: ['存货管理 → 库存盘点 → 盘点向导', '存货管理 → 库存盘点 → 盘盈亏表']
  },
  {
    id: 'stock-io',
    actionLabel: '打开 05 培训',
    test: /库存交易|入库|出库|调拨|移转|盘盈亏/,
    title: '库存异动：入库 / 出库 / 移转',
    path: '/train',
    steps: [
      '采购来的货走 采购管理 → 采购入库 → 进货单（会带出库存增加）',
      '生产完工走 生产管理 → 完工入库 → 生产入库单',
      '其他来源（盘盈、赠品）走 存货管理 → 库存交易 → 其它入库单',
      '非采购非生产的出库走 存货管理 → 库存交易 → 其它出库单',
      '查结存：存货管理 → 管理报表 → 分库存量表 / 库存汇总表'
    ],
    where: ['存货管理 → 库存交易 → 其它入库单', '存货管理 → 管理报表 → 分库存量表']
  },
  {
    id: 'mfg-flow',
    actionLabel: '打开 05 培训',
    test: /生产|工单|领料|完工|制造/,
    title: '生产：工单 → 领料 → 完工入库',
    path: '/train',
    steps: [
      '先有商品信息里的 BOM（没有 BOM，物料需求算不出来）',
      '工单：生产管理 → 工单管理 → 工单（来源可以是订单或手工）',
      '领料：生产管理 → 工单发料 → 领料单（超耗用「超耗领料单」）',
      '完工：生产管理 → 完工入库 → 生产入库单',
      '委外加工的料，走 生产管理 → 委外管理 → 委外单 / 委外送料单'
    ],
    where: ['生产管理 → 工单管理 → 工单', '生产管理 → 工单发料 → 领料单']
  },
  {
    id: 'cash-bank',
    actionLabel: '打开 05 培训',
    test: /银行对账|现金|票据|银行/,
    title: '现金银行：对账单 → 银行对账',
    path: '/train',
    steps: [
      '先从银行导出对账单（Excel/文本都行）',
      '现金银行 → 基础设置 → 定义银行对账单引入格式（格式对不上就改这里）',
      '现金银行 → 银行对账 → 录入银行对账单',
      '和对账结果核对差异，差异项做出纳日记账调整'
    ],
    where: ['现金银行 → 银行对账 → 录入银行对账单']
  },
  {
    id: 'ar-ap',
    actionLabel: '打开 05 培训',
    test: /应收|应付|收款|付款/,
    title: '应收应付：开账 → 对账 → 收付款',
    path: '/train',
    steps: [
      '应收：应收应付 → 应收账款管理 → 应收账款开账（期初挂账）',
      '应付：应收应付 → 应付账款管理 → 应付账款开账',
      '对账：应收应付 → 管理报表 → 应收账款对账单 / 应付账款对账单',
      '收款：应收应付 → 应收账款管理 → 收款单（或批量生成）',
      '付款：应收应付 → 应付账款管理 → 付款单',
      '明细查不到就看 应收账款明细表 / 应付账款明细表'
    ],
    where: ['应收应付 → 应收账款管理 → 收款单', '应收应付 → 应付账款管理 → 付款单']
  },
];

var _rootsCache = null;
function loadRoots() {
  if (_rootsCache) return _rootsCache;
  let list = [];
  // 优先 require（打包/开发都能定位到随包资源），失败再回退文件读取
  try {
    const mod = require(path.join(__dirname, '..', 'kb', 'roots.json'));
    list = (mod && mod.roots) || (Array.isArray(mod) ? mod : []);
  } catch (e1) {
    const cands = [path.join(BASE_DIR, 'kb', 'roots.json'), path.join(__dirname, '..', 'kb', 'roots.json')];
    for (let k = 0; k < cands.length; k++) {
      try {
        const j = JSON.parse(fs.readFileSync(cands[k], 'utf8'));
        const arr = (j && j.roots) || (Array.isArray(j) ? j : []);
        if (arr && arr.length) { list = arr; break; }
      } catch (e2) { /* 试下一个 */ }
    }
  }
  list = (list || []).map(function (r) {
    let sy = r && r.symptoms;
    if (typeof sy === 'string') sy = [sy];
    if (!Array.isArray(sy)) sy = [];
    r.symptoms = sy.filter(function (s) { return s && String(s).length >= 6; });
    let dc = r && r.docs;
    if (typeof dc === 'string') dc = [dc];
    r.docs = Array.isArray(dc) ? dc : [];
    return r;
  });
  _rootsCache = list;
  return _rootsCache;
}

function askRoot(q) {
  const list = loadRoots();
  if (!list.length) return null;
  let bestRoot = null, bestHit = 0;
  list.forEach(function (r) {
    let hit = 0;
    (r.symptoms || []).forEach(function (s) { if (s && q.indexOf(s) >= 0) hit += 2; });
    (r.docs || []).forEach(function (d) { if (d && q.toUpperCase().indexOf(String(d).toUpperCase()) >= 0) hit += 1; });
    if (hit > bestHit) { bestHit = hit; bestRoot = r; }
  });
  if (!bestRoot || bestHit < 2) return null;
  return bestRoot;
}

// 客户画像里学到的「你们家的规矩」→ 挂到诊断卡上（用户 m14881 要的「答案里就能带」）
var QUIRK_HINT = {
  'allow-edit-price': '改完记得在备注写原因',
  'unit-convert': '新增商品先维护单位换算，别等领料报错',
  'tax-default': '税率/币种取商品信息或供应商，单据上改不了',
  'fixed-field': '字段被设成固定了，要改先取消固定'
};
var QUIRK_WHEN = {
  'allow-edit-price': /单价|价格|改价|底稿|采购单|进货单/,
  'unit-convert': /单位|换算|领料|进货|工单/,
  'tax-default': /税|凭证|发票|核价|币种/,
  'fixed-field': /字段|只读|固定|不可改/
};
var QUIRK_ID = {
  'allow-edit-price': /draft|price|po-|pur/i,
  'unit-convert': /unit|convert|pick|mrp|po-|inv/i,
  'tax-default': /tax|vou|invoice|price/i,
  'fixed-field': /field|fixed|readonly/i
};
function quirksFor(root, prof) {
  if (!prof || !Array.isArray(prof.quirks)) return [];
  var id = String((root && root.id) || '');
  var text = [id, root && root.name, root && root.why, (root && (root.how || []).join(' '))].filter(Boolean).join(' ');
  return prof.quirks.filter(function (q) {
    var when = QUIRK_WHEN[q.key];
    var byId = QUIRK_ID[q.key];
    return (when && when.test(text)) || (byId && byId.test(id));
  }).slice(0, 2).map(function (q) {
    return {
      key: q.key,
      text: String(q.text || ''),
      hint: QUIRK_HINT[q.key] || '',
      evidence: (q.evidence && q.evidence.source) || ''
    };
  });
}

function rootCard(r) {
  r = Object.assign({ where: [], steps: [], checks: [], notes: [], next: [] }, r);
  ['how', 'steps', 'caveats', 'where', 'notes', 'next', 'checks', 'docs'].forEach(function (k) {
    if (r[k] && !Array.isArray(r[k])) r[k] = [r[k]];
    if (!Array.isArray(r[k])) r[k] = [];
  });
  if (Array.isArray(r.why)) r.why = r.why.join(' ');
  if (Array.isArray(r.weCan)) r.weCan = r.weCan.join('；');
  r.why = String(r.why || '');
  r.weCan = String(r.weCan || '');
  const why = String(r.why || '');
  const we = String(r.weCan || '');
  return {
    kind: 'root',
    rootId: r.id,
    title: r.name,
    summary: why + (we ? '\n\n' + (/^我们/.test(we) ? '' : '我们能帮到哪：\n') + we : ''),
    module: r.module,
    checkLabel: (r.check && r.check.label) || '',
    checkIntent: (r.check && r.check.intent) || '',
    quirks: (function () { try { return quirksFor(r, loadProfile()); } catch (e) { return []; } })(),
    quirkLines: (function () {
      try {
        return quirksFor(r, loadProfile()).map(function (q) { return '你们家' + q.text + (q.hint ? ' —— ' + q.hint : ''); });
      } catch (e) { return []; }
    })(),
    steps: r.how || [],
    weCan: we,
    caveats: r.caveats || [],
    where: [],
    entries: (r.how || []).map(function (h, i2) { return { n: i2 + 1, title: h, desc: '' }; }),
    checks: [],
    suggestions: [],
    abilities: [],
    notes: [],
    next: (function () {
      var base = (r.caveats || []).slice();
      try {
        quirksFor(r, loadProfile()).forEach(function (q) { base.push('你们家' + q.text + (q.hint ? ' —— ' + q.hint : '')); });
      } catch (e) {}
      return base;
    })()
  };
}

function askGuide(q) {
  if (FILL_ANY_RE.test(q) || MENU_ANY_RE.test(q)) return null; // 更具体的意图优先
  if (!/(怎么|如何|流程|步骤|要建什么|先建什么|做什么|我不会)/.test(q)) return null;
  const g = ASK_GUIDES.find(function (it) { return it.test.test(q); });
  if (!g) return null;
  return {
    kind: 'guide',
    title: g.title,
    summary: '按这个顺序做，卡住了再问我。',
    steps: g.steps,
    where: g.where,
    path: g.path,
    actionLabel: g.actionLabel || '去这个页面',
    checks: [],
    next: [],
    suggestions: []
  };
}

const DOC_ALIAS = {
  '采购入库单': '进货单', '收货单': '进货单', '收料单': '进货单',
  '到货单': '进货单', '入库单': '进货单', '进货入库单': '进货单',
  '采购订单': '采购单', 'PO单': '采购单', 'po单': '采购单',
  '底稿': '采购底稿',
  '销售订单': '订单', '出货单': '销货单', '发货单': '销货单', '销售出库单': '销货单',
  '生产工单': '工单', '制令单': '工单', '制令': '工单',
  '领料': '领料单', '委外加工单': '委外单', '外协单': '委外单',
  '其他入库单': '其它入库单',
  '客户资料': '客户信息', '客户档案': '客户信息',
  '供应商资料': '供应商信息', '供应商档案': '供应商信息', '厂商': '供应商',
  '品号信息': '商品信息', '料号信息': '商品信息', '物料信息': '商品信息',
  '品号': '商品', '料号': '商品',
  '厂商价格': '供应商商品价格', '供应商价格': '供应商商品价格'
};
const DOC_ALIAS_KEYS = Object.keys(DOC_ALIAS).sort(function (a, b) { return b.length - a.length; });

/** 客户口语 → 系统叫法（入库单/收料单 → 进货单） */
function aliasNorm(text) {
  let t = String(text || '');
  for (let i = 0; i < DOC_ALIAS_KEYS.length; i++) {
    const k = DOC_ALIAS_KEYS[i];
    const c = DOC_ALIAS[k];
    if (t.indexOf(k) < 0) continue;
    // 已经是系统叫法（如「采购底稿」里含「底稿」）就别再替换，避免变成「采购采购底稿」
    if (c.indexOf(k) >= 0 && t.indexOf(c) >= 0) continue;
    t = t.split(k).join(c);
  }
  return t;
}

/** 先用原名查，查不到再用系统叫法查（入库单 → 进货单） */
function menuSearchSmart(name, n) {
  const a = menuSearch(name, n);
  if (a.length) return a;
  const c = aliasNorm(name);
  return c === name ? a : menuSearch(c, n);
}

const ASK_ABILITIES = [
  { label: '打开单据', example: '帮我打开采购单' },
  { label: '字段在哪填', example: '采购底稿的单号在哪填' },
  { label: '单据在哪个菜单', example: '采购单在哪里' },
  { label: '这张单是干嘛的', example: '进货单有什么用' },
  { label: '某个流程怎么走', example: '销售怎么走' },
  { label: '抛转/审核卡住了', example: '采购底稿抛转不了' }
];

/**
 * 答不上来的问题落盘：每周复盘用（tools/kb-unanswered.py）
 * 位置：<userData>/kb-unanswered.jsonl，一行一条
 */
function logUnanswered(q, extra) {
  try {
    const dir = BASE_DIR;
    const file = path.join(dir, 'kb-unanswered.jsonl');
    const row = {
      t: new Date().toISOString(),
      q: String(q || '').slice(0, 200),
      kind: (extra && extra.kind) || 'unknown',
      hint: (extra && extra.hint) || ''
    };
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
  } catch (e) { /* 记录失败不影响回答 */ }
}


// ── 单号级只读查验：审核状态 / 明细行数（供根因卡 check 用）─────────────
const DOCSTATE_TABLES = {
  PURCC02: { name: '请购单', head: 'DCSHCA', no: 'HCA001', aud: 'HCA904', det: 'DCSHCB', detNo: 'HCB001' },
  PURCC03: { name: '采购底稿', head: 'DCSHCA', no: 'HCA001', aud: 'HCA904', det: 'DCSHCB', detNo: 'HCB001' },
  PURCC04: { name: '采购单', head: 'DCSHCA', no: 'HCA001', aud: 'HCA904', det: 'DCSHCB', detNo: 'HCB001' },
  PURCC05: { name: '核价单', head: 'DCSHCA', no: 'HCA001', aud: 'HCA904', det: 'DCSHCB', detNo: 'HCB001' },
  PURCC07: { name: '采购变更单', head: 'DCSHCA', no: 'HCA001', aud: 'HCA904', det: 'DCSHCB', detNo: 'HCB001' },
  PURJC06: { name: '进货单', head: 'DCSHDA', no: 'HDA001', aud: 'HDA904', det: 'DCSHDB', detNo: 'HDB001' }
};

async function handleDocState(req, res) {
  const u = new URL(req.url, 'http://127.0.0.1');
  const doc = String(u.searchParams.get('doc') || '').toUpperCase();
  const no = String(u.searchParams.get('no') || '').trim();
  const m = DOCSTATE_TABLES[doc];
  if (!m) return sendJSON(res, 400, { ok: false, error: '暂不支持这种单据：' + (doc || '(空)') });
  if (!no) return sendJSON(res, 400, { ok: false, error: '缺少单号' });
  try {
    const p = await getPool();
    const head = await p.request().input('no', sql.NVarChar, no)
      .query('SELECT TOP 1 ' + m.no + " AS no, ISNULL(CONVERT(varchar(19)," + m.aud + ",120),'') AS audAt FROM " + m.head + ' WHERE ' + m.no + ' = @no');
    if (!head.recordset.length) return sendJSON(res, 404, { ok: false, error: '库里没有这张单：' + no });
    const row = head.recordset[0];
    const det = await p.request().input('no', sql.NVarChar, no)
      .query('SELECT COUNT(*) AS n FROM ' + m.det + ' WHERE ' + m.detNo + ' = @no');
    sendJSON(res, 200, {
      ok: true, doc, docName: m.name, no: row.no,
      audited: !!row.audAt, audAt: row.audAt || '', lines: det.recordset[0].n
    });
  } catch (e) {
    sendJSON(res, 500, { ok: false, error: e.message });
  }
}

// 按根因 id 直接取卡片（前端「也可能是」chip 点一下换根因用）
async function handleRootById(req, res) {
  const u = new URL(req.url, 'http://127.0.0.1');
  const id = String(u.searchParams.get('id') || '').trim();
  const roots = loadRoots();
  const r = (roots || []).find(function (x) { return x.id === id; });
  if (!r) return sendJSON(res, 404, { ok: false, error: '没有这条根因：' + id });
  const card = rootCard(r);
  if (r.where && r.where.length) card.where = r.where;
  card.ok = true; card.kind = 'root'; card.question = ''; card.elapsedMs = 0;
  sendJSON(res, 200, card);
}


// 采购底稿真检查：未审核底稿 + 单价为 0 的明细（只读）
async function checkDraftRows() {
  const out = [];
  try {
    const p = await getPool();
    const un = await p.request().query(
      "SELECT TOP 6 HCA001 AS no FROM DCSHCA WHERE ISNULL(HCA904,'')='' AND HCA001 LIKE '2%' ORDER BY HCA001 DESC");
    if (un.recordset.length) {
      out.push({ label: '还没审核的采购底稿', title: '还没审核的采购底稿',
        detail: '没审核的底稿不会出现在采购单的抛转列表里',
        rows: un.recordset.map(function (r) { return r.no; }) });
    }
    const z = await p.request().query(
      "SELECT TOP 6 B.HCB001 AS no, B.HCB003 AS item FROM DCSHCB B " +
      "JOIN DCSHCA A ON A.HCA001 = B.HCB001 " +
      "WHERE ISNULL(A.HCA904,'')='' AND ISNULL(B.HCB016,0) = 0 ORDER BY B.HCB001 DESC");
    if (z.recordset.length) {
      out.push({ label: '单价还是 0 的明细', title: '单价还是 0 的明细',
        detail: '抛转要取采购单价，没有价格的行会被拦下',
        rows: z.recordset.map(function (r) { return r.no + ' / ' + (r.item || ''); }) });
    }
  } catch (e) { /* 查不到就不显示，不影响卡片 */ }
  return out;
}


// ── 客户画像扫描（全只读，产物放项目目录 source\projects\<db>.json）──────
async function handleScanProfile(req, res) {
  try {
    const p = await getPool();
    const one = async function (sqlText) {
      try { const r = await p.request().query(sqlText); const row = (r.recordset && r.recordset[0]) || {}; const k = Object.keys(row)[0]; return Number(row[k] || 0); }
      catch (e) { return -1; }
    };
    const path = require('path'); const fs = require('fs');

    // ?evid=DCSH,QMS → 表族取证：行数 + 前 3 行样本（原样输出，不做解释）
    const evid = new URL(req.url, 'http://127.0.0.1').searchParams.get('evid');
    if (evid !== null) {
      const pres = String(evid || '').split(',').map(function (x) { return x.trim().toUpperCase(); }).filter(Boolean);
      const rt = await p.request().query("SELECT TABLE_NAME AS n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME");
      const all = rt.recordset.map(function (r) { return r.n; });
      const picked = all.filter(function (n) { return pres.some(function (pre) { return n.toUpperCase().indexOf(pre) === 0; }); });
      const out = [];
      for (const tb of picked) {
        const item = { table: tb, rows: -1, cols: [], sample: [] };
        try {
          const c = await p.request().query('SELECT COUNT(*) AS n FROM ' + tb + ' WITH (NOLOCK)');
          item.rows = Number(c.recordset[0].n || 0);
          if (item.rows > 0) {
            const s2 = await p.request().query('SELECT TOP 3 * FROM ' + tb + ' WITH (NOLOCK)');
            const recs = s2.recordset || [];
            if (recs.length) {
              const keys = Object.keys(recs[0]).slice(0, 8);
              item.cols = keys;
              item.sample = recs.map(function (r) {
                return keys.map(function (k) {
                  let v = r[k];
                  if (v instanceof Date) v = v.toISOString().slice(0, 19);
                  return v === null || v === undefined ? '' : String(v).slice(0, 24);
                });
              });
            }
          }
        } catch (e) { item.err = e.message; }
        out.push(item);
      }
      return sendJSON(res, 200, { ok: true, prefix: pres, tables: out });
    }

    // ?tables=QMS,SGM  → 只列真实表名（不猜、不推断）
    const qs = new URL(req.url, 'http://127.0.0.1').searchParams;
    const probe = qs.get('tables');
    if (probe !== null) {
      const pres = String(probe || '').split(',').map(function (x) { return x.trim().toUpperCase(); }).filter(Boolean);
      const rs = await p.request().query("SELECT TABLE_NAME AS n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME");
      const all = rs.recordset.map(function (r) { return r.n; });
      const hit = pres.length ? all.filter(function (n) { return pres.some(function (pre) { return n.toUpperCase().indexOf(pre) === 0; }); }) : all;
      return sendJSON(res, 200, { ok: true, total: all.length, prefix: pres, tables: hit });
    }
    const cfg = await p.request().query('SELECT DB_NAME() AS db, @@SERVERNAME AS srv');
    const db = cfg.recordset[0].db, srv = cfg.recordset[0].srv;

    const prof = { customer: db, db: db, server: srv, scannedAt: new Date().toISOString(), chains: {}, audit: {}, templates: [], quirks: [], terms: {}, evidence: {} };

    // 环节：有单据量 = 走
    // 表名全部来自 ?evid 取证 + 用户确认，不许猜（缺证据的环节宁可不列）
    const chainDefs = [
      ['采购底稿', 'DCSHCA'], ['采购单', 'DCSHCA'], ['进货单', 'DCSHDA'],
      ['来料检验', 'QMSMFA'], ['工单', 'SGMRAA'],
      ['生产领料', 'SGMRBA'], ['生产入库', 'SGMSAA'],
      ['会计凭证', 'KJSNDA'], ['应收', 'YSFGDA'], ['应付', 'YSFGQA']
    ];
    for (const [name, tbl] of chainDefs) {
      const n = await one('SELECT COUNT(*) AS n FROM ' + tbl + ' WITH (NOLOCK)');
      prof.chains[name] = { rows: n, mode: n > 0 ? '走' : (n === 0 ? '不走' : '未知'), conf: n > 30 ? 0.95 : (n > 0 ? 0.7 : 0.9), ev: tbl + ' 行数 ' + n };
    }

    // 审核习惯：底稿 / 进货单
    const auditPairs = [['采购底稿', 'DCSHCA', 'HCA904'], ['进货单', 'DCSHDA', 'HDA904']];
    for (const [name, head, aud] of auditPairs) {
      const total = await one('SELECT COUNT(*) AS n FROM ' + head + ' WITH (NOLOCK)');
      const done = await one("SELECT COUNT(*) AS n FROM " + head + " WITH (NOLOCK) WHERE ISNULL(" + aud + ",'') <> ''");
      if (total > 0 && done >= 0) {
        prof.audit[name] = { total: total, audited: done, rate: Math.round((done / total) * 100) / 100, ev: head + ' 已审 ' + done + '/' + total };
      }
    }

    // 模板：kb/templates 目录 + 名字
    const dirs = [path.join(__dirname, '..', 'kb', 'templates'), path.join(BASE_DIR, 'kb', 'templates')];
    for (const d of dirs) {
      try { if (fs.existsSync(d)) { prof.templates = fs.readdirSync(d).filter(function (f) { return /\.(xlsx|xls)$/i.test(f); }).slice(0, 40); break; } } catch (e) {}
    }

    // 术语
    try {
      const syn = require(path.join(__dirname, '..', 'kb', 'synonyms.json'));
      prof.terms = syn || {};
    } catch (e) {}

    const outDir = path.join(__dirname, '..', 'projects');
    try { if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true }); } catch (e) {}
    const outFile = path.join(outDir, db + '.json');
    let saved = outFile;
    try { fs.writeFileSync(outFile, JSON.stringify(prof, null, 2), 'utf8'); }
    catch (e) { saved = ''; }

    sendJSON(res, 200, { ok: true, db: db, server: srv, file: saved, profile: prof });
  } catch (e) {
    sendJSON(res, 500, { ok: false, error: e.message });
  }
}

let _profCache = null;
function loadProfile() {
  if (_profCache) return _profCache;
  try {
    const dir = path.join(__dirname, '..', 'projects');
    const files = fs.readdirSync(dir).filter(function (f) { return f.slice(-5) === '.json'; });
    if (!files.length) return null;
    files.sort(function (a, b) { return fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs; });
    _profCache = JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8'));
  } catch (eProfLoad) { _profCache = null; }
  return _profCache;
}

let _rcMapCache = null;
function loadRootChainMap() {
  if (_rcMapCache !== null) return _rcMapCache;
  try {
    const cands = [path.join(BASE_DIR, 'kb', 'root-chain-map.json'), path.join(__dirname, '..', 'kb', 'root-chain-map.json')];
    for (let i = 0; i < cands.length; i++) {
      if (fs.existsSync(cands[i])) { _rcMapCache = JSON.parse(fs.readFileSync(cands[i], 'utf8')); return _rcMapCache; }
    }
  } catch (eRcMap) {}
  _rcMapCache = { roots: [] };
  return _rcMapCache;
}
function chainOfRoot(id) {
  const m = loadRootChainMap();
  const hit = (m.roots || []).find(function (x) { return x.id === id; });
  return hit ? hit.chain : null;
}

async function handleAsk(req, res) {
  const t0 = Date.now();
  let body = {};
  try {
    const raw = await readBody(req);
    body = raw ? JSON.parse(raw) : {};
  } catch (e) {
    body = {};
  }
  let q = String(body.q || '').trim();
  if (!q) return sendJSON(res, 400, { error: '问一句吧，比如「采购底稿抛转不了」' });
  // 前端带过来的上一轮主题：把「在哪填」「怎么用」这类补成完整问句
  const ctx = body.ctx && typeof body.ctx === 'object' ? body.ctx : {};
  if (ctx.doc && q.length <= 8 && /^(在哪|哪儿|哪里|怎么|如何|我不会|不会)/.test(q)) {
    q = String(ctx.doc) + (ctx.label ? '的' + ctx.label : '') + q;
  }
  // 只说「我不会」：别当空问题，反问他是哪张单/哪一步
  if (/^(我)?(不会|不会用|不会操作|不太会|不会弄|不会做)\s*[。!！?？]?$/.test(q)) {
    return sendJSON(res, 200, {
      ok: true,
      kind: 'clarify',
      intent: 'clarify',
      question: q,
      title: '没事，说说是哪一步卡住了',
      summary: '告诉我是哪张单、或者哪个地方不会，我直接把该点的位置圈给你看。',
      field: { label: '' },
      options: DOC_INTRO.slice(0, 6).map(function (d) { return d.name; }),
      menu: null,
      url: '',
      note: '',
      checks: [],
      next: [],
      suggestions: [],
      elapsedMs: Date.now() - t0
    });
  }
  // 「X 我不会 / X 有什么用」：先讲清楚它是干嘛的 + 三步上手
  try {
    const introOut = askDocIntro(q);
    if (introOut) {
      introOut.ok = true;
      introOut.intent = 'intro';
      introOut.question = q;
      introOut.elapsedMs = Date.now() - t0;
      return sendJSON(res, 200, introOut);
    }
  } catch (e) { /* 落回常规 */ }
  // 「打开X」「帮我打开X」：直接去易助里把它打开
  try {
    const openOut = await askOpenDoc(q);
    if (openOut) {
      openOut.ok = true;
      openOut.intent = 'open';
      openOut.question = q;
      openOut.elapsedMs = Date.now() - t0;
      return sendJSON(res, 200, openOut);
    }
  } catch (e) { /* 落回常规 */ }
  // 「XX 在哪填」：先答这个，再谈诊断/题库
  try {
    const fieldOut = await askFieldWhere(q);
    if (fieldOut) {
      fieldOut.ok = true;
      fieldOut.intent = 'field';
      fieldOut.question = q;
      fieldOut.elapsedMs = Date.now() - t0;
      return sendJSON(res, 200, fieldOut);
    }
  } catch (e) { /* 落回常规 */ }
  try {
    const menuOut = await askMenuWhere(q);
    if (menuOut) {
      menuOut.ok = true;
      menuOut.intent = 'menu';
      menuOut.question = q;
      menuOut.elapsedMs = Date.now() - t0;
      return sendJSON(res, 200, menuOut);
    }
  } catch (e) { /* 落回常规 */ }
  const guideOut = askGuide(q);
  if (guideOut) {
    guideOut.ok = true;
    guideOut.intent = 'guide';
    guideOut.question = q;
    guideOut.elapsedMs = Date.now() - t0;
    return sendJSON(res, 200, guideOut);
  }
  // 根因归类：先判「哪个流程卡住了」（诊断优先于查字典）
  try {
    const rootHit = askRoot(q);
    if (rootHit) {
      const card = rootCard(rootHit);
  if (rootHit && rootHit.where && rootHit.where.length) card.where = rootHit.where;
  card.next = (card.next || []).map(function (x) { return (x && typeof x === 'object') ? (x.label || x.text || '') : String(x); })
    .filter(function (x) { return x && x.indexOf('未审核底稿 / 单价为 0') < 0; });
  card.caveats = (card.caveats || []).map(function (x) { return (x && typeof x === 'object') ? (x.label || x.text || '') : String(x); }).filter(Boolean);
  try {
    var _qprof = loadProfile();
    var _qs = quirksFor(rootHit || {}, _qprof);
    if (_qs.length) card.quirks = _qs;
  } catch (eQ3) {}
  if (rootHit && /^draft/.test(String(rootHit.id || ''))) {
    try { const rows = await checkDraftRows(); if (rows.length) card.checks = rows; } catch (e2) {}
    try {
      const prof = loadProfile();
      if (prof && prof.chains) {
        const ch = prof.chains;
        const on = Object.keys(ch).filter(function (k) { return ch[k].mode === '走'; });
        const off = Object.keys(ch).filter(function (k) { return ch[k].mode === '不走'; });
        const au = prof.audit && prof.audit['采购底稿'];
        let note = '这家客户的环节：' + (on.slice(0, 6).join('、') || '未识别');
        if (au) note += '；采购底稿审核率 ' + Math.round(au.rate * 100) + '%';
        card.profileNote = note;
        if (off.length) card.next = (card.next || []).concat(['这家客户没在用的环节：' + off.join('、')]);
      }
    } catch (eProfUse) {}
  }
      // 同一症状可能对应多种原因：给出「也可能是」候选（点一下换一条根因）
      try {
        const others = loadRoots().map(function (r) {
          if (!r || r.id === rootHit.id) return null;
          let sc = 0;
          (r.symptoms || []).forEach(function (x) { if (x && q.indexOf(x) >= 0) sc += 2; });
          const qu = q.toUpperCase();
          (r.docs || []).forEach(function (x) { if (x && qu.indexOf(String(x).toUpperCase()) >= 0) sc += 1; });
          return sc >= 2 ? { r: r, sc: sc } : null;
        }).filter(Boolean).sort(function (a, b) { return b.sc - a.sc; }).slice(0, 2);
        if (others.length) {
          card.also = others.map(function (x) {
            const nm = String(x.r.name || '');
            const cause = nm.indexOf('：') >= 0 ? nm.split('：')[1] : nm;
            return { id: x.r.id, name: nm, ask: cause };
          });
          card.suggestions = card.also.map(function (x) { return x.ask; });
        }
      } catch (eAlso) {}
      if (card.checkIntent) {
        const it0 = ASK_INTENTS.find(function (x) { return x.id === card.checkIntent; });
        if (it0) {
          try {
            const p0 = await getPool();
            const live = it0.id === 'pending-approvals' ? await askPendingApprovals(p0) : await askDraftThrow(p0);
            if (live && live.entries && live.entries.length) {
              card.entries = card.entries.concat(live.entries);
              card.checked = true;
              card.checkSummary = live.title || '';
            } else {
              card.checkSummary = '实时检查这次没查出问题（数据可能已变化）';
            }
          } catch (eLive) { card.checkSummary = '实时检查这次没跑通，先按下面步骤自查'; }
        }
      }
      card.next = (card.caveats || []).slice().filter(Boolean)
    .filter(function (x) { return String(x).indexOf('未审核底稿 / 单价为 0') < 0; });
  try { (card.quirks || []).forEach(function (q) { card.next.push('你们家' + q.text + (q.hint ? ' —— ' + q.hint : '')); }); } catch (eQn) {}

    try {
      const chOfRoot = chainOfRoot(rootHit.id);
      const prof2 = loadProfile();
      const dbgOff = (function () { try { return String((new URL(req.url, 'http://127.0.0.1')).searchParams.get('dbgOff') || ''); } catch (eD) { return ''; } })();
      const mode = (chOfRoot && prof2 && prof2.chains && prof2.chains[chOfRoot]) ? prof2.chains[chOfRoot].mode : null;
      const isOff = (mode === '不走') || (dbgOff && chOfRoot === dbgOff);
      if (chOfRoot && isOff) card.next = (card.next || []).concat(['这家客户不走「' + chOfRoot + '」环节，上面这条原因可能不适用']);
    } catch (eChain) {}
      card.ok = true;
      card.question = q;
      card.elapsedMs = Date.now() - t0;
      return sendJSON(res, 200, card);
    }
  } catch (eRoot) { /* 根因库异常则跳过，不影响正常问答 */ }

  // 先看是不是我们真能查的诊断问题：能查就以实时诊断为主，知识库条目只作补充
  let vecScores = null;
  try {
    if (embed.status().ready) vecScores = await embed.scoreMap(q, 120);
  } catch (_) { /* 向量不可用就只走字面 */ }
  let kbHits = [];
  let kbErr = '';
  try {
    kbHits = askKb(q, 0, vecScores);
  } catch (e) {
    kbErr = String(e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e);
  }
  if (String(req.url || '').indexOf('dbg=roots') >= 0) {
    const rr = loadRoots();
    const qq = String(body && body.q || '');
    const hit = askRoot(qq);
    return sendJSON(res, 200, { ok: true, kind: 'dbgroots', count: rr.length, ids: rr.slice(0, 5).map(function (x) { return x.id; }), q: qq, hit: hit ? hit.id : null });
  }
  if (String(req.url || '').indexOf('dbg=1') >= 0) {
    return sendJSON(res, 200, {
      ok: true, kind: 'dbg', question: q,
      dbg: { hits: kbHits.length, vecReady: embed.status().ready, vecSize: vecScores ? vecScores.size : null, err: kbErr }
    });
  }
  const qDoc = findDocMention(q);
  if (qDoc && kbHits.length) {
    const filtered = kbHits.filter(function (h) {
      const txt = String(h.question || '') + ' ' + (Array.isArray(h.answer) ? h.answer.join(' ') : String(h.answer || ''));
      return txt.indexOf(qDoc.name) >= 0;
    });
    // 过滤后为空说明这个单据名不是真约束（问句里顺带提到），别把结果清空
    if (filtered.length) kbHits = filtered;
  }
  let hitFirst = ASK_INTENTS.find(function (it) {
    return it.keywords.some(function (k) { return q.indexOf(k) >= 0; });
  });
  // 意图别抢不属于它的问题：问的是供应商价格，就别答「采购底稿转不出采购单」
  if (hitFirst && hitFirst.id === 'draft-throw') {
    if (!/底稿|采购单/.test(q)) hitFirst = null;
    if (/供应商|价格|报价/.test(q)) hitFirst = null;
  }
  if (!hitFirst && kbHits.length) {
    return sendJSON(res, 200, {
      ok: true,
      kind: 'kb',
      intent: 'kb',
      question: q,
      title: kbHits.length > 1 ? '知识库里查到 ' + kbHits.length + ' 条' : '知识库里查到了',
      summary: '',
      entries: mapKbDisplay(kbHits),
      suggestions: [],
      checks: [],
      next: [],
      elapsedMs: Date.now() - t0
    });
  }
  const hit = ASK_INTENTS.find(function (it) {
    return it.keywords.some(function (k) { return q.indexOf(k) >= 0; });
  });
  if (!hit) {
    // 「单号在哪填」这类：直接告诉他并圈出来
    try {
      const fieldOut = await askFieldWhere(q);
      if (fieldOut) {
        fieldOut.ok = true;
        fieldOut.intent = 'field';
        fieldOut.question = q;
        fieldOut.elapsedMs = Date.now() - t0;
        return sendJSON(res, 200, fieldOut);
      }
    } catch (e) { /* 落回不会查 */ }
    logUnanswered(q, { kind: 'unknown' });
    return sendJSON(res, 200, {
      ok: true,
      intent: 'unknown',
      abilities: ASK_ABILITIES,
      question: q,
      title: '这个问题我还不会查',
      summary: '我只做只读检查，目前能查下面这几类；你把问题换个说法也可以。',
      suggestions: kbSampleQuestions(3),
      checks: [],
      next: [],
      elapsedMs: Date.now() - t0
    });
  }
  try {
    const p = await getPool();
    const out = hit.id === 'pending-approvals' ? await askPendingApprovals(p) : await askDraftThrow(p);
    out.ok = true;
    out.kind = out.kind || 'intent';
    out.intent = hit.id;
    out.question = q;
    // 库里现在没有可指的原因时，别给一张空卡：退回知识库/给一句实话
    if (!Array.isArray(out.entries) || !out.entries.length) {
      if (kbHits.length) {
        return sendJSON(res, 200, {
          ok: true,
          kind: 'kb',
          intent: 'kb',
          question: q,
          title: '实时检查暂时没查出原因，知识库里有这些说法',
          summary: '',
          entries: mapKbDisplay(kbHits),
          suggestions: [],
          checks: [],
          next: [],
          elapsedMs: Date.now() - t0
        });
      }
      out.title = out.title || '现在没查出问题';
      out.summary = out.summary || '当前没有未审核的底稿，也没有单价为 0 的明细。';
    }
    if (kbHits.length) out.kbEntries = kbHits;
    out.where = hit.where || [];
    out.elapsedMs = Date.now() - t0;
    sendJSON(res, 200, out);
  } catch (e) {
    sendJSON(res, 500, { error: '查库失败：' + e.message });
  }
}
// ===== 易助安装：挂 ISO / 启动安装程序 / 本机预检 =====
const INSTALL_ISO_CANDIDATES = [
  process.env.NB_TPA_ISO,
  path.join('D:', '下载', 'YZ安装', 'TPA_9.0_Setup.iso'),
  path.join(BASE_DIR, 'install', 'TPA_9.0_Setup.iso')
];

function psQuote(v) {
  return "'" + String(v).replace(/'/g, "''") + "'";
}

/** 用 -EncodedCommand 跑 PowerShell，避免中文路径/引号在命令行里被吃掉 */
function runPS(script, timeout = 60000) {
  // 走临时 .ps1 + -File：-EncodedCommand 的 base64 会撞 Windows 命令行长度上限（ENAMETOOLONG），
  // exec() 又会套 cmd.exe（8191 字符截断）。临时文件写 UTF-8 BOM，中文才不乱码。
  return new Promise((resolve) => {
    let file = '';
    try {
      const dir = path.join(require('os').tmpdir(), 'nb-ps');
      fs.mkdirSync(dir, { recursive: true });
      file = path.join(dir, 'job-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.ps1');
      fs.writeFileSync(file, '\ufeff' + script, 'utf8');
    } catch (e) {
      resolve({ ok: false, stdout: '', stderr: String((e && e.message) || e), error: '写临时脚本失败' });
      return;
    }
    const child = spawn(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
      { windowsHide: true }
    );
    let out = '';
    let err = '';
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      try {
        fs.unlinkSync(file);
      } catch (_) {}
      resolve({
        ok: code === 0,
        stdout: out.trim(),
        stderr: err.trim(),
        error: code === 0 ? '' : 'powershell 退出码 ' + code
      });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      finish(-1);
    }, timeout);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); if (out.length > 8 * 1024 * 1024) out = out.slice(-1024 * 1024); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); if (err.length > 1024 * 1024) err = err.slice(-256 * 1024); });
    child.on('error', (e) => { clearTimeout(timer); err += String(e && e.message); finish(-1); });
    child.on('close', (code) => { clearTimeout(timer); finish(code); });
  });
}

function findInstallIso() {
  for (const p of INSTALL_ISO_CANDIDATES) {
    if (p && fs.existsSync(p)) return p;
  }
  return '';
}

const INSTALL_STATUS_PS = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
$iso = ISO_PATH
$out = [ordered]@{
  iso = $iso
  isoExists = [bool](Test-Path $iso)
  isoSizeMB = 0
  attached = $false
  drive = ''
  hasLauncher = $false
  hasServer = $false
  hasClient = $false
  tpaDir = ''
  tpaVersion = ''
  patches = @()
  sqlServices = @()
  osName = ''
  freeGB = 0
}
if ($out.isoExists) { $out.isoSizeMB = [math]::Round((Get-Item $iso).Length / 1MB, 1) }
$img = Get-DiskImage -ImagePath $iso
if ($img -and $img.Attached) {
  $vol = $img | Get-Volume
  if ($vol -and $vol.DriveLetter) {
    $out.attached = $true
    $out.drive = $vol.DriveLetter + ':'
    $out.hasLauncher = [bool](Test-Path (Join-Path $out.drive 'Install.exe'))
    $out.hasServer = [bool](Test-Path (Join-Path $out.drive 'Server\\setup.exe'))
    $out.hasClient = [bool](Test-Path (Join-Path $out.drive 'Client\\setup.exe'))
  }
}
foreach ($d in @('D:\\TPA', 'C:\\TPA', (Join-Path $env:ProgramFiles 'TPA'))) {
  if ((Test-Path $d) -and (Test-Path (Join-Path $d 'TpaMain.exe'))) {
    $out.tpaDir = $d
    $out.tpaVersion = (Get-Item (Join-Path $d 'TpaMain.exe')).VersionInfo.FileVersion
    $driveRoot = [System.IO.Path]::GetPathRoot($d)
    $out.freeGB = [math]::Round((Get-PSDrive -Name $driveRoot.Substring(0,1)).Free / 1GB, 1)
    break
  }
}
if ($out.tpaDir) {
  $out.patches = @(Get-ChildItem (Join-Path $out.tpaDir 'TPA_Patch_*.DAT') | Sort-Object Name | ForEach-Object { $_.Name })
}
$out.sqlServices = @(Get-Service -Name 'MSSQL*' | ForEach-Object { [ordered]@{ name = $_.Name; status = [string]$_.Status } })
$out.osName = (Get-CimInstance Win32_OperatingSystem).Caption
$out | ConvertTo-Json -Compress -Depth 4
`;

async function handleInstallStatus(req, res) {
  try {
    const iso = findInstallIso();
    const script = INSTALL_STATUS_PS.replace('ISO_PATH', psQuote(iso));
    const r = await runPS(script, 45000);
    if (!r.ok || !r.stdout) {
      return sendJSON(res, 500, { error: '预检失败：' + (r.stderr || r.error || '无输出') });
    }
    let data;
    try {
      data = JSON.parse(r.stdout);
    } catch (e) {
      return sendJSON(res, 500, { error: '预检结果解析失败' });
    }
    data.candidates = INSTALL_ISO_CANDIDATES.filter(Boolean);
    data.isoFound = Boolean(data.isoExists);
    sendJSON(res, 200, data);
  } catch (e) {
    sendJSON(res, 500, { error: e.message });
  }
}

async function handleInstallMount(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    const iso = String(body.iso || findInstallIso());
    if (!iso || !fs.existsSync(iso)) return sendJSON(res, 400, { error: '没找到安装包 ISO' });
    const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$p = ${psQuote(iso)}
$img = Get-DiskImage -ImagePath $p -ErrorAction SilentlyContinue
if (-not $img -or -not $img.Attached) { Mount-DiskImage -ImagePath $p | Out-Null; Start-Sleep -Milliseconds 800 }
$img = Get-DiskImage -ImagePath $p
$vol = $img | Get-Volume
if ($vol -and $vol.DriveLetter) { $vol.DriveLetter } else { throw '挂载成功但没拿到盘符（可能有别的光驱冲突）' }
`;
    const r = await runPS(script, 45000);
    if (!r.ok) return sendJSON(res, 500, { error: '挂载失败：' + (r.stderr || r.error) });
    sendJSON(res, 200, { ok: true, drive: r.stdout.replace(/\r/g, '') + ':' });
  } catch (e) {
    sendJSON(res, 500, { error: e.message });
  }
}

async function handleInstallUnmount(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    const iso = String(body.iso || findInstallIso());
    const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
Dismount-DiskImage -ImagePath ${psQuote(iso)} | Out-Null
'ok'
`;
    await runPS(script, 30000);
    sendJSON(res, 200, { ok: true });
  } catch (e) {
    sendJSON(res, 500, { error: e.message });
  }
}

async function handleInstallLaunch(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    const target = String(body.target || 'menu');
    const iso = String(body.iso || findInstallIso());
    const st = await new Promise((resolve) => {
      const script = INSTALL_STATUS_PS.replace('ISO_PATH', psQuote(iso));
      runPS(script, 45000).then((r) => {
        try {
          resolve(JSON.parse(r.stdout || '{}'));
        } catch (e) {
          resolve({});
        }
      });
    });
    if (!st.attached || !st.drive) {
      return sendJSON(res, 400, { error: '安装包还没挂载，先点「挂载安装包」' });
    }
    const map = {
      menu: path.join(st.drive, 'Install.exe'),
      server: path.join(st.drive, 'Server', 'setup.exe'),
      client: path.join(st.drive, 'Client', 'setup.exe')
    };
    const exe = map[target] || map.menu;
    if (!fs.existsSync(exe)) return sendJSON(res, 400, { error: '安装程序不存在：' + exe });
    // 安装程序要管理员权限：用 Start-Process -Verb RunAs 交给 ShellExecute，
    // 直接 CreateProcess 拉起来的话它会因为拿不到提权静默退出（实测踩过）。
    const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$exe = ${psQuote(exe)}
$dir = ${psQuote(path.dirname(exe))}
try {
  Start-Process -FilePath $exe -WorkingDirectory $dir -Verb RunAs -ErrorAction Stop
} catch {
  Start-Process -FilePath $exe -WorkingDirectory $dir -ErrorAction Stop
}
'ok'
`;
    const r = await runPS(script, 60000);
    if (!r.ok) return sendJSON(res, 500, { error: '启动失败：' + (r.stderr || r.error) });
    sendJSON(res, 200, { ok: true, exe, target, elevated: true });
  } catch (e) {
    sendJSON(res, 500, { error: e.message });
  }
}

// ===== 安装：快速复制 TPA 目录（客户机免安装免补丁） =====
// 现场做法：服务器装好并打好补丁后，其他用户机直接拷服务器的 TPA 目录即可。
let copyJob = null;

const COPY_EXCLUDE_DIRS = ['user', 'log', 'Temp', 'temp', 'update', 'SQL2008', '$RECYCLE.BIN'];
// SQL 的 .mdf/.ldf 在服务器上是被占用的，而且客户机不需要，直接排除
const COPY_EXCLUDE_FILES = ['*.mdf', '*.ldf', '*.ndf', '*.bak'];

function copyStatusPayload() {
  if (!copyJob) return { running: false, done: false, log: [], from: '', to: '', elapsedMs: 0 };
  return {
    running: copyJob.running,
    done: copyJob.done,
    code: copyJob.code,
    ok: copyJob.ok === true,
    from: copyJob.from,
    to: copyJob.to,
    elapsedMs: Date.now() - copyJob.startedAt,
    stats: copyJob.stats || null,
    log: copyJob.log.slice(-40),
    summary: copyJob.summary || ''
  };
}

async function handleInstallCopyStart(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    const from = String(body.from || '').trim();
    const to = String(body.to || 'D:\\TPA').trim();
    // 客户机模式：拷过来后把数据库指向服务器，本机不装库
    const server = String(body.server || '').trim();
    const db = String(body.db || 'TPASYS').trim();
    const port = String(body.port || '').trim();
    if (!from) return sendJSON(res, 400, { error: '请填写源目录（服务器上已打补丁的 TPA 目录）' });
    if (!fs.existsSync(from)) return sendJSON(res, 400, { error: '源目录不存在：' + from });
    if (!fs.existsSync(path.join(from, 'TpaMain.exe'))) {
      return sendJSON(res, 400, { error: '这个目录不像 TPA 目录（没找到 TpaMain.exe）' });
    }
    if (path.resolve(from).toLowerCase() === path.resolve(to).toLowerCase()) {
      return sendJSON(res, 400, { error: '源和目标不能是同一个目录' });
    }
    if (copyJob && copyJob.running) return sendJSON(res, 409, { error: '上一次复制还在跑，先等它结束或取消' });

    const args = [
      from,
      to,
      '/E',
      '/COPY:DAT',
      '/DCOPY:T',
      '/R:0',
      '/W:0',
      '/NFL',
      '/NDL',
      '/NJH',
      '/NP',
      '/XD'
    ]
      .concat(COPY_EXCLUDE_DIRS)
      .concat(['/XF'])
      .concat(COPY_EXCLUDE_FILES);

    // robocopy 的输出是 OEM 代码页（中文会乱码），包一层 PowerShell 并强制 UTF-8
    const psLine = 'robocopy ' + args.map((a) => (/[\s]/.test(a) ? '"' + a + '"' : a)).join(' ');
    const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
${psLine}
exit $LASTEXITCODE
`;
    copyJob = {
      running: true,
      done: false,
      code: null,
      from,
      to,
      server,
      db,
      port,
      startedAt: Date.now(),
      log: [],
      summary: '',
      child: null
    };
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawn(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true }
    );
    copyJob.child = child;
    const push = (line) => {
      const t = String(line || '').trim();
      if (!t) return;
      copyJob.log.push(t);
      if (copyJob.log.length > 200) copyJob.log.splice(0, copyJob.log.length - 200);
    };
    child.stdout.on('data', (d) => String(d).split(/\r?\n/).forEach(push));
    child.stderr.on('data', (d) => String(d).split(/\r?\n/).forEach(push));
    child.on('error', (e) => {
      copyJob.running = false;
      copyJob.done = true;
      copyJob.code = -1;
      push('启动 robocopy 失败：' + e.message);
    });
    child.on('close', (code) => {
      copyJob.running = false;
      copyJob.done = true;
      copyJob.code = code;
      // robocopy: 0-7 都是成功（1=复制了文件，2=有多余文件，3=两者）
      copyJob.ok = code !== null && code < 8;
      if (copyJob.ok) {
        copyJob.stats = dirStats(copyJob.to);
      }
      if (copyJob.ok && copyJob.server) {
        try {
          copyJob.patched = patchClientConfig(copyJob.to, copyJob.server, copyJob.db, copyJob.port);
          copyJob.patched.forEach(push);
        } catch (e) {
          push('改写客户端配置失败：' + e.message);
        }
      }
      copyJob.summary = copyJob.ok
        ? copyJob.server
          ? '复制完成，已指向服务器 ' + copyJob.server + '：打开易助联机向导，填数据库账号密码点「联机测试」'
          : '复制完成，目标目录可以直接用（已经是打过补丁的版本）'
        : '复制结束但返回码 ' + code + '，看下面日志';
      push('退出码 ' + code);
    });
    sendJSON(res, 200, { ok: true, from, to, started: true });
  } catch (e) {
    sendJSON(res, 500, { error: e.message });
  }
}

async function handleInstallCopyStatus(req, res) {
  sendJSON(res, 200, copyStatusPayload());
}

async function handleInstallCopyCancel(req, res) {
  try {
    if (copyJob && copyJob.child) {
      copyJob.child.kill();
      copyJob.running = false;
      copyJob.done = true;
      copyJob.code = -2;
      copyJob.summary = '已取消';
    }
    sendJSON(res, 200, { ok: true });
  } catch (e) {
    sendJSON(res, 500, { error: e.message });
  }
}

/** 启动易助自带的工具（联机向导等），路径来自已安装的 TPA 目录 */
async function handleInstallLaunchTpa(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    const tool = String(body.tool || 'connect');
    const dir = String(body.dir || '');
    const TPA_DIRS = [dir, 'D:\\TPA', 'C:\\TPA', path.join(process.env.ProgramFiles || 'C:\\Program Files', 'TPA')]
      .filter(Boolean);
    const base = TPA_DIRS.find((d) => fs.existsSync(path.join(d, 'TpaMain.exe')));
    if (!base) return sendJSON(res, 400, { error: '这台机器没装易助（没找到 TPA 目录）' });
    const tools = {
      connect: 'StartUpWizard.exe',
      main: 'TpaMain.exe',
      update: 'PlusUpdate.exe'
    };
    const exe = path.join(base, tools[tool] || tools.connect);
    if (!fs.existsSync(exe)) return sendJSON(res, 400, { error: '找不到程序：' + exe });
    const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Start-Process -FilePath ${psQuote(exe)} -WorkingDirectory ${psQuote(base)} -ErrorAction Stop
'ok'
`;
    const r = await runPS(script, 45000);
    if (!r.ok) return sendJSON(res, 500, { error: '启动失败：' + (r.stderr || r.error) });
    sendJSON(res, 200, { ok: true, exe });
  } catch (e) {
    sendJSON(res, 500, { error: e.message });
  }
}

/** 把复制过来的目录改成「客户端」：数据库指向服务器，本机不再有库 */
function patchClientConfig(dir, server, db, port) {
  const done = [];
  const connFile = path.join(dir, 'connect.xml');
  if (fs.existsSync(connFile)) {
    let t = fs.readFileSync(connFile, 'utf8');
    const before = t;
    t = t.replace(/Server="[^"]*"/, 'Server="' + server + '"');
    if (db) t = t.replace(/Database="[^"]*"/, 'Database="' + db + '"');
    if (t !== before) {
      fs.writeFileSync(connFile, t, 'utf8');
      done.push('connect.xml：数据库指向 ' + server + (db ? ' / ' + db : ''));
    }
  }
  const appFile = path.join(dir, 'APPConnect.xml');
  if (fs.existsSync(appFile)) {
    let t = fs.readFileSync(appFile, 'utf8');
    const before = t;
    t = t.replace(/IP="[^"]*"/, 'IP="' + server + '"');
    if (port) t = t.replace(/Port="[^"]*"/, 'Port="' + port + '"');
    if (t !== before) {
      fs.writeFileSync(appFile, t, 'utf8');
      done.push('APPConnect.xml：控制端口指向 ' + server + (port ? ':' + port : ''));
    }
  }
  return done;
}

/** 统计目录里有多少文件、多大（给复制结果用） */
function dirStats(dir) {
  let files = 0;
  let bytes = 0;
  const walk = (d) => {
    let items = [];
    try {
      items = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory()) walk(p);
      else {
        files += 1;
        try {
          bytes += fs.statSync(p).size;
        } catch {
          /* 读不到大小就算了 */
        }
      }
    }
  };
  walk(dir);
  return { files, bytes };
}

/** 打开一个目录（资源管理器） */
async function handleOpenFolder(req, res) {
  try {
    const body = JSON.parse((await readBody(req)) || '{}');
    const dir = String(body.dir || '').trim();
    if (!dir || !fs.existsSync(dir)) return sendJSON(res, 400, { error: '目录不存在：' + dir });
    const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Start-Process -FilePath 'explorer.exe' -ArgumentList ${psQuote(dir)} -ErrorAction Stop
'ok'
`;
    const r = await runPS(script, 30000);
    if (!r.ok) return sendJSON(res, 500, { error: '打开失败：' + (r.stderr || r.error) });
    sendJSON(res, 200, { ok: true, dir });
  } catch (e) {
    sendJSON(res, 500, { error: e.message });
  }
}

const router = {
  '/api/install/status': handleInstallStatus,
  '/api/install/mount': handleInstallMount,
  '/api/install/unmount': handleInstallUnmount,
  '/api/install/launch': handleInstallLaunch,
  '/api/install/copy-start': handleInstallCopyStart,
  '/api/install/copy-status': handleInstallCopyStatus,
  '/api/install/copy-cancel': handleInstallCopyCancel,
  '/api/install/launch-tpa': handleInstallLaunchTpa,
  '/api/install/open-folder': handleOpenFolder,
  '/api/meta': handleMeta,
  '/api/cleaning/inspect': handleCleaningInspect,
  '/api/cleaning/templates': handleCleaningTemplates,
  '/api/cleaning/template-import': handleCleaningTemplateImport,
  '/api/cleaning/template-delete': handleCleaningTemplateDelete,
  '/api/cleaning/remember': handleCleaningRemember,
  '/api/cleaning/preview': handleCleaningPreview,
  '/api/cleaning/generate': handleCleaningGenerate,
  '/api/cleaning/reveal': handleCleaningReveal,
  '/api/open-form': handleOpenForm,
  '/api/ask': handleAsk,
  '/api/kb/questions': handleKbQuestions,
  '/api/run': handleRun,
  '/api/clear-column': handleClearColumn,
  '/api/databases': handleDatabases,
  '/api/switch-db': handleSwitchDb,
  '/api/test-conn': handleTestConn,
  '/api/triggers': trigList,
  '/api/triggers/build': trigBuild,
  '/api/triggers/create': trigCreate,
  '/api/triggers/toggle': trigToggle,
  '/api/triggers/drop': trigDrop,
  '/api/config': handleConfig,
  '/api/save-config': handleSaveConfig,
  '/api/backup-dir': handleBackupDir,
  '/api/onboarding': handleOnboarding,
  '/api/first-open': handleFirstOpen,
  '/api/chains': handleChains,
  '/api/field-dicts': handleFieldDicts,
  '/api/chains/path': handleChainPath,
  '/api/chains/preview': handleChainPreview,
  '/api/chains/paths': handleChainPaths,
  '/api/creds': handleGetCreds,
  '/api/creds/save': handleSaveCreds,
  '/api/creds/drop': handleDropCred
};

// ====== 渲染层静态资源（Vue 构建产物）======
// 存在 renderer/dist 时优先用它；不存在（老包/未构建）时回落到内联旧界面。
const RENDERER_DIST = path.join(__dirname, '..', 'renderer', 'dist');
const RENDERER_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function serveRenderer(res, pathname) {
  try {
    const indexFile = path.join(RENDERER_DIST, 'index.html');
    if (!fs.existsSync(indexFile)) return false;
    const rel = decodeURIComponent(pathname).replace(/^\/+/, '');
    let file = path.resolve(RENDERER_DIST, rel);
    if (!file.startsWith(path.resolve(RENDERER_DIST))) return false;
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = indexFile;
    const ext = path.extname(file).toLowerCase();
    const buf = fs.readFileSync(file);
    res.writeHead(200, {
      'Content-Type': RENDERER_MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(buf);
    return true;
  } catch (e) {
    dbg('[renderer] serve failed: ' + e.message);
    return false;
  }
}
// ====== HTTP 服务 ======
let server = null;

function handleRequest(req, res) {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname.startsWith('/api/impl/')) {
    return IMPL.handle(req, res, u, { sendJSON, readBody });
  }
  if (u.pathname.startsWith('/api/ui/')) {
    return UI.handle(req, res, u, { sendJSON });
  }
  if (u.pathname === '/api/docstate') return handleDocState(req, res);
  if (u.pathname === '/api/root') return handleRootById(req, res);
  if (u.pathname === '/api/scan') return handleScanProfile(req, res);
  if (u.pathname === '/api/menu') {
    const q = (u.searchParams.get('q') || '').trim();
    const limit = Math.min(Number(u.searchParams.get('limit')) || 8, 30);
    const items = q ? menuSearch(q, limit) : loadMenu().slice(0, limit);
    return sendJSON(res, 200, { ok: true, total: loadMenu().length, items });
  }
  if (u.pathname.startsWith('/api/')) {
    const fn = router[u.pathname];
    if (!fn) return sendJSON(res, 404, { error: 'not found' });
    (async () => {
      try { await fn(req, res); }
      catch (e) {
        dbg('[route] ' + u.pathname + ' error: ' + e.message);
        if (!res.headersSent) sendJSON(res, 500, { error: e.message });
        else { try { res.end(); } catch (_) {} }
      }
    })();
    return;
  }
  if (serveRenderer(res, u.pathname)) return;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  try {
    // 优先用内联页面（exe 打包模式，无外部文件依赖）
    res.end(PUBLIC_HTML);
  } catch (e4) {
    res.writeHead(500, {'Content-Type':'text/plain; charset=utf-8'});
    res.end('读取界面文件失败: ' + e4.message);
  }
}

// ====== 启动应用窗口（Edge → Chrome → 系统默认浏览器，不硬依赖 Edge） ======
function openEdgeApp() {
  
  const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const chrome32Path = 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
  let launched = false;

  const tryBrowser = (browserPath, label) => {
    if (!fs.existsSync(browserPath)) return false;
    const args = [
      '--app=' + APP_URL,
      '--window-size=1200,800',
      '--disable-features=Translate',
      '--no-first-run',
      '--no-default-browser-check'
    ];
    if (browserPath.toLowerCase().includes('edge')) {
      args.push('--user-data-dir=' + path.join(BASE_DIR, '.edge-profile'));
    }
    const proc = spawn(browserPath, args, { detached: true, stdio: 'ignore', windowsHide: false });
    proc.unref();
    console.log('[N-B助手] 已用 ' + label + ' 打开应用窗口');
    // Poll: exit when window closes (server no longer reachable from browser)
    const pollInterval = setInterval(async () => {
      try {
        const alive = await new Promise((resolve) => {
          http.get({ host: '127.0.0.1', port: PORT, path: '/', timeout: 1000 }, (resp) => {
            resp.resume(); resolve(true);
          }).on('error', () => resolve(false)).on('timeout', function(){ this.destroy(); resolve(false); });
        });
        if (!alive) {
          clearInterval(pollInterval);
          console.log('[N-B助手] 窗口已关闭，正在退出...');
          setTimeout(() => process.exit(0), 1000);
        }
      } catch (e) {}
    }, 3000);
    pollInterval.unref && pollInterval.unref();
    return true;
  };

  // 优先级：Edge → Chrome(64) → Chrome(32) → 系统默认
  if (!tryBrowser(edgePath, 'Edge')) {
    if (!tryBrowser(chromePath, 'Chrome')) {
      if (!tryBrowser(chrome32Path, 'Chrome(32位)')) {
        const { exec } = require('child_process');
        exec('start "" "' + APP_URL + '"');
        console.log('[N-B助手] 已用系统默认浏览器打开 ' + APP_URL);
        launched = true;
      } else { launched = true; }
    } else { launched = true; }
  } else { launched = true; }

  if (!launched) console.log('[N-B助手] 未找到浏览器，请手动打开 ' + APP_URL);
}

process.on('unhandledRejection', (e) => {
  dbg('[unhandledRejection] ' + (e && e.message));
  console.error('[unhandledRejection]', e && e.message);
  if (e && /Connection|ECONNCLOSED|ECONNRESET/i.test(e.message || '')) markBroken();
});

// 启动时若端口被占用，自动尝试 8788~8797；成功监听后把实际端口写入 port.txt 供 Electron 主进程读取
function tryListen(port, tries) {
  return new Promise((resolve, reject) => {
    // 每次尝试新建 server，避免上一次监听失败后残留监听器
    const s = http.createServer(handleRequest);
    server = s;
    // 只监听本机回环地址，避免局域网其他机器访问带数据库权限的接口
    s.listen(port, '127.0.0.1', () => {
      const actualPort = s.address().port;
      try { fs.writeFileSync(require('path').join(BASE_DIR, 'port.txt'), String(actualPort)); } catch (_) {}
      console.log('[N-B助手] http://localhost:' + actualPort);
      resolve(actualPort);
    });
    s.once('error', async (e) => {
      try { s.close(); } catch (_) {}
      if (e.code === 'EADDRINUSE' && tries > 1) {
        console.log('[端口 ' + port + ' 被占用，尝试 ' + (port + 1) + ']');
        try { resolve(await tryListen(port + 1, tries - 1)); } catch (err) { reject(err); }
      } else {
        reject(e);
      }
    });
  });
}

(async () => {
  let actualPort;
  try { actualPort = await tryListen(PORT, 10); }
  catch (e) {
    console.error('[启动失败] 无法监听端口 ' + PORT + '~' + (PORT + 9) + ': ' + e.message);
    if (!process.env.CHZ_ELECTRON) { process.exit(1); }
    else {
      try {
        const electron = require('electron');
        electron.dialog.showErrorBox('端口冲突', '端口 ' + PORT + ' 被占用，请关闭旧的N-B助手进程后重试。\n\n错误: ' + e.message);
      } catch (_) {}
      setTimeout(() => process.exit(1), 4000);
      return;
    }
  }
  try {
    await getPool();
    console.log('[数据库] 已连接 ' + (CUR_CONFIG || CONFIG.db).server + ' / ' + (CUR_CONFIG || CONFIG.db).database);
    dbg('[boot] connected ' + (CUR_CONFIG || CONFIG.db).database);
  } catch (e) {
    console.warn('[数据库] 连接失败: ' + e.message + '（打开界面后可点测试连接重试）');
    dbg('[boot] conn failed: ' + e.message);
  }
  if (!process.env.CHZ_ELECTRON && !process.argv.includes('--no-browser')) {
    setTimeout(openEdgeApp, 500);
  } else {
    console.log('[N-B助手] 后端就绪，等待前端窗口连接 http://localhost:' + actualPort);
  }
})();

// Ctrl+C 或窗口关闭时清理
process.on('SIGINT', () => { try { server.close(); } catch (_) {} process.exit(0); });
process.on('SIGTERM', () => { try { server.close(); } catch (_) {} process.exit(0); });
