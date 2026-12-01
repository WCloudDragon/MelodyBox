"""
MelodyBox 节拍分析路由

按需分析当前曲 / 预取下一首，结果缓存到 song_beat。
不做全库扫描，不阻塞播放请求。
"""
import os
import time

from flask import Blueprint, request, jsonify, current_app

from services import beat as beat_service

analysis_bp = Blueprint('analysis', __name__, url_prefix='/api/analysis')


@analysis_bp.before_request
def handle_preflight():
    if request.method == 'OPTIONS':
        return '', 200


def _get_db():
    return current_app.get_db()


def _song_source(db, song_id):
    cur = db.cursor()
    try:
        cur.execute('SELECT id, file_path, file_mtime FROM songs WHERE id = ?', (int(song_id),))
        row = cur.fetchone()
        if not row:
            return None
        file_path = row['file_path'] or ''
        file_mtime = float(row['file_mtime'] or 0)
        if file_path and os.path.isfile(file_path):
            try:
                file_mtime = file_mtime or os.path.getmtime(file_path)
            except OSError:
                pass
        return {'file_path': file_path, 'file_mtime': file_mtime}
    except Exception:
        return None
    finally:
        cur.close()


def _resolve(db, song_id, force=False):
    """返回 (payload, http_status)。force 用于单曲查询：不受播放侧同步集合限制。"""
    src = _song_source(db, song_id)
    if not src or not src['file_path']:
        return {'status': 'unavailable', 'reason': 'no_file'}, 200

    cached = beat_service.get_cached(db, song_id, src['file_mtime'])
    if cached:
        return cached, 200

    job = beat_service.job_status(song_id)
    if job.get('status') in ('queued', 'running'):
        return job, 202
    if job.get('status') == 'error':
        # 失败后 60 秒内直接返回错误；超过后允许重新分析（临时占用/读失败可自愈）
        if time.time() - float(job.get('finishedAt') or 0) < 60:
            return {'status': 'error', 'error': job.get('error', '')}, 200

    beat_service.enqueue(
        current_app.config['DB_PATH'], song_id, src['file_path'], src['file_mtime'], force=force
    )
    return {'status': 'queued'}, 202


@analysis_bp.route('/beat/<int:song_id>')
def get_beat(song_id):
    db = _get_db()
    try:
        payload, status = _resolve(db, song_id, force=True)
    finally:
        try:
            db.close()
        except Exception:
            pass
    return jsonify(payload), status


@analysis_bp.route('/beat/prefetch', methods=['POST', 'OPTIONS'])
def prefetch_beats():
    """同步「当前曲 + 下一首」分析集合：集合外的排队任务会被丢弃。"""
    data = request.get_json(silent=True) or {}
    ids = data.get('songIds')
    if not isinstance(ids, list):
        ids = [data.get('songId')] if data.get('songId') is not None else []
    ids = [int(x) for x in ids if str(x).isdigit()][:4]

    # 先收敛分析队列：空数组表示没有下一首，取消所有排队分析
    beat_service.set_active(ids)

    db = _get_db()
    result = []
    try:
        for song_id in ids:
            payload, status = _resolve(db, song_id)
            result.append({'songId': song_id, 'httpStatus': status, **payload})
    finally:
        try:
            db.close()
        except Exception:
            pass
    return jsonify({'items': result}), 200


@analysis_bp.route('/cache/stats')
def get_cache_stats():
    db = _get_db()
    try:
        stats = beat_service.cache_stats(db)
    except Exception as e:
        stats = {'songs': 0, 'bytes': 0, 'error': str(e)}
    finally:
        try:
            db.close()
        except Exception:
            pass
    return jsonify(stats)


@analysis_bp.route('/cache', methods=['DELETE'])
def delete_cache():
    db = _get_db()
    try:
        removed = beat_service.clear_cache(db)
    except Exception as e:
        return jsonify({'error': str(e)}), 500
    finally:
        try:
            db.close()
        except Exception:
            pass
    return jsonify({'ok': True, **removed})
