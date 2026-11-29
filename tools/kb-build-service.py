# -*- coding: utf-8 -*-
"""把 EPM 售后问题单（A列问题描述 / B列解决方案）清洗成 source/kb/service.json

用法：
    python tools/kb-build-service.py "D:\\MOMO开发\\售后问题单11.29.xls"

清洗规则：
    - 问题少于 8 字、答案少于 6 字的一律跳过（表里有很多只有半句的碎片行）
    - 答案是「无 / 暂无 / 见图 / 已处理 / 同上 / 一样」这类空壳的跳过
    - 同一问题只留第一条
    - 常见错别字先纠正（TYPO），问题与答案都过一遍
"""
import json
import os
import re
import sys

try:
    import xlrd
except ImportError:
    sys.exit("需要先 pip install xlrd")

# 常见错别字 / 术语纠正（左：写错的；右：正确的）
TYPO = [
    ("登陆", "登录"),
    ("所以客户端", "所有客户端"),
    ("供用商", "供应商"),
    ("主身", "单身"),          # 易助术语：单据单身 = 明细行
    ("单身维护", "单身维护"),
    ("分录入", "分录"),
    ("记算", "计算"),
    ("认别", "识别"),
    ("配至", "配置"),
    ("选顶", "选项"),
    ("佰", "百"),
    ("帐", "账"),
    ("库存重", "库存量"),
]

EMPTY_ANSWERS = {"无", "暂无", "没有", "见图", "已处理", "同上", "一样", "ok", "OK", "-", "—", "/"}


def norm(s):
    s = str(s or "").replace("\r", " ").replace("\n", " ")
    s = re.sub(r"\s+", " ", s).strip()
    for bad, good in TYPO:
        if bad and bad != good and bad in s:
            s = s.replace(bad, good)
    return s


def main():
    if len(sys.argv) < 2:
        sys.exit("用法：python tools/kb-build-service.py <售后问题单.xls>")
    src = sys.argv[1]
    book = xlrd.open_workbook(src)
    sheet = book.sheet_by_index(0)

    seen = {}
    skipped_short = skipped_empty = 0
    for i in range(1, sheet.nrows):
        q = norm(sheet.cell_value(i, 0))
        a = norm(sheet.cell_value(i, 1))
        if len(q) < 8 or len(a) < 6:
            skipped_short += 1
            continue
        if a in EMPTY_ANSWERS or q == a:
            skipped_empty += 1
            continue
        if q in seen:
            continue
        seen[q] = a

    entries = [{"q": q, "a": [a], "src": "EPM售后问题单"} for q, a in seen.items()]
    doc = {
        "version": "1.1",
        "note": "来自 EPM 售后问题单：A 列问题描述 / B 列解决方案（已去碎片行、纠正常见错别字）",
        "entries": entries,
    }
    out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "source", "kb", "service.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))

    print("原始数据行: %d" % (sheet.nrows - 1))
    print("太短跳过  : %d" % skipped_short)
    print("空壳跳过  : %d" % skipped_empty)
    print("收录      : %d" % len(entries))
    print("输出      : %s (%d 字节)" % (out, os.path.getsize(out)))


if __name__ == "__main__":
    main()
