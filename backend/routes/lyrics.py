"""
MelodyBox 歌词路由

在线逐字歌词（TTML）：按单曲元数据按需查询，带本地缓存。
运行时绝不读取内嵌歌词参与匹配。
"""
from flask import Blueprint, request, jsonify, current_app

from services.ttml import resolve_ttml, cache_stats, clear_cache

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
