"""
MelodyBox 节拍分析服务

约束：
- 只在播放/预取时按需分析，不进入扫描流程、不做全库预热；
- 单 worker 串行分析，避免与播放抢 CPU；
- 分析结果按 song_id 缓存，文件 mtime 或算法版本变化时自动失效；
- librosa 延迟导入，避免拖慢应用启动。
"""
import json
import os
import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor

ANALYZER_VERSION = 2
_SAMPLE_RATE = 22050
_HOP = 512
_ENERGY_HOP = _SAMPLE_RATE // 2  # 0.5s 粒度

# 单 worker：同一时间只分析一首，避免多核占满导致播放卡顿
_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='beat-analysis')
_jobs = {}
_jobs_lock = threading.Lock()

# 当前播放歌曲 + 下一首（前端每次同步覆盖）。
# 未在集合内的排队任务出队后直接丢弃，避免快速切歌造成分析积压。
_active_ids = set()
_active_initialized = False


def set_active(song_ids):
    """同步「当前曲 + 下一首」分析集合；空集合表示没有下一首，取消所有排队任务。"""
    global _active_initialized
    ids = {int(x) for x in (song_ids or []) if str(x).isdigit()}
    with _jobs_lock:
        _active_ids.clear()
        _active_ids.update(ids)
        _active_initialized = True



# ==================== 缓存读写 ====================

def _row_to_payload(row, cached):
    try:
        beats = json.loads(row['beats'] or '[]')
    except Exception:
        beats = []
    try:
        downbeats = json.loads(row['downbeats'] or '[]')
    except Exception:
        downbeats = []
    try:
        energy = json.loads(row['energy'] or '[]')
    except Exception:
        energy = []
    return {
        'songId': int(row['song_id']),
        'bpm': round(float(row['bpm'] or 0), 2),
        'beats': beats,
        'downbeats': downbeats,
        'energy': energy,
        'energyHop': float(row['energy_hop'] or 0.5),
        'introSilence': round(float(row['intro_silence'] or 0), 2),
        'outroSilence': round(float(row['outro_silence'] or 0), 2),
        'confidence': round(float(row['confidence'] or 0), 3),
        'analyzerVersion': int(row['analyzer_version'] or 0),
        'analyzedAt': float(row['analyzed_at'] or 0),
        'cached': bool(cached),
        'status': 'ready',
    }


def get_cached(db, song_id, file_mtime):
    """读取有效缓存；版本或文件 mtime 不匹配时返回 None"""
    cur = db.cursor()
    try:
        cur.execute('SELECT * FROM song_beat WHERE song_id = ?', (int(song_id),))
        row = cur.fetchone()
        if not row:
            return None
        if int(row['analyzer_version'] or 0) != ANALYZER_VERSION:
            return None
        cached_mtime = float(row['file_mtime'] or 0)
        if file_mtime and cached_mtime and abs(cached_mtime - float(file_mtime)) > 1e-3:
            return None
        return _row_to_payload(row, True)
    except Exception:
        return None
    finally:
        cur.close()


def _upsert(db_path, song_id, file_mtime, result):
    conn = sqlite3.connect(db_path, timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        cur = conn.cursor()
        cur.execute(
            '''INSERT OR REPLACE INTO song_beat
               (song_id, bpm, beats, downbeats, energy, energy_hop,
                intro_silence, outro_silence, confidence, analyzer_version,
                file_mtime, analyzed_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
            (
                int(song_id),
                float(result.get('bpm') or 0),
                json.dumps(result.get('beats') or []),
                json.dumps(result.get('downbeats') or []),
                json.dumps(result.get('energy') or []),
                float(result.get('energyHop') or 0.5),
                float(result.get('introSilence') or 0),
                float(result.get('outroSilence') or 0),
                float(result.get('confidence') or 0),
                ANALYZER_VERSION,
                float(file_mtime or 0),
                time.time(),
            )
        )
        conn.commit()
    finally:
        conn.close()


def cache_stats(db):
    stats = {'songs': 0, 'bytes': 0}
    cur = db.cursor()
    try:
        cur.execute(
            "SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(COALESCE(beats, '')) + "
            "LENGTH(COALESCE(downbeats, '')) + LENGTH(COALESCE(energy, ''))), 0) AS b "
            "FROM song_beat"
        )
        row = cur.fetchone()
        stats['songs'] = int(row['n'] or 0)
        stats['bytes'] = int(row['b'] or 0)
    except Exception:
        pass
    finally:
        cur.close()
    return stats


def clear_cache(db):
    cur = db.cursor()
    removed = 0
    try:
        cur.execute('SELECT COUNT(*) AS n FROM song_beat')
        removed = int(cur.fetchone()['n'] or 0)
        cur.execute('DELETE FROM song_beat')
        db.commit()
    finally:
        cur.close()
    with _jobs_lock:
        _jobs.clear()
    return {'songs': removed}


# ==================== 分析算法 ====================

def _silence_bounds(energy, threshold=0.05, min_run=3, hop=0.5):
    """
    估计首尾静音时长。
    只有连续 min_run 帧（默认 1.5 秒）都低于阈值，才认为进入静音区，
    避免渐弱尾声里的单个噪声帧或短促气口被误判。
    """
    n = len(energy)
    if n == 0:
        return 0.0, 0.0

    intro_idx = None
    run = 0
    for i, v in enumerate(energy):
        if v >= threshold:
            run += 1
            if run >= min_run:
                intro_idx = i - min_run + 1
                break
        else:
            run = 0

    outro_last = None
    run = 0
    for i in range(n - 1, -1, -1):
        if energy[i] >= threshold:
            run += 1
            if run >= min_run:
                outro_last = i + min_run - 1
                break
        else:
            run = 0

    if intro_idx is None:
        intro_idx = n
    if outro_last is None:
        outro_last = -1

    intro = intro_idx * hop
    outro = (n - 1 - outro_last) * hop if outro_last >= 0 else n * hop
    return round(intro, 2), round(outro, 2)


def analyze_file(path):
    """分析单个音频文件，返回节拍/小节/能量数据。"""
    import librosa
    import numpy as np

    y, sr = librosa.load(path, sr=_SAMPLE_RATE, mono=True)
    if y is None or len(y) == 0:
        raise ValueError('empty audio')

    duration = float(len(y)) / float(sr)
    onset_env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=_HOP)
    tempo, beat_frames = librosa.beat.beat_track(
        onset_envelope=onset_env, sr=sr, hop_length=_HOP, units='frames'
    )
    tempo_arr = np.atleast_1d(tempo).astype(float)
    bpm = float(tempo_arr[0]) if tempo_arr.size else 0.0

    beat_frames = np.asarray(beat_frames, dtype=int)
    beat_times = librosa.frames_to_time(beat_frames, sr=sr, hop_length=_HOP)
    beat_times = [round(float(t), 3) for t in beat_times]

    # 节拍置信度：间隔规律性 + 拍点处的 onset 强度
    confidence = 0.0
    if len(beat_times) >= 4:
        intervals = np.diff(np.asarray(beat_times, dtype=float))
        mean_i = float(np.mean(intervals)) if intervals.size else 0.0
        std_i = float(np.std(intervals)) if intervals.size else 0.0
        regularity = 0.0 if mean_i <= 0 else max(0.0, 1.0 - min(1.0, std_i / mean_i))
        peak = float(np.max(onset_env)) if onset_env.size else 0.0
        strength = 0.0
        if peak > 0 and beat_frames.size:
            vals = onset_env[np.clip(beat_frames, 0, len(onset_env) - 1)]
            strength = float(np.mean(vals)) / peak
        confidence = max(0.0, min(1.0, 0.65 * regularity + 0.35 * min(1.0, strength * 2.0)))

    # downbeat：4/4 假设下，选择让强拍总能量最大的相位
    downbeats = []
    if len(beat_times) >= 8:
        vals = onset_env[np.clip(beat_frames, 0, len(onset_env) - 1)].astype(float)
        best_phase, best_score = 0, -1.0
        for phase in range(4):
            part = vals[phase::4]
            if part.size == 0:
                continue
            score = float(np.mean(part))
            if score > best_score:
                best_phase, best_score = phase, score
        downbeats = [beat_times[i] for i in range(best_phase, len(beat_times), 4)]

    # 0.5s 粒度能量包络（归一化）
    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=_ENERGY_HOP)
    energy = np.asarray(rms).flatten().astype(float)
    peak_e = float(np.max(energy)) if energy.size else 0.0
    if peak_e > 0:
        energy = energy / peak_e
    energy = [round(float(v), 3) for v in energy]

    # 首尾静音：要求连续多帧低于阈值，避免单个噪声帧把静音长度打回 0
    intro_silence, outro_silence = _silence_bounds(energy)

    return {
        'bpm': round(bpm, 2),
        'beats': beat_times,
        'downbeats': downbeats,
        'energy': energy,
        'energyHop': 0.5,
        'introSilence': intro_silence,
        'outroSilence': outro_silence,
        'confidence': round(confidence, 3),
        'duration': round(duration, 3),
        'analyzerVersion': ANALYZER_VERSION,
    }


# ==================== 后台任务 ====================

def _run_job(db_path, song_id, file_path, file_mtime, force=False):
    with _jobs_lock:
        # 已不在「当前曲 + 下一首」集合里的排队任务直接丢弃，避免分析积压
        if not force and _active_initialized and song_id not in _active_ids:
            _jobs[song_id] = {'status': 'cancelled', 'finishedAt': time.time()}
            return
        _jobs[song_id] = {'status': 'running', 'startedAt': time.time()}
    try:
        if not file_path or not os.path.isfile(file_path):
            raise FileNotFoundError(file_path)
        result = analyze_file(file_path)
        _upsert(db_path, song_id, file_mtime, result)
        with _jobs_lock:
            _jobs[song_id] = {
                'status': 'done',
                'finishedAt': time.time(),
                'confidence': result.get('confidence', 0),
            }
    except Exception as e:
        with _jobs_lock:
            _jobs[song_id] = {
                'status': 'error',
                'finishedAt': time.time(),
                'error': str(e)[:160],
            }


def enqueue(db_path, song_id, file_path, file_mtime, force=False):
    """提交分析任务；已在队列/运行中的同一首歌直接复用。"""
    song_id = int(song_id)
    with _jobs_lock:
        job = _jobs.get(song_id)
        if job and job.get('status') in ('queued', 'running'):
            return job
        _jobs[song_id] = {'status': 'queued', 'queuedAt': time.time()}
    _executor.submit(_run_job, db_path, song_id, file_path, file_mtime, force)
    return {'status': 'queued'}


def job_status(song_id):
    with _jobs_lock:
        return dict(_jobs.get(int(song_id)) or {'status': 'idle'})
