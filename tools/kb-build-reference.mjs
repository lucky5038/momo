// 把「日记本」这类经验笔记做成知识库里的参考条目（reference）
// 用法: node kb-build-reference.mjs <输入txt> <输出json>
import fs from 'node:fs'

const [inFile, outFile] = process.argv.slice(2)
if (!inFile || !outFile) {
  console.error('用法: node kb-build-reference.mjs <输入txt> <输出json>')
  process.exit(1)
}

function decodeEntities(s) {
  return String(s)
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}
const raw = decodeEntities(fs.readFileSync(inFile, 'utf8')).replace(/\r/g, '')
const paras = raw
  .split('\n')
  .map((l) => l.replace(/\s+$/, '').trim())
  .filter((l) => l.length >= 12)

const seen = new Set()
const entries = []
for (const p of paras) {
  const key = p.slice(0, 24)
  if (seen.has(key)) continue
  seen.add(key)
  // 第一句当"问题"，整段当答案
  const first = p.split(/[。；;？！?]/)[0].trim()
  const question = (first.length >= 6 ? first : p.slice(0, 24)).replace(/[:：]$/, '')
  entries.push({
    id: `ref-diary-${entries.length + 1}`,
    source: '易助日记本',
    question,
    answer: [p],
    note: '参考',
  })
}

const payload = {
  version: 1,
  builtAt: new Date().toISOString(),
  source: '日记本.docx',
  kept: entries.length,
  entries,
}
fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), 'utf8')
console.log(JSON.stringify({ kept: entries.length, sample: entries.slice(0, 3) }, null, 2))
