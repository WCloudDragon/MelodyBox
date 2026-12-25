"""
MelodyBox 歌词路由

在线逐字歌词（TTML）：按单曲元数据按需查询，带本地缓存。
运行时绝不读取内嵌歌词参与匹配。
"""
from flask import Blueprint, request, jsonify, current_app

from services.ttml import resolve_ttml, cache_stats, clear_cache
from services.lyrics_parser import parse_lyrics

lyrics_bp = Blueprint('lyrics', __name__, url_prefix='/api/lyrics')


@lyrics_bp.before_request
def handle_preflight():
    if request.method == 'OPTIONS':
        return '', 200


def _get_db():
    return current_app.get_db()


@lyrics_bp.route('/ttml')
def get_ttml():
    """按 title / artist / album / duration 查询单曲在线逐字歌词（TTML）"""
    title = (request.args.get('title') or '').strip()
    artist = (request.args.get('artist') or '').strip()
    album = (request.args.get('album') or '').strip()
    try:
        duration = float(request.args.get('duration') or 0)
    except (TypeError, ValueError):
        duration = 0

    db = _get_db()
    try:
        result = resolve_ttml(db, title, artist, album, duration)
    except Exception as e:
        result = {'hit': False, 'reason': 'error: %s' % str(e)[:80]}
    finally:
        try:
            db.close()
        except Exception:
            pass
    return jsonify(result)


@lyrics_bp.route('/parse', methods=['POST'])
def parse_lyrics_text():
    """
    仅解析前端持有的内嵌歌词文本（不查库、不触发在线匹配）。
    说明：前端切歌时把 currentTrack.lyrics 直接发回本地后端解析，
    避免每次切歌都走数据库查询（实测可省去约 80ms）。
    """
    data = request.get_json(silent=True) or {}
    text = data.get('text')
    if not isinstance(text, str):
        text = ''
    lines = parse_lyrics(text) if text.strip() else []
    return jsonify({
        'source': 'embedded' if lines else '',
        'raw': text,
        'lines': lines,
    })


@lyrics_bp.route('/parsed')
def get_parsed_lyrics():
    """
    统一歌词解析接口（后端唯一解析实现，供前端全屏播放页 / 桌面歌词窗消费）。

    参数：
      song_id / path（定位本地歌曲，读取内嵌歌词；缺失时可按 title+artist 回查）
      title / artist / album / duration（在线 TTML 匹配元数据）
      order：歌词来源优先级，默认 embedded,ttml
      online：是否允许在线逐字歌词（1/0）
    返回：{ source: 'embedded' | 'ttml' | '', raw, lines }
    """
    song_id = request.args.get('song_id', type=int)
    path = (request.args.get('path') or '').strip()
    title = (request.args.get('title') or '').strip()
    artist = (request.args.get('artist') or '').strip()
    album = (request.args.get('album') or '').strip()
    try:
        duration = float(request.args.get('duration') or 0)
    except (TypeError, ValueError):
        duration = 0
    order_raw = request.args.get('order') or 'embedded,ttml'
    order = [x.strip() for x in order_raw.split(',') if x.strip()] or ['embedded', 'ttml']
    online = str(request.args.get('online', '1')).lower() not in ('0', 'false')
    # 显式来源模式（供前端渐进式取歌词）：
    #   embedded = 只查本地内嵌歌词，绝不触发在线匹配
    #   ttml     = 只查在线 TTML，不读内嵌歌词
    #   留空     = 兼容旧的串行 order 行为
    source_mode = (request.args.get('source') or '').strip().lower()
    if source_mode == 'embedded':
        order = ['embedded']
    elif source_mode == 'ttml':
        order = ['ttml']

    db = _get_db()
    try:
        embedded = ''
        cursor = db.cursor()
        row = None
        if song_id:
            cursor.execute(
                'SELECT lyrics, title, artist, album, duration FROM songs WHERE id = ?',
                (song_id,)
            )
            row = cursor.fetchone()
        if row is None and path:
            cursor.execute(
                'SELECT lyrics, title, artist, album, duration FROM songs WHERE file_path = ?',
                (path,)
            )
            row = cursor.fetchone()
        if row is None and title:
            if artist:
                cursor.execute(
                    'SELECT lyrics, title, artist, album, duration FROM songs '
                    'WHERE title = ? AND artist = ? LIMIT 1',
                    (title, artist)
                )
            else:
                cursor.execute(
                    'SELECT lyrics, title, artist, album, duration FROM songs WHERE title = ? LIMIT 1',
                    (title,)
                )
            row = cursor.fetchone()
        if row is not None:
            embedded = row['lyrics'] or ''
            title = title or (row['title'] or '')
            artist = artist or (row['artist'] or '')
            album = album or (row['album'] or '')
            if duration <= 0:
                duration = float(row['duration'] or 0)
        cursor.close()

        source = ''
        raw = ''
        for item in order:
            if item == 'embedded' and embedded:
                source = 'embedded'
                raw = embedded
                break
            if item == 'ttml' and online and title:
                try:
                    result = resolve_ttml(db, title, artist, album, duration)
                except Exception:
                    result = {}
                ttml = result.get('ttml') if isinstance(result, dict) else ''
                if isinstance(result, dict) and result.get('hit') and ttml:
                    source = 'ttml'
                    raw = ttml
                    break

        lines = parse_lyrics(raw) if raw else []
        return jsonify({'source': source, 'raw': raw, 'lines': lines})
    except Exception as e:
        return jsonify({'source': '', 'raw': '', 'lines': [], 'error': str(e)[:200]})
    finally:
        try:
            db.close()
        except Exception:
            pass


@lyrics_bp.route('/cache/stats')
def get_cache_stats():
    """在线歌词缓存统计（设置页展示）"""
    db = _get_db()
    try:
        stats = cache_stats(db)
    except Exception as e:
        stats = {'entries': 0, 'matches': 0, 'hits': 0, 'misses': 0, 'bytes': 0, 'error': str(e)}
    finally:
        try:
            db.close()
        except Exception:
            pass
    return jsonify(stats)


@lyrics_bp.route('/cache', methods=['DELETE'])
def delete_cache():
    """清除在线歌词缓存（TTML 正文与匹配结果）"""
    db = _get_db()
    try:
        removed = clear_cache(db)
    except Exception as e:
        return jsonify({'error': str(e)}), 500
    finally:
        try:
            db.close()
        except Exception:
            pass
    return jsonify({'ok': True, **removed})
