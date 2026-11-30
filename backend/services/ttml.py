"""
MelodyBox 在线逐字歌词（TTML）服务

约束：
- 只使用 title / artist / album / duration 元数据匹配，绝不读取内嵌歌词文本；
- 不做全库扫描，按需查询单曲；
- 仅用标准库 urllib，与 routes/weather.py 保持一致，不新增第三方依赖。
"""
import json
import re
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
from difflib import SequenceMatcher

AMLL_BASE = 'https://api.amll.dev'
_UA = {'User-Agent': 'Mozilla/5.0 MelodyBox'}

# 标点/空白归一化：只保留数字、拉丁字母、中日韩与假名/谚文
_PUNCT = re.compile(r'[^0-9a-z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+')
_BRACKET = re.compile(r'[\(（\[【].*?[\)）\]】]')
_SUFFIX = re.compile(
    r'\s*[-–—]\s*(live|remix|ver\.?|version|feat\.?.*|inst\.?|instrumental|edit|acoustic|demo)\s*$',
    re.I
)
# 组合艺人分隔符：用于把 "A/B/C" 拆成单个艺人分别查询与打分
_ARTIST_SEP = re.compile(r'\s*(?:[/／、,，;；&＆×]|\bfeat\.?\b|\bft\.?\b|\bwith\b|\bvs\.?\b)\s*', re.I)

# 缓存有效期：命中 30 天、未命中 7 天；TTML 正文永久保留
_POS_TTL = 30 * 24 * 3600
_NEG_TTL = 7 * 24 * 3600

# 匹配规则版本：规则变更时 +1，旧版本的匹配缓存自动失效（无需清库）
_MATCHER_VERSION = 2

# 时长查询的进程内缓存（避免同一候选反复请求）
_dur_cache = {'apple': {}, 'ncm': {}}
_dur_locks = {'apple': threading.Lock(), 'ncm': threading.Lock()}
_ncm_last = [0.0]

# 同一个 song_key 的并发请求只允许一个真正发起网络匹配
_inflight = {}
_inflight_lock = threading.Lock()


# ==================== 文本归一化与相似度 ====================

def _norm(s):
    return _PUNCT.sub('', unicodedata.normalize('NFKC', str(s or '')).lower())


def _base_title(s):
    t = _BRACKET.sub(' ', str(s or ''))
    t = _SUFFIX.sub('', t)
    t = re.sub(r'\s+(feat\.?|ft\.?)\s+.*$', '', t, flags=re.I)
    return t.strip() or str(s or '')


def _sim(a, b):
    a, b = _norm(a), _norm(b)
    if not a or not b:
        return 0.0
    return 1.0 if a == b else SequenceMatcher(None, a, b).ratio()


def _names(item, key):
    """musicNames / artistNames / albumNames 可能是数组，取全部元素"""
    v = item.get(key) or item.get(key.rstrip('s')) or []
    return v if isinstance(v, list) else [v]


def _split_artists(s):
    """组合艺人拆分：'A/B/C'、'A feat. B' → ['A', 'B', 'C']"""
    parts = [p.strip() for p in _ARTIST_SEP.split(str(s or '')) if p and p.strip()]
    out = []
    for p in parts:
        if p not in out:
            out.append(p)
    return out or [str(s or '')]


def _title_sim(title, cand_names):
    best = 0.0
    nt, bt = _norm(title), _norm(_base_title(title))
    for c in cand_names:
        nc = _norm(c)
        if not nc:
            continue
        s = max(_sim(title, c), 0.98 * _sim(_base_title(title), _base_title(c)))
        # 包含关系：一方完整出现在另一方中，且长度不过分悬殊
        if nt and (nt in nc or nc in nt) and min(len(nt), len(nc)) / max(len(nt), len(nc)) >= 0.4:
            s = max(s, 0.94)
        if bt and (bt in nc or nc in bt) and min(len(bt), len(nc)) / max(len(bt), len(nc)) >= 0.4:
            s = max(s, 0.92)
        best = max(best, s)
    return best


def _artist_sim(artist, cand_names):
    """
    双方都先拆分组合艺人，再取最佳配对。
    包含关系加长度比保护（≥0.5），避免 Lyn / Lynyrd Skynyrd 这类短名误命中。
    """
    best = 0.0
    for local in _split_artists(artist):
        nl = _norm(local)
        if not nl:
            continue
        for cand in cand_names:
            for part in _split_artists(cand):
                nc = _norm(part)
                if not nc:
                    continue
                if nl == nc:
                    s = 1.0
                else:
                    s = SequenceMatcher(None, nl, nc).ratio()
                    if (nl in nc or nc in nl) and min(len(nl), len(nc)) / max(len(nl), len(nc)) >= 0.5:
                        s = max(s, 0.95)
                best = max(best, s)
    return best


def _album_sim(album, cand_names):
    if not album:
        return 0.5
    return max((_sim(album, x) for x in cand_names), default=0.5)


# ==================== HTTP ====================

def _http_json(url, tries=3, base_sleep=0.8):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=_UA)
            raw = urllib.request.urlopen(req, timeout=20).read()
            return json.loads(raw.decode('utf-8'))
        except Exception:
            if i == tries - 1:
                return None
            time.sleep(base_sleep * (i + 1))
    return None


def _search(music, artist):
    q = urllib.parse.urlencode({'musicName': music, 'artistName': artist, 'pageSize': 50})
    d = _http_json(f'{AMLL_BASE}/v1/lyrics/search?{q}')
    if not isinstance(d, dict):
        return None
    data = d.get('data') or d
    if not isinstance(data, dict):
        return None
    items = data.get('items')
    return items if isinstance(items, list) else []


def _fetch_ttml(entry_id):
    q = urllib.parse.urlencode({'id': entry_id})
    d = _http_json(f'{AMLL_BASE}/v1/lyrics/get?{q}')
    if not isinstance(d, dict):
        return None
    data = d.get('data') or {}
    ttml = data.get('lyrics') if isinstance(data, dict) else None
    if not ttml:
        ttml = d.get('lyrics')
    return ttml if isinstance(ttml, str) and ttml.strip() else None


def _apple_duration(aid):
    aid = str(aid)
    with _dur_locks['apple']:
        if aid in _dur_cache['apple']:
            return _dur_cache['apple'][aid]
    v = None
    for cc in ('cn', 'us'):
        d = _http_json(f'https://itunes.apple.com/lookup?id={aid}&country={cc}', tries=2)
        if isinstance(d, dict) and d.get('resultCount'):
            ms = (d.get('results') or [{}])[0].get('trackTimeMillis')
            if ms:
                v = ms / 1000.0
                break
    with _dur_locks['apple']:
        _dur_cache['apple'][aid] = v
    return v


def _ncm_duration(nid):
    nid = str(nid)
    with _dur_locks['ncm']:
        if nid in _dur_cache['ncm']:
            return _dur_cache['ncm'][nid]
        # 网易云接口有频率限制，串行化并留出间隔
        wait = 0.35 - (time.time() - _ncm_last[0])
        if wait > 0:
            time.sleep(wait)
        d = _http_json(f'https://music.163.com/api/song/detail?ids=[{nid}]', tries=2)
        _ncm_last[0] = time.time()
        v = None
        if isinstance(d, dict) and d.get('songs'):
            v = (d['songs'][0].get('duration') or 0) / 1000.0 or None
        _dur_cache['ncm'][nid] = v
        return v


def _entry_duration(item):
    """候选自带的音乐平台 ID → 真实音频时长（TTML 自带的 duration 是歌词跨度，不可用）"""
    for aid in _names(item, 'appleMusicIds'):
        v = _apple_duration(aid)
        if v:
            return v
    for nid in _names(item, 'ncmMusicIds'):
        v = _ncm_duration(nid)
        if v:
            return v
    return None


# ==================== 匹配 ====================

def _score_item(item, title, artist, album):
    ts = _title_sim(title, _names(item, 'musicNames'))
    a_s = _artist_sim(artist, _names(item, 'artistNames'))
    al_s = _album_sim(album, _names(item, 'albumNames'))
    score = 0.6 * ts + 0.3 * a_s + 0.1 * al_s
    # 艺人与专辑都高度吻合时，允许放宽标题门槛（补回标题带版本后缀等差异的曲目）
    if a_s >= 0.95 and al_s >= 0.95:
        nt = _norm(title)
        for c in _names(item, 'musicNames'):
            nc = _norm(c)
            if nt and nc and (nt in nc or nc in nt):
                ts = max(ts, 0.95)
                break
        score = 0.6 * ts + 0.3 * a_s + 0.1 * al_s
    return ts, a_s, al_s, score


def _gate_ok(cand, artist_thr=0.80):
    _score, ts, a_s, al_s = cand[0], cand[1], cand[2], cand[3]
    if a_s < artist_thr:
        return False
    thr = 0.50 if (a_s >= 0.95 and al_s >= 0.95) else 0.90
    return ts >= thr


def _evaluate_candidates(items, title, artist, album, duration, artist_thr=0.80):
    """对候选列表打分并做门槛/时长校验，返回 (best, reason, score)。"""
    cands = []
    for it in items:
        if not isinstance(it, dict):
            continue
        ts, a_s, al_s, sc = _score_item(it, title, artist, album)
        cands.append((sc, ts, a_s, al_s, it))
    cands.sort(key=lambda x: -x[0])

    gate = [c for c in cands if _gate_ok(c, artist_thr)]
    if not gate:
        return None, ('gate' if cands else 'no_result'), (cands[0][0] if cands else 0.0)

    # 只在分数最高的几个候选里做时长校验，避免误选别家版本
    passed = []
    top = gate[0][0]
    for sc, ts, a_s, al_s, it in gate[:4]:
        if top - sc > 0.06:
            continue
        ed = _entry_duration(it)
        diff = abs(ed - duration) if (ed and duration) else None
        passed.append({
            'sc': sc, 'it': it, 'diff': diff,
            'ok': diff is not None and diff <= 3.0,
        })

    good = [p for p in passed if p['ok']]
    if good:
        # 同分取 TTML 行数多者：优先取候选顺序中的第一首（与已验证脚本一致）
        return good[0], 'ok', good[0]['sc']

    if passed:
        p = passed[0]
        return None, ('dur' if p['diff'] is not None else 'dur_unknown'), p['sc']
    return None, 'dur_unknown', gate[0][0]


def _match_entry(title, artist, album, duration):
    """
    分阶段匹配（命中即停）：
      1. 整串艺人查询
      2. 组合艺人拆分查询（最长 2 个子艺人）
      3. 标题单查（无艺人约束，艺人门槛提高到 0.90）
      4. 基础标题回退
    返回 (entry_id, reason, score)。entry_id 为 None 表示未命中。
    """
    items = []
    seen = set()

    def add(new_items):
        if not new_items:
            return False
        added = False
        for it in new_items:
            if not isinstance(it, dict):
                continue
            iid = it.get('id')
            if iid is not None:
                if iid in seen:
                    continue
                seen.add(iid)
            items.append(it)
            added = True
        return added

    def done(best):
        entry_id = best['it'].get('id')
        if not entry_id:
            return None, 'no_entry_id', best['sc']
        return str(entry_id), 'ok', best['sc']

    # 1) 整串艺人
    first = _search(title, artist)
    if first is None:
        return None, 'api_error', 0.0
    add(first)
    best, reason, score = _evaluate_candidates(items, title, artist, album, duration)
    if best:
        return done(best)

    # 2) 组合艺人拆分：取归一化后最长的两个子艺人，分别查询
    tokens = _split_artists(artist)
    if len(tokens) > 1:
        picked = sorted(tokens, key=lambda x: -len(_norm(x)))[:2]
        changed = False
        for token in picked:
            changed = add(_search(title, token)) or changed
        if changed:
            best, reason, score = _evaluate_candidates(items, title, artist, album, duration)
            if best:
                return done(best)

    # 3) 标题单查：没有艺人约束，艺人门槛提高到 0.90 防误配
    if add(_search(title, '')):
        best, reason, score = _evaluate_candidates(
            items, title, artist, album, duration, artist_thr=0.90
        )
        if best:
            return done(best)

    # 4) 基础标题回退（去括号/版本后缀）
    alt = _base_title(title)
    if _norm(alt) != _norm(title):
        changed = add(_search(alt, artist))
        changed = add(_search(alt, '')) or changed
        if changed:
            best, reason, score = _evaluate_candidates(
                items, title, artist, album, duration, artist_thr=0.90
            )
            if best:
                return done(best)

    return None, reason, score


# ==================== 缓存 ====================

def song_key(title, artist, duration):
    """歌曲缓存键：仅由元数据构成，不依赖内嵌歌词"""
    try:
        d = int(round(float(duration or 0)))
    except (TypeError, ValueError):
        d = 0
    return '|'.join(('v%d' % _MATCHER_VERSION, _norm(title), _norm(artist), str(d)))


def _read_match(db, key):
    cur = db.cursor()
    try:
        cur.execute(
            'SELECT m.entry_id, m.status, m.score, m.checked_at, e.ttml, e.line_count '
            'FROM ttml_match m LEFT JOIN ttml_entry e ON e.entry_id = m.entry_id '
            'WHERE m.song_key = ?',
            (key,)
        )
        row = cur.fetchone()
        return row
    except Exception:
        return None
    finally:
        cur.close()


def _upsert_match(db, key, entry_id, status, score):
    cur = db.cursor()
    try:
        cur.execute(
            'INSERT OR REPLACE INTO ttml_match (song_key, entry_id, status, score, checked_at) '
            'VALUES (?, ?, ?, ?, ?)',
            (key, entry_id, status, float(score or 0), time.time())
        )
        db.commit()
    finally:
        cur.close()


def _upsert_entry(db, entry_id, ttml, line_count):
    cur = db.cursor()
    try:
        cur.execute(
            'INSERT OR REPLACE INTO ttml_entry (entry_id, ttml, line_count, fetched_at) '
            'VALUES (?, ?, ?, ?)',
            (entry_id, ttml, int(line_count), time.time())
        )
        db.commit()
    finally:
        cur.close()


def _count_lines(ttml):
    return len(re.findall(r'<p\b', ttml or ''))


def _hit_payload(entry_id, ttml, line_count, score, cached):
    return {
        'hit': True,
        'entryId': entry_id,
        'ttml': ttml,
        'lineCount': int(line_count or 0),
        'score': round(float(score or 0), 3),
        'cached': bool(cached),
    }


def resolve_ttml(db, title, artist, album='', duration=0):
    """
    按元数据解析一首歌的在线逐字歌词。

    返回 dict：命中 {hit, entryId, ttml, lineCount, score, cached}；
    未命中 {hit: False, reason}。
    """
    title = (title or '').strip()
    artist = (artist or '').strip()
    album = (album or '').strip()
    if not title or not artist:
        return {'hit': False, 'reason': 'no_meta'}

    key = song_key(title, artist, duration)
    row = _read_match(db, key)
    if row:
        age = time.time() - (row['checked_at'] or 0)
        if row['status'] == 'hit' and row['ttml'] and age < _POS_TTL:
            return _hit_payload(row['entry_id'], row['ttml'], row['line_count'], row['score'], True)
        if row['status'] == 'miss' and age < _NEG_TTL:
            return {'hit': False, 'reason': 'cached_miss', 'cached': True}

    # 同一首歌并发去重：非首个请求等待首个请求完成后再读缓存
    with _inflight_lock:
        ev = _inflight.get(key)
        if ev is None:
            ev = threading.Event()
            _inflight[key] = ev
            owner = True
        else:
            owner = False

    if not owner:
        ev.wait(timeout=60)
        row = _read_match(db, key)
        if row:
            if row['status'] == 'hit' and row['ttml']:
                return _hit_payload(row['entry_id'], row['ttml'], row['line_count'], row['score'], True)
            if row['status'] == 'miss':
                return {'hit': False, 'reason': 'cached_miss', 'cached': True}
        # 上游超时等异常：退化为未命中，不阻塞播放
        return {'hit': False, 'reason': 'pending'}

    try:
        entry_id, reason, score = _match_entry(title, artist, album, duration)
        if entry_id:
            ttml = _fetch_ttml(entry_id)
            if not ttml:
                _upsert_match(db, key, entry_id, 'miss', score)
                return {'hit': False, 'reason': 'fetch_failed'}
            line_count = _count_lines(ttml)
            _upsert_entry(db, entry_id, ttml, line_count)
            _upsert_match(db, key, entry_id, 'hit', score)
            return _hit_payload(entry_id, ttml, line_count, score, False)
        _upsert_match(db, key, None, 'miss', score)
        return {'hit': False, 'reason': reason}
    except Exception as e:
        return {'hit': False, 'reason': 'error: %s' % str(e)[:80]}
    finally:
        with _inflight_lock:
            _inflight.pop(key, None)
        ev.set()


def cache_stats(db):
    cur = db.cursor()
    stats = {'entries': 0, 'matches': 0, 'hits': 0, 'misses': 0, 'bytes': 0}
    try:
        cur.execute('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(COALESCE(ttml, \'\'))), 0) AS b FROM ttml_entry')
        row = cur.fetchone()
        stats['entries'] = int(row['n'] or 0)
        stats['bytes'] = int(row['b'] or 0)
        cur.execute('SELECT COUNT(*) AS n FROM ttml_match')
        stats['matches'] = int(cur.fetchone()['n'] or 0)
        cur.execute("SELECT COUNT(*) AS n FROM ttml_match WHERE status = 'hit'")
        stats['hits'] = int(cur.fetchone()['n'] or 0)
        cur.execute("SELECT COUNT(*) AS n FROM ttml_match WHERE status = 'miss'")
        stats['misses'] = int(cur.fetchone()['n'] or 0)
    except Exception:
        pass
    finally:
        cur.close()
    return stats


def clear_cache(db):
    cur = db.cursor()
    removed = {'entries': 0, 'matches': 0}
    try:
        cur.execute('SELECT COUNT(*) AS n FROM ttml_entry')
        removed['entries'] = int(cur.fetchone()['n'] or 0)
        cur.execute('SELECT COUNT(*) AS n FROM ttml_match')
        removed['matches'] = int(cur.fetchone()['n'] or 0)
        cur.execute('DELETE FROM ttml_entry')
        cur.execute('DELETE FROM ttml_match')
        db.commit()
    finally:
        cur.close()
    return removed
