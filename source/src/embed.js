/**
 * 本地语义检索（向量）
 *
 * 目的：客户问法和知识库里的写法用词不一致时（"抛转不了" vs "无法抛转"），
 *      bigram 字面匹配会漏，靠向量语义匹配补回来。
 *
 * 设计：
 *  - 模型 bge-small-zh-v1.5（q8 量化，23MB），随安装包分发，**离线可用**
 *  - 索引缓存到 <userData>/kb/embeddings.v1.bin（int8 + 每向量 scale，约 12MB）
 *  - 启动后在后台建/读索引；没好之前 askKb 照常走 bigram（优雅降级）
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const DIM = 512;
const INDEX_VERSION = 3;
const MODEL_NAME = 'bge-small-zh-v1.5';
const BATCH = 64;

let extractor = null;
let modelLoading = null;
let index = null; // { stamp, count, q8: Int8Array, scale: Float32Array }
let indexing = null;
let lastErr = '';

// 打包后 asarUnpack 会把模型/原生库解到 app.asar.unpacked，这里两种位置都认
function resolveFile(p) {
  if (fs.existsSync(p)) return p;
  const alt = p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  if (alt !== p && fs.existsSync(alt)) return alt;
  return p;
}

function modelDir() {
  return resolveFile(path.join(__dirname, '..', 'models'));
}

function indexFile(userDataDir) {
  return path.join(userDataDir, 'kb', 'embeddings.v' + INDEX_VERSION + '.bin');
}

/** 知识库指纹：条目数 + 所有问句的滚动 hash。变了就重建索引 */
function stampOf(docs) {
  let h = 2166136261;
  for (let i = 0; i < docs.length; i++) {
    const s = String(docs[i].question || '') + '|' + String(docs[i].kind || '');
    for (let j = 0; j < s.length; j++) {
      h ^= s.charCodeAt(j);
      h = Math.imul(h, 16777619);
    }
  }
  return (h >>> 0).toString(16) + '-' + docs.length;
}

async function getExtractor(log) {
  if (extractor) return extractor;
  if (modelLoading) return modelLoading;
  modelLoading = (async () => {
    const entry = resolveFile(path.join(__dirname, '..', 'node_modules', '@huggingface', 'transformers', 'dist', 'transformers.node.mjs'));
    const mod = await import(pathToFileURL(entry).href);
    mod.env.localModelPath = modelDir();
    mod.env.allowRemoteModels = false;
    mod.env.allowLocalModels = true;
    mod.env.useBrowserCache = false;
    // 默认就是 CPU；关掉多余的日志噪音
    const t0 = Date.now();
    const p = await mod.pipeline('feature-extraction', MODEL_NAME, { dtype: 'q8' });
    if (log) log('[embed] model ready in ' + (Date.now() - t0) + 'ms');
    extractor = p;
    return p;
  })().catch((e) => {
    lastErr = String(e && e.message ? e.message : e);
    modelLoading = null;
    throw e;
  });
  return modelLoading;
}

async function embedMany(texts, log) {
  const p = await getExtractor(log);
  const out = new Float32Array(texts.length * DIM);
  for (let i = 0; i < texts.length; i += BATCH) {
    const chunk = texts.slice(i, i + BATCH).map((t) => String(t || '').slice(0, 200) || ' ');
    const r = await p(chunk, { pooling: 'mean', normalize: true });
    out.set(r.data, i * DIM);
  }
  return out;
}

async function embedOne(text, log) {
  const p = await getExtractor(log);
  const r = await p([String(text || '').slice(0, 200) || ' '], { pooling: 'mean', normalize: true });
  return r.data;
}

function toInt8(f32) {
  const n = f32.length / DIM;
  const q8 = new Int8Array(f32.length);
  const scale = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let max = 0;
    const off = i * DIM;
    for (let d = 0; d < DIM; d++) {
      const v = Math.abs(f32[off + d]);
      if (v > max) max = v;
    }
    const s = max > 0 ? max / 127 : 1 / 127;
    scale[i] = s;
    for (let d = 0; d < DIM; d++) q8[off + d] = Math.max(-127, Math.min(127, Math.round(f32[off + d] / s)));
  }
  return { q8, scale };
}

function readIndex(userDataDir, stamp, count) {
  try {
    const f = indexFile(userDataDir);
    if (!fs.existsSync(f)) return null;
    const buf = fs.readFileSync(f);
    const headLen = buf.readUInt32LE(0);
    const head = JSON.parse(buf.slice(4, 4 + headLen).toString('utf8'));
    if (head.version !== INDEX_VERSION || head.stamp !== stamp || head.count !== count) return null;
    const off = 4 + headLen;
    const q8 = new Int8Array(count * DIM);
    Buffer.from(buf.buffer, buf.byteOffset + off, count * DIM).copy(Buffer.from(q8.buffer));
    const scaleBuf = buf.slice(off + count * DIM, off + count * DIM + count * 4);
    const scale = new Float32Array(count);
    for (let i = 0; i < count; i++) scale[i] = scaleBuf.readFloatLE(i * 4);
    return { stamp, count, q8, scale };
  } catch (e) {
    lastErr = 'readIndex: ' + String(e && e.message ? e.message : e);
    return null;
  }
}

function writeIndex(userDataDir, stamp, count, q8, scale) {
  try {
    const f = indexFile(userDataDir);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const head = Buffer.from(JSON.stringify({ version: INDEX_VERSION, stamp, count, dim: DIM }), 'utf8');
    const headLen = Buffer.alloc(4);
    headLen.writeUInt32LE(head.length, 0);
    const scaleBuf = Buffer.alloc(count * 4);
    for (let i = 0; i < count; i++) scaleBuf.writeFloatLE(scale[i], i * 4);
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, Buffer.concat([headLen, head, Buffer.from(q8.buffer, q8.byteOffset, q8.length), scaleBuf]));
    fs.renameSync(tmp, f);
  } catch (e) {
    lastErr = 'writeIndex: ' + String(e && e.message ? e.message : e);
  }
}

/**
 * 后台准备索引：先读缓存，缓存不匹配就重建。
 * 不阻塞启动；失败只记日志，askKb 会自动退回 bigram。
 */
function prepare(docs, userDataDir, log) {
  if (index || indexing) return indexing;
  const stamp = stampOf(docs);
  const cached = readIndex(userDataDir, stamp, docs.length);
  if (cached) {
    index = cached;
    if (log) log('[embed] index loaded from cache (' + cached.count + ' docs)');
    return Promise.resolve(index);
  }
  indexing = (async () => {
    try {
      const t0 = Date.now();
      const texts = docs.map((d) => d.question || '');
      const f32 = await embedMany(texts, log);
      const { q8, scale } = toInt8(f32);
      writeIndex(userDataDir, stamp, docs.length, q8, scale);
      index = { stamp, count: docs.length, q8, scale };
      if (log) log('[embed] index built in ' + Math.round((Date.now() - t0) / 1000) + 's (' + docs.length + ' docs)');
      return index;
    } catch (e) {
      lastErr = 'build: ' + String(e && e.message ? e.message : e);
      if (log) log('[embed] build failed: ' + lastErr);
      return null;
    } finally {
      indexing = null;
    }
  })();
  return indexing;
}

/** 余弦：int8 反量化后与 float 查询向量点乘（两边都归一化过，点乘即余弦） */
function topK(qv, k) {
  if (!index) return [];
  const { q8, scale, count } = index;
  const best = [];
  for (let i = 0; i < count; i++) {
    const s = scale[i];
    const off = i * DIM;
    let dot = 0;
    for (let d = 0; d < DIM; d++) dot += q8[off + d] * qv[d];
    const score = dot * s;
    if (best.length < k) {
      best.push({ id: i, score });
      if (best.length === k) best.sort((a, b) => a.score - b.score);
    } else if (score > best[0].score) {
      best[0] = { id: i, score };
      best.sort((a, b) => a.score - b.score);
    }
  }
  return best.sort((a, b) => b.score - a.score);
}

/** 给 askKb 用：返回 { id -> 余弦 } 的 Map（只含 topK 命中的） */
async function scoreMap(q, k) {
  if (!index) return null;
  try {
    const qv = await embedOne(q);
    const list = topK(qv, k || 80);
    const m = new Map();
    for (const it of list) m.set(it.id, it.score);
    return m;
  } catch (e) {
    lastErr = 'score: ' + String(e && e.message ? e.message : e);
    return null;
  }
}

function status() {
  return {
    ready: !!index,
    count: index ? index.count : 0,
    building: !!indexing,
    error: lastErr,
  };
}

module.exports = { prepare, scoreMap, status, stampOf, DIM };
