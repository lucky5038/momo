# -*- coding: utf-8 -*-
"""清洗 + 归一 + 别名化 售后问题单知识库
1) 清洗：丢掉过程性/无信息答案（远程处理OK、已处理、客户明白…）
2) 归一：同问题（别名归一 + 去标点）合并，保留信息量最大的答案
3) 别名：把「入库单/收料单/到货单」等统一成「进货单」，问答两侧都改
用法：python kb-clean-service.py [--dry]
"""
import json, re, sys, shutil, os

SRC = r'D:\MOMO开发\source\kb\service.json'

ALIASES = {
    '采购入库单': '进货单', '收货单': '进货单', '收料单': '进货单',
    '到货单': '进货单', '入库单': '进货单', '进货入库单': '进货单',
    '采购订单': '采购单', 'PO单': '采购单', 'po单': '采购单',
    '底稿': '采购底稿',
    '销售订单': '订单', '出货单': '销货单', '发货单': '销货单',
    '销售出库单': '销货单', '销货': '销货单',
    '生产工单': '工单', '制令': '工单', '制令单': '工单',
    '领料': '领料单', '委外加工单': '委外单', '外协单': '委外单',
    '其他入库单': '其它入库单', '客户资料': '客户信息', '客户档案': '客户信息',
    '供应商资料': '供应商信息', '供应商档案': '供应商信息', '厂商': '供应商',
    '品号信息': '商品信息', '料号信息': '商品信息', '物料信息': '商品信息',
    '品号': '商品', '料号': '商品',
    '厂商价格': '供应商商品价格', '供应商价格': '供应商商品价格',
}

# 过程性/无信息答案：不是知识，是工作记录
JUNK = re.compile(
    r'^(远程(处理|调整|设计|操作|指导|连接|登录)?[^。]{0,6}(ok|OK|ＯＫ|完成|处理|调整|解决)?[。.\s]*'
    r'|已(经)?(处理|解决|调整|后台更改|后台修改|复制|电话解释|电话沟通|修改|关闭|重装|设置|远程处理|远程调整|远程修改|指导)[^。]{0,6}(ok|OK|ＯＫ)?[。.\s]*'
    r'|客户(明白|已知|已确认|自己会|会用)[。.\s]*'
    r'|挂了?作业处理[。.\s]*|关掉重来即可[。.\s]*|重新记账即可[。.\s]*'
    r'|替换程序后[^。]{0,4}(ok|OK)[。.\s]*|修改报表即可[。.\s]*'
    r'|(已|重新)?(测试|验证)通过[。.\s]*'
    r'|见(图|附件|截图)[。.\s]*|同上[。.\s]*|-+[。.\s]*)$'
)

# 二级：短答案里的过程话（"王先生已明白。" 这类带人名的整条 JUNK 正则抓不到）
JUNK_SHORT = re.compile(
    r'(已明白|明白了|已知晓|已知悉|已确认|已通知|已答复|已回复|已处理|已解决|已修改|已调整'
    r'|已远程|已电话|已QQ|已微信|已邮件|ok|OK|ＯＫ|好的|收到|谢谢|可以了|正常了'
    r'|转顾问|联系顾问|请顾问|找顾问|客户自己|用户自己|自己操作|自己改)'
)


TAIL_JUNK = re.compile(
    r'[\s，,;；]*(?:[\u4e00-\u9fa5]{0,3}(?:先生|小姐|女士|经理|会计|主管))?'
    r'(?:客户|用户|对方)?(?:已?明白|明白了|已知晓|已确认|已答复|已回复|已处理|已解决|已跟客户确认)'
    r'[。.！!？?\s]*$'
)
MID_JUNK = re.compile(
    r'\s*[，,;；！!。]\s*(?:[\u4e00-\u9fa5]{0,3}(?:先生|小姐|女士|经理|会计|主管))?'
    r'(?:客户|用户|对方)?(?:已?明白|明白了|已知晓|已确认|已答复|已回复|已处理|已解决)'
    r'(?=[\s\d、]|[，,;；。.！!]|[)）]|[并且]|$)'
)


PAREN_JUNK = re.compile(
    r'[（(]\s*(?:客户|用户|对方)?\s*(?:已?明白|已知晓|已确认)\s*(?:操作)?(?:流程)?\s*[)）]'
)
TAIL_FLOW = re.compile(
    r'[\s，,;；]*(?:客户|用户|对方)?(?:已?明白)(?:了)?(?:原因|情况|操作|操作流程|流程)?[。.！!？?\s]*$'
)


SEG_RE = re.compile(r'(?=(?<![\d])[1-9]\s*[、.．]\s*)')


def split_segments(text: str):
    parts = [x for x in SEG_RE.split(text) if x.strip()]
    return parts if len(parts) >= 2 else [text]


TAIL_REMOTE = re.compile(
    r'[\s，,;；]*(?:已)?远程(?:电话|协助|支持|视频|登录)?(?:指导|协助|处理|调整|演示|查看|确认|操作)[^。]{0,40}[。.！!？?\s]*$'
)


def scrub(text: str) -> str:
    s = (text or '').strip()
    for _ in range(3):
        s2 = TAIL_JUNK.sub('', s).strip()
        if s2 == s:
            break
        s = s2
    for _ in range(3):
        s2 = TAIL_REMOTE.sub('', s).strip()
        if s2 == s:
            break
        s = s2
    s = PAREN_JUNK.sub('', s)
    for _ in range(3):
        s2 = TAIL_FLOW.sub('', s).strip()
        if s2 == s:
            break
        s = s2
    s = MID_JUNK.sub('；', s)
    s = re.sub(r'；{2,}', '；', s)
    s = s.replace('；。', '。').replace('；，', '，').replace('；、', '、')
    s = s.strip('；').strip()
    # 多问题合并成一条时，按 1、2、 切段逐段清理，丢掉纯过程段
    if len(s) >= 40:
        segs = []
        for seg in split_segments(s):
            seg = TAIL_JUNK.sub('', seg).strip()
            seg = PAREN_JUNK.sub('', seg).strip()
            if not seg or is_junk_answer(seg):
                continue
            segs.append(seg)
        if segs:
            s = ' '.join(segs).strip()
    return s


def is_junk_answer(text: str) -> bool:
    s = (text or '').strip()
    if not s:
        return True
    if JUNK.match(s if s.endswith('。') else s + '。'):
        return True
    if len(s) <= 14 and JUNK_SHORT.search(s):
        return True
    return False


PUNCT = re.compile(r'[\s，。！？、；：“”‘’（）()\[\]【】<>《》?？!！~·…—\-,\.:;"]+')


def canon(text: str) -> str:
    for k in sorted(ALIASES, key=len, reverse=True):
        c = ALIASES[k]
        if k not in text:
            continue
        # 已经是系统叫法（「采购底稿」含「底稿」）就别再替换，避免「采购采购底稿」
        if k in c and c in text:
            continue
        text = text.replace(k, c)
    for dup in ('采购采购', '进货进货', '进货单单', '采购单单'):
        if dup in text:
            text = text.replace(dup, dup[:2])
    return text


def qkey(q: str) -> str:
    t = canon(q)
    t = PUNCT.sub('', t)
    return t.lower()


def alen(e):
    return len(''.join(e.get('a') or []))


def main():
    dry = '--dry' in sys.argv
    d = json.load(open(SRC, encoding='utf-8'))
    items = d['entries']
    before = len(items)

    kept, dropped_junk, dropped_empty = [], 0, 0
    for e in items:
        q = (e.get('q') or '').strip()
        a = [x.strip() for x in (e.get('a') or []) if x and x.strip()]
        if not q or not a:
            dropped_empty += 1
            continue
        a = [scrub(x) for x in a]
        a = [x for x in a if x and len(x) >= 6 and not is_junk_answer(x)]
        if not a:
            dropped_junk += 1
            continue
        e['q'] = canon(q)
        e['a'] = [canon(x) for x in a]
        kept.append(e)

    # 归一：同 key 合并
    groups = {}
    for e in kept:
        groups.setdefault(qkey(e['q']), []).append(e)

    merged, alt_used = [], 0
    for k, g in groups.items():
        g.sort(key=alen, reverse=True)
        best = dict(g[0])
        if len(g) > 1:
            extra = []
            for o in g[1:]:
                t = scrub(' '.join(o['a']))
                if not t or is_junk_answer(t):
                    continue
                if t not in ' '.join(best['a']) and t not in extra and len(extra) < 2:
                    extra.append(t)
            best.pop('alt', None)
            if extra:
                best['alt'] = extra
                alt_used += 1
            best['merged'] = len(g)
        merged.append(best)

    # 最终一遍：所有条目的 alt 统一清洗（防源文件里遗留的旧 alt）
    for e in merged:
        if 'alt' in e:
            cleaned = []
            for x in (e.get('alt') or []):
                y = scrub(x)
                if y and not is_junk_answer(y) and y not in cleaned:
                    cleaned.append(y)
            if cleaned:
                e['alt'] = cleaned[:2]
            else:
                e.pop('alt', None)

    merged.sort(key=lambda e: qkey(e['q']))
    out = {
        'version': d.get('version', 1),
        'note': d.get('note', ''),
        'cleaned': {
            'before': before,
            'after': len(merged),
            'droppedJunk': dropped_junk,
            'droppedEmpty': dropped_empty,
            'mergedGroups': sum(1 for e in merged if e.get('merged')),
        },
        'entries': merged,
    }
    print('before', before, '-> after', len(merged))
    print('dropped junk', dropped_junk, 'empty', dropped_empty, 'merged groups', out['cleaned']['mergedGroups'])
    if dry:
        return
    shutil.copyfile(SRC, SRC + '.bak')
    json.dump(out, open(SRC, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print('written', os.path.getsize(SRC), 'bytes')


if __name__ == '__main__':
    main()