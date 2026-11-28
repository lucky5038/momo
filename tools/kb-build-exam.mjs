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
  if (cur && cur.options.length) questions.push(cur)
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
    question: q.question,
    questionPositive: negative ? toPositive(q.question) : null,
    negative,
    answer: picks.map((o) => (o.key ? `${o.key}、${o.text}` : o.text)),
    markedOption: marked.map((o) => (o.key ? `${o.key}、${o.text}` : o.text)).join(' / '),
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
