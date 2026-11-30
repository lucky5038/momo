# -*- coding: utf-8 -*-
"""问一句回归：跑一批真实问句，检查类型是否符合预期"""
import json, urllib.request, sys

CASES = [
    ("帮我打开采购单", ["open"]),
    ("打开进货单", ["open"]),
    ("采购单在哪里", ["menu"]),
    ("采购底稿在哪个菜单", ["menu"]),
    ("采购底稿的单号在哪填", ["field"]),
    ("单号在哪填", ["clarify"]),
    ("采购单的在哪填", ["clarify"]),
    ("采购单我不会", ["intro"]),
    ("进货单有什么用", ["intro"]),
    ("进货单是干嘛的", ["intro"]),
    ("采购单", ["intro"]),
    ("我不会", ["clarify"]),
    ("客户机怎么装", ["guide"]),
    ("银行对账怎么做", ["guide"]),
    ("销售怎么走", ["guide"]),
    ("采购底稿抛转不了", ["draft-throw"]),
    ("移转明细表能查到哪些单据", ["kb"]),
    ("采购单的送货地址在哪填", ["field"]),
    ("采购单的在哪填", ["clarify"]),
    ("入库单在哪里", ["menu"]),
    ("收料单的送货地址在哪填", ["field"]),
    ("到货单有什么用", ["intro"]),
    ("采购单在哪填 我不会", ["field", "clarify"]),
    ("采购单在哪", ["menu"]),
    ("采购底稿在哪个菜单", ["menu"]),
    ("库存怎么盘点", ["guide"]),
    ("今天天气怎么样", ["unknown"]),
    ("帮我写一首诗", ["unknown"]),
]

def ask(q, ctx=None):
    body = {"q": q}
    if ctx: body["ctx"] = ctx
    data = json.dumps(body).encode()
    req = urllib.request.Request("http://127.0.0.1:8787/api/ask", data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.loads(r.read().decode())

ok = 0
bad = []
for q, want in CASES:
    try:
        o = ask(q)
        kind = o.get("kind") or o.get("intent") or "?"
        hits = [w for w in want if w == kind]
        if hits:
            ok += 1
            print("PASS", q, "->", kind)
        else:
            bad.append((q, want, kind, o.get("title")))
            print("FAIL", q, "->", kind, "(want", want, ") |", o.get("title"))
    except Exception as e:
        bad.append((q, want, "err", str(e)))
        print("ERR ", q, e)

print("\n%d/%d passed" % (ok, len(CASES)))
if bad:
    sys.exit(1)