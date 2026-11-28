// 把「易助 B 级题库」docx 抽出的纯文本清洗成知识库 JSON
// 用法: node kb-build-exam.mjs <输入txt> <输出json>
import fs from 'node:fs'

const [inFile, outFile] = process.argv.slice(2)
if (!inFile || !outFile) {
  console.error('用法: node kb-build-exam.mjs <输入txt> <输出json>')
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
const raw = decodeEntities(fs.readFileSync(inFile, 'utf8'))

// 1) 题干、选项各自另起一行
let text = raw.replace(/\r/g, '')
text = text.replace(/题干[:：]/g, '\n@@Q@@')
text = text.replace(/([^\n])\s*([A-D])、/g, '$1\n$2、')

const lines = text
  .split('\n')
  .map((l) => l.trim())
  .filter(Boolean)

const questions = []
let cur = null
const push = () => {
  if (cur && cur.options.length) {
    // 字母缺失的选项（如首个选项没写「A、」）按位置补齐 A/B/C/D，便于前端去掉前缀
    if (cur.options.some((o) => !o.key)) {
      cur.options = cur.options.map((o, i) => ({ ...o, key: String.fromCharCode(65 + i) }))
    }
    questions.push(cur)
  }
  cur = null
}

for (const line of lines) {
  if (line.startsWith('@@Q@@')) {
    push()
    const body = line.slice('@@Q@@'.length).trim()
    const m = body.match(/^(\d+)\s*[:：]\s*([\s\S]+)$/)
    cur = {
      no: m ? Number(m[1]) : null,
      question: m ? m[2].trim() : body,
      options: [],
    }
    continue
  }
  const om = line.match(/^([A-D])、\s*([\s\S]+)$/)
  if (om && cur) {
    const marked = /\(正确\)|（正确）/.test(om[2])
    const content = om[2].replace(/\(正确\)|（正确）/g, '').trim()
    cur.options.push({ key: om[1], text: content, marked })
    continue
  }
  // 没有 A/B/C/D 字母的选项（判断题、填空式多选），按两个以上空格切开
  if (cur && !cur.options.length && /\(正确\)|（正确）/.test(line)) {
    const parts = line.split(/\s{2,}/).map((s) => s.trim()).filter(Boolean)
    for (const p of parts) {
      const marked = /\(正确\)|（正确）/.test(p)
      const content = p.replace(/\(正确\)|（正确）/g, '').trim()
      if (content) cur.options.push({ key: '', text: content, marked })
    }
    continue
  }
  // 题干被拆成多行的情况，续接到上一题题干
  if (cur && !cur.options.length && line.length > 2 && !/^[\d\s.、]+$/.test(line)) {
    cur.question += ' ' + line
  }
}
push()

/** 反向题改成正向问法：错误的→正确的、不正确→正确、不属于→属于 */
function toPositive(q) {
  // 只翻转第一处否定（字符串 replace 默认只换第一个）
  return String(q)
    .replace('不正确的', '正确的')
    .replace('错误的', '正确的')
    .replace('不正确', '正确')
    .replace('不对的', '对的')
    .replace('不属于', '属于')
    .replace('不包括', '包括')
}

/** 选项文本是纯数字时（"3 / 4 / 5 / 6" 这种），去掉 A、前缀只留数字 */
function label(o) {
  const t = String(o.text || '').trim()
  if (!o.key || /^\d+$/.test(t)) return t
  return `${o.key}、${t}`
}

// 2) 按题型决定收录什么
const entries = []
const skipped = []
for (const q of questions) {
  const marked = q.options.filter((o) => o.marked)
  const negative =
    /不正确的|不对的/.test(q.question) ||
    (/错误/.test(q.question) && /说法|描述|叙述|哪个|哪一项|的是/.test(q.question))
  if (!q.question || q.question.length < 6) {
    skipped.push({ no: q.no, reason: '题干太短', question: q.question })
    continue
  }
  if (marked.length === 0) {
    skipped.push({ no: q.no, reason: '没有标记正确答案', question: q.question })
    continue
  }
  // 「以上均可 / 以上都对 / A、B、C 均正确」：标记项是兜底选项时，等于「其余选项都正确」
  const ALL_RE = /^(以上|上述|上面).{0,4}(均|都|全)/;
  const isAllOfAbove = (o) => ALL_RE.test(o.text)
  if (marked.some(isAllOfAbove)) {
    const rest = q.options.filter((o) => !isAllOfAbove(o))
    if (rest.length >= 2) {
      entries.push({
        id: `exam-b-${q.no ?? entries.length + 1}`,
        source: '易助B级题库',
        no: q.no,
        question: q.question,
        questionPositive: null,
        negative: false,
        answer: rest.map(label),
        markedOption: marked.map(label).join(' / '),
      })
      continue
    }
  }
  // 「哪个不正确」：被标记的那项描述的是错的做法，收其余选项
  const picks = negative ? q.options.filter((o) => !o.marked) : marked
  if (!picks.length) {
    skipped.push({ no: q.no, reason: '反向题没有其余选项可收', question: q.question })
    continue
  }
  entries.push({
    id: `exam-b-${q.no ?? entries.length + 1}`,
    source: '易助B级题库',
    no: q.no,
    // 反向题：展示与检索都用改写成正向的题干，原问法留一份备查
    question: negative ? toPositive(q.question) : q.question,
    questionRaw: negative ? q.question : null,
    questionPositive: negative ? toPositive(q.question) : null,
    negative,
    answer: picks.map(label),
    markedOption: marked.map(label).join(' / '),
  })
}

const payload = {
  version: 1,
  builtAt: new Date().toISOString(),
  source: '易助B级题库（docx）',
  total: questions.length,
  kept: entries.length,
  skipped: skipped.length,
  entries,
  skippedList: skipped,
}
fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), 'utf8')

console.log(
  JSON.stringify(
    {
      total: questions.length,
      kept: entries.length,
      skipped: skipped.length,
      sample: entries.slice(0, 3),
      skippedSample: skipped.slice(0, 5),
    },
    null,
    2,
  ),
)
