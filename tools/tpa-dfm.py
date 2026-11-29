# -*- coding: utf-8 -*-
"""从易助的 DLL 里把 Delphi 二进制窗体资源(TPF0)解析出来。

用途：易助的标签(TLabel)不是独立窗口、没有句柄，取不到文字和坐标，
所以改从窗体资源里读「标签写了什么 + 在设计期放在哪」，
再配合运行时的窗体位置换算成屏幕坐标，给培训页画字段级红框。

用法：
    python tpa-dfm.py <dll 路径>            # 打印解析到的组件树
    python tpa-dfm.py <dll 路径> --json out.json
"""

import json
import struct
import sys

# DFM 二进制值类型
VA_NULL = 0
VA_LIST = 1
VA_INT8 = 2
VA_INT16 = 3
VA_INT32 = 4
VA_EXTENDED = 5
VA_STRING = 6
VA_IDENT = 7
VA_FALSE = 8
VA_TRUE = 9
VA_BINARY = 10
VA_SET = 11
VA_LSTRING = 12
VA_COLLECTION = 13
VA_SINGLE = 14
VA_CURRENCY = 15
VA_DATE = 16
VA_WSTRING = 17
VA_INT64 = 17
VA_UTF16_LEN32 = 18   # 0x12：Int32 长度 + UTF-16LE 字符（易助标题就是这种）
VA_DOUBLE = 19


class Reader:
    def __init__(self, buf, pos=0):
        self.b = buf
        self.p = pos

    def eof(self):
        return self.p >= len(self.b)

    def byte(self):
        v = self.b[self.p]
        self.p += 1
        return v

    def take(self, n):
        v = self.b[self.p:self.p + n]
        self.p += n
        return v

    def short_str(self):
        n = self.byte()
        raw = self.take(n)
        return raw.decode('gbk', 'replace')

    def utf8_str(self):
        n = self.byte()
        if n == 0xFF:
            n = struct.unpack('<I', self.take(4))[0]
        raw = self.take(n)
        return raw.decode('utf-8', 'replace')


def read_value(r):
    t = r.byte()
    if t in (VA_NULL,):
        return None
    if t in (VA_INT8,):
        return r.byte()
    if t in (VA_INT16,):
        return struct.unpack('<h', r.take(2))[0]
    if t in (VA_INT32,):
        return struct.unpack('<i', r.take(4))[0]
    if t == VA_STRING:
        return r.short_str()
    if t == VA_LSTRING:
        return r.utf8_str()
    if t == VA_WSTRING:
        n = r.byte()
        raw = r.take(n * 2)
        return raw.decode('utf-16-le', 'replace')
    if t == VA_UTF16_LEN32:
        n = struct.unpack('<i', r.take(4))[0]
        raw = r.take(n * 2)
        return raw.decode('utf-16-le', 'replace')
    if t == VA_INT64:
        return struct.unpack('<q', r.take(8))[0]
    if t == VA_DOUBLE:
        return struct.unpack('<d', r.take(8))[0]
    if t == VA_IDENT:
        return r.short_str()
    if t == VA_FALSE:
        return False
    if t == VA_TRUE:
        return True
    if t == VA_EXTENDED:
        raw = r.take(10)  # 10 字节 Extended，必须整段吃掉，否则后面全错位
        return struct.unpack('<d', raw[:8])[0]
    if t == VA_SINGLE:
        return struct.unpack('<f', r.take(4))[0]
    if t == VA_CURRENCY:
        return struct.unpack('<q', r.take(8))[0] / 10000.0
    if t == VA_DATE:
        return struct.unpack('<d', r.take(8))[0]
    if t == VA_BINARY:
        n = struct.unpack('<I', r.take(4))[0]
        return {'bin': n}
    if t == VA_SET:
        out = []
        while True:
            s = r.short_str()
            if not s:
                return out
            out.append(s)
    if t == VA_LIST:
        out = []
        while True:
            v = read_value(r)
            out.append(v)
            if r.b[r.p] == VA_NULL:
                r.p += 1
                break
        return out
    if t == VA_COLLECTION:
        out = []
        while True:
            if r.b[r.p] != 0x01:  # vaList 起始
                break
            r.p += 1
            item = {}
            while True:
                name = r.short_str()
                if not name:
                    break
                item[name] = read_value(r)
            out.append(item)
            if r.b[r.p] == VA_NULL:
                r.p += 1
                break
        return out
    raise ValueError('unknown value type %d at %d' % (t, r.p))


def read_component(r):
    comp = {'class': '', 'name': '', 'props': {}, 'children': []}
    first = r.byte()
    flags = 0
    if (first & 0xF0) == 0xF0:
        flags = first & 0x0F
        comp['class'] = r.short_str()
    else:
        n = first
        comp['class'] = r.take(n).decode('gbk', 'replace')
    if flags & 0x02:  # ffChildPos
        r.take(4)
    comp['name'] = r.short_str()
    while True:
        prop = r.short_str()
        if not prop:
            break
        comp['props'][prop] = read_value(r)
    # 子对象列表：有的资源前面有 vaList(0x01) 标记，有的没有，统一按「遇到 0 结束」处理
    while not r.eof():
        b = r.b[r.p]
        if b == VA_LIST:
            r.p += 1
            continue
        if b == VA_NULL:
            r.p += 1
            break
        if (b & 0xF0) == 0xF0 or 2 <= b <= 60:
            comp['children'].append(read_component(r))
            continue
        break
    return comp


def parse(buf):
    """在整份文件里找所有 TPF0 资源（DLL 里是 RT_RCDATA，不在偏移 0）。"""
    roots = []
    pos = 0
    while True:
        j = buf.find(b'TPF0', pos)
        if j < 0:
            break
        pos = j + 4
        r = Reader(buf, j + 4)
        while not r.eof():
            try:
                roots.append(read_component(r))
            except Exception:
                break
    return roots


def walk(comp, depth=0, out=None):
    if out is None:
        out = []
    cap = comp['props'].get('Caption')
    out.append({
        'depth': depth,
        'class': comp['class'],
        'name': comp['name'],
        'caption': cap if isinstance(cap, str) else '',
        'left': comp['props'].get('Left'),
        'top': comp['props'].get('Top'),
        'width': comp['props'].get('Width'),
        'height': comp['props'].get('Height'),
        'text': comp['props'].get('Text') if isinstance(comp['props'].get('Text'), str) else '',
    })
    for c in comp['children']:
        walk(c, depth + 1, out)
    return out


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return
    path = sys.argv[1]
    buf = open(path, 'rb').read()
    roots = parse(buf)
    if not roots:
        print('没找到 TPF0 资源')
        return
    flat = []
    for root in roots:
        walk(root, 0, flat)
    if '--json' in sys.argv:
        out = sys.argv[sys.argv.index('--json') + 1]
        with open(out, 'w', encoding='utf-8') as f:
            json.dump(flat, f, ensure_ascii=False, indent=1)
        print('wrote %s (%d items)' % (out, len(flat)))
        return
    for it in flat:
        cap = it['caption'] or it['text']
        print('%s%-22s %-16s (%s,%s) %sx%s %s' % (
            '  ' * it['depth'], it['class'], it['name'],
            it['left'], it['top'], it['width'], it['height'], cap[:20]))


if __name__ == '__main__':
    main()
