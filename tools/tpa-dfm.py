# -*- coding: utf-8 -*-
"""从易助的 DLL 里解析 Delphi 二进制窗体资源（TPF0），拿到「标签文字 + 控件坐标」。

为什么需要它：易助的字段名（如「客户单号」）是 TLabel 自己画出来的，
没有窗口句柄、也读不到文字；只有从窗体资源里才能知道「这个标签写的是什么、
放在哪个坐标」，再结合运行时的窗体位置换算成屏幕坐标，做出「按名字圈字段」。

用法：
    python tpa-dfm.py <dll>              # 打印解析出的组件树
    python tpa-dfm.py <dll> --json out   # 导出 {form, labels, controls, pairs}
    python tpa-dfm.py <dll> --pairs      # 只打印「标签 -> 输入框」配对结果
"""

import json
import struct
import sys

# Delphi TValueType 的真实顺序（顺序错一个就全线错位）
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
VA_NIL = 13
VA_COLLECTION = 14
VA_SINGLE = 15
VA_CURRENCY = 16
VA_DATE = 17
VA_WSTRING = 18
VA_INT64 = 19
VA_UTF8STRING = 20
VA_DOUBLE = 21

INPUT_CLASSES = {
    'TurDBEdit', 'TurDBButtonEdit', 'TurDBLookupButtonEdit', 'TurDBLookupComboDlg',
    'TurDBLookupComboBox', 'TwwDBComboBox', 'TDcDBComboBox', 'TurDBMemo', 'TurDBRichEdit',
    'TMaskEdit', 'TEdit', 'TDBEdit', 'TDBComboBox', 'TComboBox', 'TCheckBox', 'TDBCheckBox',
}
READONLY_CLASSES = {'TurDBText', 'TDBText', 'TLabel2', 'TurLabel'}
LABEL_CLASSES = {'TLabel', 'TcxLabel', 'TRzLabel', 'TStaticText', 'TurLabel'}


class Reader:
    def __init__(self, buf, pos=0):
        self.b = buf
        self.p = pos

    def eof(self):
        return self.p >= len(self.b)

    def u8(self):
        v = self.b[self.p]
        self.p += 1
        return v

    def peek(self):
        return self.b[self.p] if self.p < len(self.b) else -1

    def take(self, n):
        v = self.b[self.p:self.p + n]
        self.p += n
        return v

    def short_str(self):
        """ReadStr：1 字节长度 + UTF-8（Delphi 2009+）"""
        n = self.u8()
        if n == 0:
            return ''
        return self.take(n).decode('utf-8', 'replace')

    def long_str(self):
        n = struct.unpack('<i', self.take(4))[0]
        if n <= 0:
            return ''
        return self.take(n).decode('utf-8', 'replace')


def read_value(r, depth=0):
    if depth > 24:
        raise ValueError('嵌套过深')
    t = r.u8()
    if t == VA_NULL:
        return None
    if t == VA_INT8:
        return r.u8()
    if t == VA_INT16:
        return struct.unpack('<h', r.take(2))[0]
    if t == VA_INT32:
        return struct.unpack('<i', r.take(4))[0]
    if t == VA_INT64:
        return struct.unpack('<q', r.take(8))[0]
    if t == VA_EXTENDED:
        raw = r.take(10)          # 10 字节，必须整段吃掉
        return struct.unpack('<d', raw[:8])[0]
    if t == VA_SINGLE:
        return struct.unpack('<f', r.take(4))[0]
    if t == VA_DOUBLE:
        return struct.unpack('<d', r.take(8))[0]
    if t == VA_CURRENCY:
        return struct.unpack('<q', r.take(8))[0] / 10000.0
    if t == VA_DATE:
        return struct.unpack('<d', r.take(8))[0]
    if t == VA_STRING:
        return r.short_str()
    if t == VA_LSTRING or t == VA_UTF8STRING:
        return r.long_str()
    if t == VA_WSTRING:
        n = struct.unpack('<i', r.take(4))[0]
        if n <= 0:
            return ''
        return r.take(n * 2).decode('utf-16-le', 'replace')
    if t == VA_IDENT:
        return r.short_str()
    if t == VA_FALSE:
        return False
    if t == VA_TRUE:
        return True
    if t == VA_NIL:
        return None
    if t == VA_BINARY:
        n = struct.unpack('<i', r.take(4))[0]
        r.take(n)
        return {'binary': n}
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
            v = read_value(r, depth + 1)
            out.append(v)
            if r.peek() == VA_NULL:
                r.u8()
                break
        return out
    if t == VA_COLLECTION:
        out = []
        while True:
            b = r.peek()
            if b in (VA_NULL, -1):
                if b == VA_NULL:
                    r.u8()
                break
            r.u8()                     # 每项前面有个 1 字节标记
            item = {}
            while True:
                name = r.short_str()
                if not name:
                    break
                item[name] = read_value(r, depth + 1)
            out.append(item)
        return out
    raise ValueError('未知值类型 %d（偏移 %d）' % (t, r.p))


def read_prefix(r, is_root=False):
    """组件前缀：0xF? 表示带 flags；否则这一字节就是类名长度（老式写法没有前缀）。

    返回 (flags, 是否已消费类名长度)。实现上让调用方决定：这里只返回 flags，
    并把「当前字节若是类名长度则回退」的信息通过 peek 约定处理。
    """
    b = r.peek()
    if b == -1:
        return None
    if (b & 0xF0) == 0xF0:
        r.u8()
        return b & 0x0F
    if b == 0:
        if is_root:
            r.u8()
            return None
        return None
    return 0


def read_body(r, flags=0):
    if flags and (flags & 0x02):          # ffChildPos：写的是一个「值」，不是固定 4 字节
        read_value(r)
    comp = {'class': r.short_str(), 'name': r.short_str(), 'props': {}, 'children': []}
    while True:
        if r.peek() == 0:
            r.u8()
            break
        prop = r.short_str()
        if not prop:
            break
        comp['props'][prop] = read_value(r)
    while True:
        b = r.peek()
        if b == 0 or b == -1:
            if b == 0:
                r.u8()
            break
        flags2 = read_prefix(r)
        if flags2 is None:
            break
        comp['children'].append(read_body(r, flags2))
    return comp


def read_component(r, is_root=False):
    flags = read_prefix(r, is_root=is_root)
    if flags is None and not is_root:
        return None
    return read_body(r, flags or 0)

def parse(buf):
    """DLL 里的窗体资源是 RT_RCDATA，TPF0 不一定在偏移 0，逐个找。"""
    forms = []
    pos = 0
    while True:
        j = buf.find(b'TPF0', pos)
        if j < 0:
            break
        pos = j + 4
        r = Reader(buf, j + 4)
        try:
            root = read_component(r, is_root=True)
        except Exception as exc:      # noqa: BLE001
            continue
        if root and root['class']:
            forms.append(root)
    return forms


CONTAINERS = ('Tfrm', 'TPanel', 'TTabSheet', 'TGroupBox', 'TRadioGroup', 'TScrollBox', 'TPageControl')


def walk(comp, depth=0, out=None, ox=0, oy=0):
    """把相对父容器的坐标累加成窗体坐标（子控件的 Left/Top 是相对父容器的）。"""
    if out is None:
        out = []
    p = comp['props']
    cap = p.get('Caption')
    txt = p.get('Text')
    left = p.get('Left') or 0
    top = p.get('Top') or 0
    ax, ay = ox + left, oy + top
    out.append({
        'depth': depth,
        'class': comp['class'],
        'name': comp['name'],
        'caption': cap if isinstance(cap, str) else '',
        'text': txt if isinstance(txt, str) else '',
        'left': left,
        'top': top,
        'ax': ax,
        'ay': ay,
        'width': p.get('Width'),
        'height': p.get('Height'),
        'visible': p.get('Visible', True),
    })
    is_container = comp['class'].startswith(CONTAINERS)
    for c in comp['children']:
        walk(c, depth + 1, out, ax if is_container else ox, ay if is_container else oy)
    return out


def build_pairs(items):
    """给每个输入框找最近的标签：优先「左侧同一行」，其次「正上方」。"""
    labels = [i for i in items
              if i['class'] in LABEL_CLASSES and (i['caption'] or i['text'])]
    for i in labels:
        i['label'] = (i['caption'] or i['text']).strip().rstrip('：:')
    inputs = [i for i in items if i['class'] in INPUT_CLASSES]
    pairs = []
    for inp in inputs:
        bx, by = inp['ax'], inp['ay']
        bw, bh = inp['width'] or 0, inp['height'] or 0
        best = None
        for lb in labels:
            lx, ly = lb['ax'], lb['ay']
            lw, lh = lb['width'] or 0, lb['height'] or 0
            row_overlap = min(by + bh, ly + lh) - max(by, ly)
            same_row = row_overlap > min(bh, lh) * 0.5
            if same_row and lx + lw <= bx + 4:
                dist = bx - (lx + lw)
                score = dist
            elif lx <= bx + bw and lx + lw >= bx and ly + lh <= by + 4:
                score = (by - (ly + lh)) + abs(lx - bx) * 0.5
            else:
                continue
            if score < 0:
                continue
            if best is None or score < best[0]:
                best = (score, lb)
        pairs.append({
            'label': best[1]['label'] if best else '',
            'class': inp['class'],
            'name': inp['name'],
            'x': bx, 'y': by, 'w': bw, 'h': bh,
            'distance': round(best[0], 1) if best else None,
        })
    return pairs


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return
    path = sys.argv[1]
    buf = open(path, 'rb').read()
    forms = parse(buf)
    if not forms:
        print('没找到 TPF0 资源')
        return

    out_forms = []
    for root in forms:
        items = walk(root)
        pairs = build_pairs(items)
        out_forms.append({'form': root['name'], 'class': root['class'], 'items': items, 'pairs': pairs})

    if '--json' in sys.argv:
        out = sys.argv[sys.argv.index('--json') + 1]
        with open(out, 'w', encoding='utf-8') as f:
            json.dump(out_forms, f, ensure_ascii=False, indent=1)
        print('wrote %s (%d forms)' % (out, len(out_forms)))
        return

    if '--pairs' in sys.argv:
        for form in out_forms:
            print('== %s (%s) 输入控件 %d 个' % (form['form'], form['class'], len(form['pairs'])))
            for pr in form['pairs']:
                print('   %-14s %-12s %-20s (%s,%s) %sx%s' % (
                    pr['label'] or '(无标签)', pr['class'], pr['name'],
                    pr['x'], pr['y'], pr['w'], pr['h']))
        return

    for form in out_forms:
        print('== %s (%s)' % (form['form'], form['class']))
        for it in form['items']:
            cap = it['caption'] or it['text']
            print('%s%-24s %-18s @(%s,%s) %sx%s %s' % (
                '  ' * it['depth'], it['class'], it['name'],
                it['ax'], it['ay'], it['width'], it['height'], (cap or '')[:24]))


if __name__ == '__main__':
    main()
