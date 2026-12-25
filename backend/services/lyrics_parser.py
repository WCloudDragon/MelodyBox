"""
歌词解析服务（Python 侧单一事实来源）

从原前端 src/utils/parseLyrics.js / format.js / ttml.js 迁移而来，
负责把 LRC / TTML / 纯文本歌词解析为统一的行结构，供：
  1. 后端向量生成（取干净原文，去除标签/时间戳/翻译）；
  2. 前端全屏播放页 / 桌面歌词窗（通过 /api/lyrics/parsed 获取解析结果）。

输出行字段与旧前端解析器保持一致（驼峰命名，前端零字段迁移）：
  [{ time, end, mainEnd?, original, translation, segments?, wordLevel, gap, agentIndex?, background? }]
说明：TTML 背景人声的逐字 charSegments 属于 UI 派生，由前端按需计算。
"""
import math
import re
import xml.etree.ElementTree as ET

# ==================== 通用工具 ====================


def _fmt_float(v):
    """保持普通 float，JSON 序列化交给 Flask。"""
    return float(v)


# ==================== LRC 解析 ====================

_LRC_TIME_RE = re.compile(r'\[(\d{2}):(\d{2})[.:](\d{2,3})\]')
_LRC_LINE_SPLIT_RE = re.compile(r'\r?\n')


def _normalize_lrc_text(lrc_text):
    """与前端 parseLRC 的归一化完全一致：还原字面量转义并 trim。"""
    text = (lrc_text or '').strip()
    text = text.replace('\\r\\n', '\n').replace('\\n', '\n').replace('\\r', '\n')
    text = text.replace("\\'", "'").replace('\\"', '"')
    return text


def _lrc_time_from_match(m):
    minutes = int(m.group(1))
    seconds = int(m.group(2))
    ms = int(m.group(3).ljust(3, '0'))
    return minutes * 60 + seconds + ms / 1000.0


def _merge_end(a, b):
    vals = [v for v in (a, b) if v is not None]
    return min(vals) if vals else None


def _merge_bilingual(entries):
    """合并相同时戳（<0.01s）的相邻条目为双语歌词对。"""
    merged = []
    i = 0
    n = len(entries)
    while i < n:
        cur = entries[i]
        if i + 1 < n and abs(cur['time'] - entries[i + 1]['time']) < 0.01:
            nxt = entries[i + 1]
            merged.append({
                'time': cur['time'],
                'original': cur.get('text', ''),
                'translation': nxt.get('text', ''),
                'segments': cur.get('segments') or None,
                'wordLevel': bool(cur.get('wordLevel') or nxt.get('wordLevel') or False),
                'end': _merge_end(cur.get('end'), nxt.get('end')),
            })
            i += 2
        else:
            merged.append({
                'time': cur['time'],
                'original': cur.get('text', ''),
                'translation': None,
                'segments': cur.get('segments') or None,
                'wordLevel': bool(cur.get('wordLevel') or False),
                'end': cur.get('end') if cur.get('end') is not None else None,
            })
            i += 1
    return merged


def _compute_lrc_gaps(lines):
    """与前端 parseLRC 末尾的 gap 预计算一致。"""
    for i, line in enumerate(lines):
        if line.get('end') is None:
            line['gap'] = 0
            next_after = None
            for j, other in enumerate(lines):
                if j == i:
                    continue
                t = other['time']
                if t > line['time'] and (next_after is None or t < next_after):
                    next_after = t
            if next_after is not None:
                line['gap'] = next_after - line['time']
            continue
        base_end = line['end']
        next_after = None
        for j, other in enumerate(lines):
            if j == i:
                continue
            t = other['time']
            if t > base_end and (next_after is None or t < next_after):
                next_after = t
        line['gap'] = (next_after - base_end) if next_after is not None else 0
    return lines


def parse_lrc(lrc_text):
    if not lrc_text:
        return []
    normalized = _normalize_lrc_text(lrc_text)
    source_lines = _LRC_LINE_SPLIT_RE.split(normalized)
    entries = []

    for raw_line in source_lines:
        line = raw_line.strip()
        if not line:
            continue
        matches = list(_LRC_TIME_RE.finditer(line))
        if not matches:
            continue

        if len(matches) == 1:
            m = matches[0]
            time = _lrc_time_from_match(m)
            text = line[m.end():].strip()
            if text:
                entries.append({'time': time, 'text': text, 'end': None})
        else:
            times = [_lrc_time_from_match(m) for m in matches]
            segments = []
            for idx, m in enumerate(matches):
                seg_time = times[idx]
                text_start = m.end()
                text_end = matches[idx + 1].start() if idx + 1 < len(matches) else len(line)
                raw_text = line[text_start:text_end]
                if raw_text.strip():
                    segments.append({'time': seg_time, 'text': raw_text})
                elif re.search(r'\s', raw_text) and segments:
                    # 两个时间戳之间只有空白：归入前一个 segment，避免丢空格
                    segments[-1]['text'] += raw_text
            if segments:
                full_text = ''.join(s['text'] for s in segments)
                end_time = times[-1]
                if len(segments) >= 2:
                    entries.append({
                        'time': segments[0]['time'],
                        'text': full_text,
                        'segments': segments,
                        'wordLevel': True,
                        'end': end_time,
                    })
                else:
                    entries.append({
                        'time': segments[0]['time'],
                        'text': full_text,
                        'end': end_time,
                    })

    if not entries:
        # 纯文本回退：按行拆分，每行估算 4 秒间隔（保持旧前端字段形状）
        plain_lines = [ln for ln in source_lines if ln.strip()]
        if not plain_lines:
            return []
        return [
            {'time': i * 4, 'original': ln.strip(), 'translation': None}
            for i, ln in enumerate(plain_lines)
        ]

    entries.sort(key=lambda e: e['time'])
    merged = _merge_bilingual(entries)
    return _compute_lrc_gaps(merged)


# ==================== TTML 解析 ====================

_TTML_SKIP_ROLES = {'x-translation', 'x-bg', 'x-roman'}
_TTML_OFFSET_RE = re.compile(r'^(\d+(?:\.\d+)?)(ms|s|m|h)?$', re.I)
_XML_SPACE_RE = re.compile(r'\s+')
_NON_SPACE_RE = re.compile(r'\S')
_END_SPACE_RE = re.compile(r'\s$')


def _parse_ttml_time(value):
    if value is None:
        return None
    raw = str(value).strip()
    if not raw:
        return None
    m = _TTML_OFFSET_RE.match(raw)
    if m:
        n = float(m.group(1))
        if not math.isfinite(n):
            return None
        unit = (m.group(2) or 's').lower()
        scale = 0.001 if unit == 'ms' else 60.0 if unit == 'm' else 3600.0 if unit == 'h' else 1.0
        return n * scale
    parts = raw.split(':')
    if len(parts) in (2, 3):
        try:
            nums = [float(p) for p in parts]
        except ValueError:
            return None
        if any(not math.isfinite(v) for v in nums):
            return None
        if len(nums) == 2:
            return nums[0] * 60 + nums[1]
        return nums[0] * 3600 + nums[1] * 60 + nums[2]
    return None


def _local_name(tag):
    if not isinstance(tag, str):
        return ''
    if '}' in tag:
        return tag.rsplit('}', 1)[1]
    return tag


def _attr(el, name):
    """按本地名取属性（兼容 ElementTree 命名空间展开后的 {ns}name 与普通 name）。"""
    if name in el.attrib:
        return el.attrib.get(name)
    for key, val in el.attrib.items():
        if key.endswith('}' + name) or key == 'ttm:' + name:
            return val
    return None


def _role_of(el):
    val = _attr(el, 'role')
    return val or ''


def _visible_text(el):
    """取节点可见文本：跳过翻译、背景人声与罗马音。"""
    out = el.text or ''
    for child in el:
        if _role_of(child) not in _TTML_SKIP_ROLES:
            out += _visible_text(child)
        out += child.tail or ''
    return out


def _collect_spans(el, segments):
    """收集主唱逐字片段；逻辑与前端 collectSpans 保持一致（含空格归属）。"""
    pending = ''

    def handle_text(raw):
        nonlocal pending
        if not raw:
            return
        text = raw if _NON_SPACE_RE.search(raw) else ' '
        if segments:
            last = segments[-1]
            if not (text == ' ' and _END_SPACE_RE.search(last['text'])):
                last['text'] += text
        elif not (text == ' ' and _END_SPACE_RE.search(pending)):
            pending += text

    handle_text(el.text)
    for child in el:
        role = _role_of(child)
        if role not in _TTML_SKIP_ROLES:
            begin = _parse_ttml_time(_attr(child, 'begin'))
            if begin is None:
                _collect_spans(child, segments)
            else:
                text = _visible_text(child)
                if text:
                    segments.append({'time': begin, 'text': pending + text})
                    pending = ''
        handle_text(child.tail)


def _collect_backgrounds(p):
    """收集背景人声块（x-bg）。"""
    blocks = []
    for child in list(p):
        if _role_of(child) != 'x-bg':
            continue
        segments = []
        _collect_spans(child, segments)
        text = _XML_SPACE_RE.sub(' ', _visible_text(child)).strip()
        if not text:
            continue
        begin = _parse_ttml_time(_attr(child, 'begin'))
        end = _parse_ttml_time(_attr(child, 'end'))
        blocks.append({
            'time': begin if begin is not None else (segments[0]['time'] if segments else None),
            'end': end,
            'text': text,
            'segments': segments,
        })
    return blocks


def _find_translation(el, is_bg=False):
    main = ''
    bg = ''
    for child in list(el):
        role = _role_of(child)
        if role == 'x-translation':
            t = _visible_text(child).strip()
            if t:
                if is_bg:
                    if not bg:
                        bg = t
                elif not main:
                    main = t
            continue
        if role == 'x-bg':
            t = _find_translation(child, True)
            if t and not bg:
                bg = t
            continue
        t = _find_translation(child, is_bg)
        if t:
            if is_bg:
                if not bg:
                    bg = t
            elif not main:
                main = t
    return main or bg


def _compute_ttml_gaps(lines):
    """与前端 computeGaps 一致。"""
    for i, line in enumerate(lines):
        if line.get('end') is None:
            line['gap'] = 0
            next_after = None
            for j, other in enumerate(lines):
                if j == i:
                    continue
                t = other['time']
                if t > line['time'] and (next_after is None or t < next_after):
                    next_after = t
            if next_after is not None:
                line['gap'] = next_after - line['time']
            continue
        base_end = line['end']
        next_after = None
        for j, other in enumerate(lines):
            if j == i:
                continue
            t = other['time']
            if t > base_end and (next_after is None or t < next_after):
                next_after = t
        line['gap'] = (next_after - base_end) if next_after is not None else 0
    return lines


def parse_ttml(ttml_text):
    if not ttml_text or not isinstance(ttml_text, str):
        return []
    try:
        root = ET.fromstring(ttml_text)
    except Exception:
        return []

    lines = []
    for p in root.iter():
        if _local_name(p.tag) != 'p':
            continue
        segments = []
        _collect_spans(p, segments)
        backgrounds = _collect_backgrounds(p)
        original = _XML_SPACE_RE.sub(' ', ''.join(s['text'] for s in segments)).strip()
        translation = _find_translation(p) or None

        # 整行只有背景人声（主唱为空）：作为普通行展示
        if not original and backgrounds:
            original = backgrounds[0]['text']
            backgrounds = []
        if not original and not translation:
            continue

        begin = _parse_ttml_time(_attr(p, 'begin'))
        p_end = _parse_ttml_time(_attr(p, 'end'))
        if begin is not None:
            time = begin
        elif segments and segments[0].get('time') is not None:
            time = segments[0]['time']
        elif backgrounds and backgrounds[0].get('time') is not None:
            time = backgrounds[0]['time']
        else:
            time = 0

        for bg in backgrounds:
            if bg.get('time') is None:
                bg['time'] = time

        end = p_end
        if end is not None:
            for bg in backgrounds:
                bg_end = bg.get('end') if bg.get('end') is not None else bg.get('time')
                if bg_end is not None and bg_end > end:
                    end = bg_end

        lines.append({
            'time': time,
            'end': end,
            'mainEnd': p_end,
            'original': original or translation or '',
            'translation': translation,
            'segments': segments if len(segments) >= 2 else None,
            'wordLevel': len(segments) >= 2,
            'background': backgrounds if backgrounds else None,
            'agent': _attr(p, 'agent') or '',
            'gap': 0,
        })

    # 演唱者映射：按首次出现排序；只有多个 agent 才启用对唱站位
    agent_ids = []
    for line in lines:
        if line['agent'] and line['agent'] not in agent_ids:
            agent_ids.append(line['agent'])
    duet = len(agent_ids) > 1
    for line in lines:
        agent = line.pop('agent', '')
        idx = agent_ids.index(agent) if agent in agent_ids else 0
        line['agentIndex'] = 1 if (duet and idx > 0) else 0

    # 背景人声：保留逐字 segments 供前端派生 charSegments；无逐字片段时只保留时间与文本
    for line in lines:
        if not line.get('background'):
            continue
        mapped = []
        for bg in line['background']:
            segs = bg.get('segments') or []
            if len(segs) >= 2:
                mapped.append({'time': bg.get('time'), 'end': bg.get('end'), 'text': bg['text'], 'segments': segs})
            else:
                mapped.append({'time': bg.get('time'), 'end': bg.get('end'), 'text': bg['text']})
        line['background'] = mapped

    lines.sort(key=lambda l: l['time'])
    return _compute_ttml_gaps(lines)


# ==================== 统一入口 ====================


def parse_lyrics(text):
    if not text or not isinstance(text, str):
        return []
    head = text.lstrip()[:200].lower()
    if head.startswith('<tt') or head.startswith('<?xml'):
        return parse_ttml(text)
    return parse_lrc(text)


# 嵌入时忽略纯制作信息行（保留给 UI 展示，但不占向量 512 字符预算）
_CREDIT_LINE_RE = re.compile(
    r'^\s*(作词|作曲|编曲|词|曲|混音|母带|制作人|监制|演唱|原唱|词曲|'
    r'lyricist|lyrics|composer|arranger|producer|mixed|mastered|vocal|vocals|written by)\s*[:：]',
    re.I
)


def extract_original_lyrics(text, skip_credits=True):
    """提取干净原文歌词文本（去标签、时间戳、翻译、背景人声），用于文本向量。"""
    lines = parse_lyrics(text)
    out = []
    for line in lines:
        original = (line.get('original') or '').strip()
        if not original:
            continue
        if skip_credits and _CREDIT_LINE_RE.match(original):
            continue
        out.append(original)
    return '\n'.join(out)
