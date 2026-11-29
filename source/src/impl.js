'use strict';
// 实施档案存储：十步实施过程的结构化产出物（方案 / 需求 / 用例 / 规则 / 点检表）
// 全部落在本机 JSON，进 git 不一定合适（含客户信息），默认只在 %APPDATA%\N-B助手\impl\
const fs = require('fs');
const path = require('path');

const KINDS = ['plans', 'reqs', 'tests', 'rules', 'checklists'];

function safeName(s) {
  return String(s || '').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64);
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

module.exports = function createImpl(baseDir) {
  const root = path.join(baseDir, 'impl');
  const projectFile = path.join(root, 'project.json');

  function ensure() {
    fs.mkdirSync(root, { recursive: true });
  }

  function readJSON(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
      return fallback;
    }
  }

  function emptyProject() {
    return {
      version: 1,
      customer: '',
      db: '',
      server: '',
      goalDate: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      steps: {},
    };
  }

  function loadProject() {
    ensure();
    const p = readJSON(projectFile, null);
    if (!p || typeof p !== 'object') return emptyProject();
    return Object.assign(emptyProject(), p, { steps: p.steps || {} });
  }

  function saveProject(patch) {
    const cur = loadProject();
    const next = Object.assign(cur, patch || {}, {
      version: 1,
      updatedAt: new Date().toISOString(),
    });
    if (patch && patch.steps) next.steps = Object.assign(cur.steps || {}, patch.steps);
    writeAtomic(projectFile, JSON.stringify(next, null, 2));
    return next;
  }

  function dirOf(kind) {
    if (!KINDS.includes(kind)) throw new Error('未知类别: ' + kind);
    return path.join(root, kind);
  }

  function listItems(kind) {
    const dir = dirOf(kind);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        const it = readJSON(path.join(dir, f), null);
        if (!it) return null;
        return {
          id: it.id || f.replace(/\.json$/, ''),
          title: it.title || it.name || '',
          status: it.status || '',
          updatedAt: it.updatedAt || fs.statSync(path.join(dir, f)).mtime.toISOString(),
        };
      })
      .filter(Boolean)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  function getItem(kind, id) {
    const file = path.join(dirOf(kind), safeName(id) + '.json');
    return readJSON(file, null);
  }

  function saveItem(kind, id, item) {
    const key = safeName(id);
    if (!key) throw new Error('缺少 id');
    const next = Object.assign({}, item || {}, {
      id: key,
      updatedAt: new Date().toISOString(),
    });
    if (!next.createdAt) next.createdAt = next.updatedAt;
    writeAtomic(path.join(dirOf(kind), key + '.json'), JSON.stringify(next, null, 2));
    return next;
  }

  function deleteItem(kind, id) {
    const file = path.join(dirOf(kind), safeName(id) + '.json');
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
      return true;
    }
    return false;
  }

  // req.method: GET 读；POST 写（body 可为 JSON）
  async function handle(req, res, u, helpers) {
    const { sendJSON, readBody } = helpers;
    const kind = u.searchParams.get('kind') || '';
    const id = u.searchParams.get('id') || '';
    const what = u.searchParams.get('what') || '';

    try {
      if (req.method === 'GET') {
        if (what === 'kinds') return sendJSON(res, 200, { ok: true, kinds: KINDS });
        if (what === 'project') return sendJSON(res, 200, { ok: true, project: loadProject() });
        if (kind && id) {
          const it = getItem(kind, id);
          if (!it) return sendJSON(res, 404, { error: '没有这条: ' + id });
          return sendJSON(res, 200, { ok: true, item: it });
        }
        if (kind) return sendJSON(res, 200, { ok: true, items: listItems(kind) });
        return sendJSON(res, 400, { error: '缺少参数 kind 或 what' });
      }

      if (req.method === 'POST') {
        const raw = await readBody(req);
        let body = {};
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch (_) {
          return sendJSON(res, 400, { error: 'body 不是合法 JSON' });
        }
        if (what === 'project') {
          const project = saveProject(body.patch || body);
          return sendJSON(res, 200, { ok: true, project });
        }
        if (kind) {
          const saved = saveItem(kind, body.id || id, body.item || body);
          return sendJSON(res, 200, { ok: true, item: saved });
        }
        return sendJSON(res, 400, { error: '缺少参数 kind 或 what' });
      }

      if (req.method === 'DELETE') {
        if (!kind || !id) return sendJSON(res, 400, { error: '缺少参数 kind / id' });
        return sendJSON(res, 200, { ok: true, deleted: deleteItem(kind, id) });
      }

      return sendJSON(res, 405, { error: '不支持的方法: ' + req.method });
    } catch (e) {
      return sendJSON(res, 500, { error: e.message });
    }
  }

  return { root, KINDS, handle, loadProject, saveProject, listItems, getItem, saveItem, deleteItem };
};
