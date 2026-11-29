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
        body = ' '.join(a)
        if JUNK.match(body):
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
                t = ' '.join(o['a'])
                if t not in ' '.join(best['a']) and t not in extra and len(extra) < 2:
                    extra.append(t)
            if extra:
                best['alt'] = extra
                alt_used += 1
            best['merged'] = len(g)
        merged.append(best)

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