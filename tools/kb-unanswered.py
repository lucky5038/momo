# -*- coding: utf-8 -*-
"""
未命中复盘：读 kb-unanswered.jsonl，按问法聚合出高频 Top N。

用法：
  python tools/kb-unanswered.py                # 默认 Top 20
  python tools/kb-unanswered.py --top 50
  python tools/kb-unanswered.py --days 7       # 只看最近 7 天
  python tools/kb-unanswered.py --merge        # 直接把高频问法抓成待补清单 json

数据来源：%APPDATA%\\N-B助手-开发版\\kb-unanswered.jsonl（后端 answer 不了时 append）
输出：控制台表格 + 可选 kb/faq-todo.json（给人工补答案用）
"""
import argparse
import json
import os
import re
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

APP_NAMES = ["N-B助手-开发版", "N-B助手"]


def log_paths():
    appdata = os.environ.get("APPDATA") or ""
    out = []
    for name in APP_NAMES:
        p = os.path.join(appdata, name, "kb-unanswered.jsonl")
        if os.path.exists(p):
            out.append(p)
    return out


def norm(q):
    q = re.sub(r"[，。！？、,.!?;；:：\s]+", "", q or "")
    q = re.sub(r"^(请问|帮我|帮忙|麻烦)", "", q)
    return q.lower()


def load(paths, days):
    since = None
    if days:
        since = datetime.now(timezone.utc) - timedelta(days=days)
    rows = []
    for p in paths:
        with open(p, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except Exception:
                    continue
                if since:
                    try:
                        t = datetime.fromisoformat(row["t"].replace("Z", "+00:00"))
                    except Exception:
                        continue
                    if t < since:
                        continue
                rows.append(row)
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--top", type=int, default=20)
    ap.add_argument("--days", type=int, default=0)
    ap.add_argument("--merge", action="store_true", help="写出 kb/faq-todo.json")
    args = ap.parse_args()

    paths = log_paths()
    if not paths:
        print("没有找到 kb-unanswered.jsonl（还没遇到过答不上来的问题）")
        return
    rows = load(paths, args.days)
    if not rows:
        print("日志为空")
        return

    key_to_raw = {}
    cnt = Counter()
    for r in rows:
        k = norm(r.get("q"))
        if not k:
            continue
        cnt[k] += 1
        if k not in key_to_raw or len(r["q"]) < len(key_to_raw[k]):
            key_to_raw[k] = r["q"]

    total = len(rows)
    uniq = len(cnt)
    print(f"共 {total} 条未命中，去重后 {uniq} 类（数据源 {len(paths)} 个文件）")
    if args.days:
        print(f"统计范围：最近 {args.days} 天")
    print("-" * 72)
    print(f"{'次数':>4}  {'问法'}")
    print("-" * 72)
    for k, n in cnt.most_common(args.top):
        print(f"{n:>4}  {key_to_raw[k]}")

    if args.merge:
        base = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        out = os.path.join(base, "source", "kb", "faq-todo.json")
        items = [
            {"q": key_to_raw[k], "count": n, "status": "待补答案"}
            for k, n in cnt.most_common(args.top)
        ]
        data = {
            "version": 1,
            "note": "未命中问题清单（人工补答案后并入 faq.json / service.json）",
            "generatedAt": datetime.now().isoformat(timespec="seconds"),
            "total": total,
            "items": items,
        }
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with open(out, "w", encoding="utf-8", newline="\n") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        print("-" * 72)
        print(f"已写出 {out}（{len(items)} 条待补）")


if __name__ == "__main__":
    main()
