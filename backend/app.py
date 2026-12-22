from flask import Flask, g, send_from_directory
from flask_cors import CORS
from config.config import Config
import os
import sys

# 国内网络环境自动使用 huggingface 镜像（hf-mirror.com）
# 确保模型下载等组件不受 DNS 污染影响
os.environ.setdefault('HF_ENDPOINT', 'https://hf-mirror.com')
# Windows 下不支持软链接，关闭无关警告
os.environ.setdefault('HF_HUB_DISABLE_SYMLINKS_WARNING', '1')

# 将项目 bin 目录加入 PATH，确保 Python 进程能找到 ffmpeg
# （librosa 加载 mp3 等格式需要 ffmpeg）
def _ensure_ffmpeg_path():
    if getattr(sys, 'frozen', False):
        # PyInstaller 打包：exe 在 flask-dist/，bin 在 ../bin/
        bin_dir = os.path.join(os.path.dirname(sys.executable), '..', 'bin')
    else:
        bin_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'bin')
    if os.path.isdir(bin_dir):
        os.environ['PATH'] = bin_dir + os.pathsep + os.environ.get('PATH', '')
        os.environ.setdefault('AUDIOREAD_FFMPEG_PATH', os.path.join(bin_dir, 'ffmpeg.exe'))

_ensure_ffmpeg_path()

import sqlite3

from config.recommend_config import TEXT_VECTOR_VERSION, AUDIO_VECTOR_VERSION


def _migrate_legacy_vectors(conn, cursor):
    """
    存量迁移：把旧版 songs / cloud_songs 表中 embedding、audio_embedding
    BLOB 一次性复制到 song_vectors 表（幂等，已存在的行跳过）。
    """
    for table, source in (('songs', 'local'), ('cloud_songs', 'cloud')):
        try:
            cursor.execute(
                f'SELECT id, embedding, audio_embedding FROM {table} '
                'WHERE embedding IS NOT NULL OR audio_embedding IS NOT NULL'
            )
        except Exception:
            continue
        for row in cursor.fetchall():
            # init_db 的连接未启用 Row 工厂，按位置取值
            song_id, text_vec, audio_vec = row[0], row[1], row[2]
            cursor.execute(
                '''INSERT OR IGNORE INTO song_vectors
                   (song_id, source, text_vec, audio_vec, text_version, audio_version)
                   VALUES (?, ?, ?, ?, ?, ?)''',
                (
                    song_id,
                    source,
                    text_vec,
                    audio_vec,
                    TEXT_VECTOR_VERSION if text_vec is not None else 0,
                    AUDIO_VECTOR_VERSION if audio_vec is not None else 0,
                )
            )
    conn.commit()


def init_db(app):
    """初始化 SQLite 数据库和全部 23 张表"""
    db_path = app.config['DB_PATH']
    db_dir = os.path.dirname(db_path)
    if db_dir and not os.path.exists(db_dir):
        os.makedirs(db_dir, exist_ok=True)

    conn = sqlite3.connect(db_path)
    conn.execute('PRAGMA foreign_keys = ON')
    conn.execute('PRAGMA journal_mode=WAL')
    cursor = conn.cursor()

    # ========== 1. users ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            email TEXT DEFAULT '',
            avatar_url TEXT DEFAULT '',
            membership_type TEXT DEFAULT 'free' CHECK(membership_type IN ('free','vip','svip')),
            membership_expire TEXT DEFAULT NULL,
            role TEXT DEFAULT 'user' CHECK(role IN ('user','admin')),
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime'))
        )
    ''')

    # ========== 2. songs ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS songs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            artist TEXT DEFAULT '',
            album TEXT DEFAULT '',
            file_path TEXT NOT NULL UNIQUE,
            cover_url TEXT DEFAULT '',
            lyrics TEXT DEFAULT '',
            year INTEGER DEFAULT 0,
            genre TEXT DEFAULT '',
            duration REAL DEFAULT 0,
            bitrate INTEGER DEFAULT 0,
            sample_rate INTEGER DEFAULT 0,
            bit_depth INTEGER DEFAULT 0,
            quality TEXT DEFAULT '',
            file_size INTEGER DEFAULT 0,
            file_mtime REAL DEFAULT 0,
            disc_number INTEGER DEFAULT 0,
            track_number INTEGER DEFAULT 0,
            fingerprint TEXT DEFAULT '',
            lang TEXT DEFAULT '',
            embedding BLOB DEFAULT NULL,
            audio_embedding BLOB DEFAULT NULL,
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime'))
        )
    ''')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_songs_title ON songs(title)')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_songs_artist ON songs(artist)')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_songs_album ON songs(album)')

    # 兼容旧表：先加列，再建索引
    for col, col_def in [
        ('disc_number', 'INTEGER DEFAULT 0'),
        ('track_number', 'INTEGER DEFAULT 0'),
        ('bit_depth', 'INTEGER DEFAULT 0'),
        ('quality', 'TEXT DEFAULT ""'),
        ('fingerprint', 'TEXT DEFAULT ""'),
        ('lang', 'TEXT DEFAULT ""'),
        ('embedding', 'BLOB DEFAULT NULL'),
        ('audio_embedding', 'BLOB DEFAULT NULL'),
    ]:
        try: cursor.execute(f'ALTER TABLE songs ADD COLUMN {col} {col_def}')
        except sqlite3.OperationalError: pass

    cursor.execute('CREATE INDEX IF NOT EXISTS idx_songs_fingerprint ON songs(fingerprint)')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_songs_lang ON songs(lang)')

    # ========== 3. artists ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS artists (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            bio TEXT DEFAULT '',
            image_url TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now','localtime'))
        )
    ''')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_artists_name ON artists(name)')

    # ========== 4. albums ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS albums (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            cover_url TEXT DEFAULT '',
            year INTEGER DEFAULT 0,
            genre TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now','localtime')),
            UNIQUE(title, year)
        )
    ''')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_albums_title ON albums(title)')

    # ========== 5. song_artist ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS song_artist (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            song_id INTEGER NOT NULL,
            artist_id INTEGER NOT NULL,
            role TEXT DEFAULT 'main' CHECK(role IN ('main','feat','composer','producer')),
            FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE CASCADE,
            FOREIGN KEY (artist_id) REFERENCES artists(id) ON DELETE CASCADE,
            UNIQUE(song_id, artist_id, role)
        )
    ''')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_sa_song ON song_artist(song_id)')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_sa_artist ON song_artist(artist_id)')

    # ========== 6. song_album ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS song_album (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            song_id INTEGER NOT NULL,
            album_id INTEGER NOT NULL,
            track_number INTEGER DEFAULT 0,
            FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE CASCADE,
            FOREIGN KEY (album_id) REFERENCES albums(id) ON DELETE CASCADE,
            UNIQUE(song_id, album_id)
        )
    ''')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_sal_song ON song_album(song_id)')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_sal_album ON song_album(album_id)')

    # ========== 7. play_stats (断联保留) ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS play_stats (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            song_id INTEGER DEFAULT NULL,
            fingerprint TEXT NOT NULL,
            play_count INTEGER DEFAULT 1,
            last_played TEXT DEFAULT NULL,
            created_at TEXT DEFAULT (datetime('now','localtime')),
            FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE SET NULL
        )
    ''')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_ps_song ON play_stats(song_id)')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_ps_fp ON play_stats(fingerprint)')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_ps_count ON play_stats(play_count DESC)')

    # ========== 8. play_history ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS play_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            song_id INTEGER DEFAULT NULL,
            fingerprint TEXT NOT NULL,
            played_at TEXT DEFAULT (datetime('now','localtime')),
            duration_played REAL DEFAULT 0,
            FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE SET NULL
        )
    ''')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_ph_song ON play_history(song_id)')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_ph_time ON play_history(played_at DESC)')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_ph_fp ON play_history(fingerprint)')

    # ========== 9. playlists ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS playlists (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER DEFAULT 1,
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            cover_url TEXT DEFAULT '',
            is_public INTEGER DEFAULT 0,
            is_system INTEGER DEFAULT 0,
            sort_order INTEGER DEFAULT 0,
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    ''')

    cursor.execute('CREATE INDEX IF NOT EXISTS idx_pl_user ON playlists(user_id)')

    # 老库迁移：补 is_system 列（系统歌单标记）
    try:
        conn.executescript('ALTER TABLE playlists ADD COLUMN is_system INTEGER DEFAULT 0')
    except Exception:
        pass

    # 老库迁移：补 sort_order 列（歌单自定义排序）
    try:
        conn.executescript('ALTER TABLE playlists ADD COLUMN sort_order INTEGER DEFAULT 0')
    except Exception:
        pass

    # ========== 10. playlist_song ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS playlist_song (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            playlist_id INTEGER NOT NULL,
            song_id INTEGER NOT NULL,
            added_at TEXT DEFAULT (datetime('now','localtime')),
            FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
            FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE CASCADE,
            UNIQUE(playlist_id, song_id)
        )
    ''')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_pls_pl ON playlist_song(playlist_id)')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_pls_song ON playlist_song(song_id)')

    # 歌单/收藏关联的指纹孤儿暂存表：移除文件夹/删除歌曲时把歌单关联暂存于此，
    # 文件重新扫描入库时按指纹重连。
    # 必须在此建表：删除歌单等接口会清理该表，若等到首次扫描才惰性建表，
    # 未扫描过的库会因 "no such table" 导致删除歌单失败
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS orphaned_playlist_songs (
            playlist_id INTEGER NOT NULL,
            fingerprint TEXT NOT NULL,
            created_at TEXT DEFAULT (datetime('now','localtime')),
            UNIQUE(playlist_id, fingerprint)
        )
    ''')
    # 元数据快照列：供歌单页展示"文件缺失"的灰色失效条目（启动时迁移，
    # 不依赖首次扫描的 _ensure_tables）
    for _col, _decl in (('file_path', 'TEXT DEFAULT ""'), ('title', 'TEXT DEFAULT ""'),
                        ('artist', 'TEXT DEFAULT ""'), ('album', 'TEXT DEFAULT ""'),
                        ('cover_url', 'TEXT DEFAULT ""'), ('duration', 'INTEGER DEFAULT 0')):
        try:
            cursor.execute(
                f'ALTER TABLE orphaned_playlist_songs ADD COLUMN {_col} {_decl}')
        except Exception:
            pass  # 列已存在

    # ========== 11. settings ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS settings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL UNIQUE,
            theme TEXT DEFAULT 'light',
            accent_color TEXT DEFAULT '#6366f1',
            blur_strength TEXT DEFAULT '10px',
            follow_system_theme INTEGER DEFAULT 0,
            show_lyrics INTEGER DEFAULT 1,
            show_lyrics_translation INTEGER DEFAULT 1,
            lyrics_font_size INTEGER DEFAULT 32,
            lyrics_font_weight INTEGER DEFAULT 700,
            lyrics_trans_scale INTEGER DEFAULT 60,
            lyrics_active_scale INTEGER DEFAULT 115,
            enable_lyrics_blur INTEGER DEFAULT 1,
            enable_domino_scroll INTEGER DEFAULT 1,
            enable_word_lift INTEGER DEFAULT 1,
            word_anim_fps INTEGER DEFAULT 60,
            show_visualizer INTEGER DEFAULT 1,
            auto_scan INTEGER DEFAULT 0,
            auto_generate_vectors INTEGER DEFAULT 0,
            language TEXT DEFAULT 'zh-CN',
            desktop_lyrics_font_size INTEGER DEFAULT 24,
            desktop_lyrics_active_scale INTEGER DEFAULT 120,
            desktop_lyrics_trans_scale INTEGER DEFAULT 60,
            desktop_lyrics_view_lines INTEGER DEFAULT 2,
            lyrics_source_order TEXT DEFAULT 'embedded,ttml',
            enable_online_lyrics INTEGER DEFAULT 1,
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    ''')

    # 桌面歌词设置迁移（SQLite ALTER TABLE 不支持 IF NOT EXISTS，静默忽略列已存在错误）
    for mig in [
        'ALTER TABLE settings ADD COLUMN desktop_lyrics_font_size INTEGER DEFAULT 24',
        'ALTER TABLE settings ADD COLUMN desktop_lyrics_active_scale INTEGER DEFAULT 120',
        'ALTER TABLE settings ADD COLUMN desktop_lyrics_trans_scale INTEGER DEFAULT 60',
        'ALTER TABLE settings ADD COLUMN desktop_lyrics_view_lines INTEGER DEFAULT 2',
        'ALTER TABLE settings ADD COLUMN enable_dynamic_bg INTEGER DEFAULT 1',
        'ALTER TABLE settings ADD COLUMN enable_audio_rhythm INTEGER DEFAULT 1',
        "ALTER TABLE settings ADD COLUMN weather_private_key TEXT DEFAULT ''",
        "ALTER TABLE settings ADD COLUMN weather_credential_id TEXT DEFAULT ''",
        "ALTER TABLE settings ADD COLUMN weather_project_id TEXT DEFAULT ''",
        "ALTER TABLE settings ADD COLUMN weather_api_host TEXT DEFAULT 'api.qweather.com'",
        'ALTER TABLE settings ADD COLUMN auto_generate_vectors INTEGER DEFAULT 0',
        'ALTER TABLE settings ADD COLUMN show_lyrics_translation INTEGER DEFAULT 1',
        "ALTER TABLE settings ADD COLUMN lyrics_source_order TEXT DEFAULT 'embedded,ttml'",
        'ALTER TABLE settings ADD COLUMN enable_online_lyrics INTEGER DEFAULT 1',
        "ALTER TABLE settings ADD COLUMN transition_mode TEXT DEFAULT 'smart'",
        'ALTER TABLE settings ADD COLUMN transition_seconds INTEGER DEFAULT 4',
    ]:
        try: conn.executescript(mig)
        except sqlite3.OperationalError: pass

    # ========== 11.1 在线逐字歌词（TTML）缓存 ==========
    # ttml_entry：歌词正文永久保留（按 AMLL 条目 ID）
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS ttml_entry (
            entry_id TEXT PRIMARY KEY,
            ttml TEXT NOT NULL,
            line_count INTEGER DEFAULT 0,
            fetched_at REAL DEFAULT 0
        )
    ''')
    # ttml_match：单曲元数据 → 命中/未命中结果（正向 30 天、负向 7 天）
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS ttml_match (
            song_key TEXT PRIMARY KEY,
            entry_id TEXT DEFAULT NULL,
            status TEXT DEFAULT 'miss',
            score REAL DEFAULT 0,
            checked_at REAL DEFAULT 0
        )
    ''')

    # ========== 11.2 节拍分析缓存（无缝播放/智能过渡） ==========
    # 按 song_id 唯一，文件 mtime 或分析器版本变化时视为失效
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS song_beat (
            song_id INTEGER PRIMARY KEY,
            bpm REAL DEFAULT 0,
            beats TEXT DEFAULT '[]',
            downbeats TEXT DEFAULT '[]',
            energy TEXT DEFAULT '[]',
            energy_hop REAL DEFAULT 0.5,
            intro_silence REAL DEFAULT 0,
            outro_silence REAL DEFAULT 0,
            confidence REAL DEFAULT 0,
            analyzer_version INTEGER DEFAULT 0,
            file_mtime REAL DEFAULT 0,
            analyzed_at REAL DEFAULT 0,
            FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE CASCADE
        )
    ''')

    # ========== 12. ai_api_config ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS ai_api_config (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL UNIQUE,
            provider TEXT DEFAULT 'openai',
            api_key TEXT DEFAULT '',
            api_base TEXT DEFAULT '',
            model TEXT DEFAULT 'gpt-3.5-turbo',
            is_active INTEGER DEFAULT 0,
            model_cache_dir TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    ''')
    # 兼容旧表
    try: cursor.execute("ALTER TABLE ai_api_config ADD COLUMN model_cache_dir TEXT DEFAULT ''")
    except sqlite3.OperationalError: pass

    # ========== 13. banners ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS banners (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            image_url TEXT NOT NULL,
            link_url TEXT DEFAULT '',
            title TEXT DEFAULT '',
            sort_order INTEGER DEFAULT 0,
            is_active INTEGER DEFAULT 1,
            created_at TEXT DEFAULT (datetime('now','localtime'))
        )
    ''')

    # ========== 14. recommendations ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS recommendations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            song_id INTEGER NOT NULL,
            reason TEXT DEFAULT '',
            sort_order INTEGER DEFAULT 0,
            is_active INTEGER DEFAULT 1,
            created_at TEXT DEFAULT (datetime('now','localtime')),
            FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE CASCADE
        )
    ''')

    # ========== 15. admin_logs ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS admin_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            action TEXT NOT NULL,
            target TEXT DEFAULT '',
            detail TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now','localtime')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    ''')

    # ========== 16. scan_directories ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS scan_directories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            path TEXT NOT NULL UNIQUE,
            added_at TEXT DEFAULT (datetime('now','localtime'))
        )
    ''')

    # ========== 17. song_mood_scores ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS song_mood_scores (
            song_id INTEGER NOT NULL,
            mood TEXT NOT NULL,
            score REAL NOT NULL,
            audio_score REAL DEFAULT NULL,
            PRIMARY KEY (song_id, mood),
            FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE CASCADE
        )
    ''')
    # 兼容旧表：添加 audio_score 列
    try:
        cursor.execute('ALTER TABLE song_mood_scores ADD COLUMN audio_score REAL DEFAULT NULL')
    except Exception:
        pass  # 列已存在
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_mood_scores ON song_mood_scores(mood, score DESC)')

    # ========== 18. song_vectors（向量独立表，重构版）==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS song_vectors (
            song_id INTEGER NOT NULL,
            source TEXT NOT NULL DEFAULT 'local',
            text_vec BLOB DEFAULT NULL,
            audio_vec BLOB DEFAULT NULL,
            image_vec BLOB DEFAULT NULL,
            text_version INTEGER DEFAULT 0,
            audio_version INTEGER DEFAULT 0,
            image_version INTEGER DEFAULT 0,
            updated_at TEXT DEFAULT (datetime('now','localtime')),
            PRIMARY KEY (song_id, source)
        )
    ''')

    # ========== 19. events（行为事件表，重构版）==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL DEFAULT 1,
            song_id INTEGER DEFAULT NULL,
            fingerprint TEXT DEFAULT '',
            event_type TEXT NOT NULL,
            duration_ratio REAL DEFAULT NULL,
            ts TEXT DEFAULT (datetime('now','localtime')),
            FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE SET NULL
        )
    ''')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_events_user_ts ON events(user_id, ts DESC)')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_events_type ON events(event_type)')

    # ========== 20. user_profiles（用户画像表，重构版）==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS user_profiles (
            user_id INTEGER PRIMARY KEY,
            text_vec BLOB DEFAULT NULL,
            audio_vec BLOB DEFAULT NULL,
            image_vec BLOB DEFAULT NULL,
            genre_dist TEXT DEFAULT '{}',
            lang_dist TEXT DEFAULT '{}',
            recent_ids TEXT DEFAULT '[]',
            played_ids TEXT DEFAULT '[]',
            version INTEGER DEFAULT 0,
            updated_at TEXT DEFAULT (datetime('now','localtime')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    ''')

    # EmbeddingGemma 2 三模态扩展：旧库补齐封面图像向量列（SQLite ALTER 不支持 IF NOT EXISTS，静默忽略）
    for mig in [
        'ALTER TABLE song_vectors ADD COLUMN image_vec BLOB DEFAULT NULL',
        'ALTER TABLE song_vectors ADD COLUMN image_version INTEGER DEFAULT 0',
        'ALTER TABLE user_profiles ADD COLUMN image_vec BLOB DEFAULT NULL',
    ]:
        try: conn.executescript(mig)
        except sqlite3.OperationalError: pass

    # ========== 21. membership_plans（会员方案，管理端可调价/上下架）==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS membership_plans (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            price REAL NOT NULL DEFAULT 0,
            duration_days INTEGER NOT NULL DEFAULT 30,
            is_active INTEGER DEFAULT 1,
            sort_order INTEGER DEFAULT 0,
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime'))
        )
    ''')

    # ========== 22. membership_orders（模拟购买订单记录）==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS membership_orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            plan_id INTEGER NOT NULL,
            amount REAL NOT NULL DEFAULT 0,
            status TEXT DEFAULT 'paid',
            created_at TEXT DEFAULT (datetime('now','localtime')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (plan_id) REFERENCES membership_plans(id)
        )
    ''')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_orders_user ON membership_orders(user_id, created_at DESC)')

    # 默认会员方案（首次初始化时写入）
    cursor.execute('SELECT COUNT(*) FROM membership_plans')
    if cursor.fetchone()[0] == 0:
        cursor.execute(
            "INSERT INTO membership_plans (name, price, duration_days, is_active, sort_order) "
            "VALUES ('vip', 15, 30, 1, 1)"
        )
        cursor.execute(
            "INSERT INTO membership_plans (name, price, duration_days, is_active, sort_order) "
            "VALUES ('svip', 30, 90, 1, 2)"
        )

    # 存量迁移：旧版 songs/cloud_songs 表中的 embedding 列 → song_vectors
    _migrate_legacy_vectors(conn, cursor)

    # ========== 23. cloud_songs（管理员云端曲库）==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS cloud_songs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            artist TEXT DEFAULT '',
            album TEXT DEFAULT '',
            file_path TEXT NOT NULL UNIQUE,
            cover_url TEXT DEFAULT '',
            lyrics TEXT DEFAULT '',
            year INTEGER DEFAULT 0,
            genre TEXT DEFAULT '',
            duration REAL DEFAULT 0,
            bitrate INTEGER DEFAULT 0,
            sample_rate INTEGER DEFAULT 0,
            bit_depth INTEGER DEFAULT 0,
            quality TEXT DEFAULT '',
            file_size INTEGER DEFAULT 0,
            file_mtime REAL DEFAULT 0,
            fingerprint TEXT DEFAULT '',
            lang TEXT DEFAULT '',
            embedding BLOB DEFAULT NULL,
            audio_embedding BLOB DEFAULT NULL,
            created_at TEXT DEFAULT (datetime('now','localtime'))
        )
    ''')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_cloud_fingerprint ON cloud_songs(fingerprint)')

    # cloud_songs 状态列（online / offline）
    try:
        cursor.execute("ALTER TABLE cloud_songs ADD COLUMN status TEXT DEFAULT 'online' CHECK(status IN ('online','offline'))")
    except Exception:
        pass  # 列已存在

    # 兼容旧表（早期版本可能缺少这些列）
    for col_def in [
        "cover_url TEXT DEFAULT ''",
        "lyrics TEXT DEFAULT ''",
        "bit_depth INTEGER DEFAULT 0",
        "quality TEXT DEFAULT ''",
        "file_mtime REAL DEFAULT 0",
    ]:
        try:
            cursor.execute(f'ALTER TABLE cloud_songs ADD COLUMN {col_def}')
        except Exception:
            pass  # 列已存在
    # 修复已有行的 NULL 状态
    cursor.execute("UPDATE cloud_songs SET status = 'online' WHERE status IS NULL")

    # ========== cloud_metadata ==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS cloud_metadata (
            cloud_song_id INTEGER PRIMARY KEY REFERENCES cloud_songs(id) ON DELETE CASCADE,
            title TEXT DEFAULT NULL,
            artist TEXT DEFAULT NULL,
            album TEXT DEFAULT NULL,
            genre TEXT DEFAULT NULL,
            cover_url TEXT DEFAULT NULL,
            lyrics TEXT DEFAULT NULL,
            updated_at TEXT DEFAULT (datetime('now','localtime'))
        )
    ''')
    # 兼容旧表：确保列存在
    for col in ['title', 'artist', 'album', 'genre', 'cover_url', 'lyrics']:
        try:
            cursor.execute(f'ALTER TABLE cloud_metadata ADD COLUMN {col} TEXT DEFAULT NULL')
        except Exception:
            pass

    # all_songs VIEW：统一本地 + 云端歌曲（仅上架 + COALESCE 覆盖元数据）
    cursor.execute('DROP VIEW IF EXISTS all_songs')
    cursor.execute('''
        CREATE VIEW all_songs AS
        SELECT id, title, artist, album, file_path, cover_url, lyrics,
               genre, year, duration, lang, fingerprint, embedding, audio_embedding,
               quality,
               'local' AS source
        FROM songs
        UNION ALL
        SELECT cs.id,
               COALESCE(cm.title, cs.title) AS title,
               COALESCE(cm.artist, cs.artist) AS artist,
               COALESCE(cm.album, cs.album) AS album,
               cs.file_path,
               COALESCE(cm.cover_url, cs.cover_url) AS cover_url,
               COALESCE(cm.lyrics, cs.lyrics) AS lyrics,
               COALESCE(cm.genre, cs.genre) AS genre,
               cs.year, cs.duration, cs.lang, cs.fingerprint,
               cs.embedding, cs.audio_embedding,
               cs.quality,
               'cloud' AS source
        FROM cloud_songs cs
        LEFT JOIN cloud_metadata cm ON cm.cloud_song_id = cs.id
        WHERE cs.status = 'online'
    ''')

    # ========== 24. favorites（我的收藏：本地 + 云端歌曲）==========
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS favorites (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            source TEXT NOT NULL DEFAULT 'local' CHECK(source IN ('local','cloud')),
            song_id INTEGER NOT NULL,
            created_at TEXT DEFAULT (datetime('now','localtime')),
            UNIQUE(user_id, source, song_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    ''')
    cursor.execute('CREATE INDEX IF NOT EXISTS idx_fav_user ON favorites(user_id)')

    # ========== 25. 系统收藏歌单（初始化 + 老收藏迁移）==========
    # 首次运行：必须先创建默认管理员，否则下面 user_id=1 的系统歌单会触发外键约束失败
    cursor.execute('SELECT COUNT(*) FROM users')
    if cursor.fetchone()[0] == 0:
        from werkzeug.security import generate_password_hash
        # 显式指定 id=1：全站大量数据（歌单/设置/收藏/画像/事件）都以 user_id=1
        # 作为默认用户，若 AUTOINCREMENT 序列未复位会插入 id>1，随后写 user_id=1 触发外键失败
        cursor.execute(
            'INSERT INTO users (id, username, password_hash, email, role) VALUES (?, ?, ?, ?, ?)',
            (1, 'admin', generate_password_hash('admin123'), 'admin@melodybox.local', 'admin')
        )

    # "我的收藏"（is_system=1）不可删除、置顶歌单区；旧 favorites 表的本地收藏迁移进来。
    cursor.execute('SELECT id FROM playlists WHERE is_system = 1 AND user_id = 1 LIMIT 1')
    sys_row = cursor.fetchone()
    if sys_row is None:
        cursor.execute(
            "INSERT INTO playlists (user_id, name, description, is_system) "
            "VALUES (1, '我的收藏', '收藏的歌曲会出现在这里', 1)"
        )
        sys_playlist_id = cursor.lastrowid
        # 迁移旧收藏：仅本地歌曲（云端歌曲无 songs.id 对应，舍弃）
        cur_fav = conn.execute(
            "SELECT song_id FROM favorites WHERE user_id = 1 AND source = 'local' ORDER BY id DESC"
        )
        fav_ids = [r[0] for r in cur_fav.fetchall()]
        for sid in fav_ids:
            cursor.execute(
                'INSERT OR IGNORE INTO playlist_song (playlist_id, song_id) VALUES (?, ?)',
                (sys_playlist_id, sid)
            )
    conn.commit()
    cursor.close()
    conn.close()

    # 首次运行：创建默认管理员用户（已在系统歌单初始化前完成，这里兜底校验）
    from werkzeug.security import generate_password_hash
    conn2 = sqlite3.connect(db_path)
    conn2.execute('PRAGMA foreign_keys = ON')
    cur2 = conn2.cursor()
    cur2.execute('SELECT COUNT(*) FROM users')
    if cur2.fetchone()[0] == 0:
        cur2.execute(
            'INSERT INTO users (id, username, password_hash, email, role) VALUES (?, ?, ?, ?, ?)',
            (1, 'admin', generate_password_hash('admin123'), 'admin@melodybox.local', 'admin')
        )
        conn2.commit()

    cur2.close()
    conn2.close()


def get_db(app):
    """获取数据库连接（Row 工厂，WAL 模式 + 超时避免并发锁）"""
    conn = sqlite3.connect(app.config['DB_PATH'], timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys = ON')
    conn.execute('PRAGMA journal_mode=WAL')
    conn.execute('PRAGMA busy_timeout=10000')
    # 登记到当前应用上下文：即使某条路由走了异常分支漏关连接，
    # 也会在上下文销毁时统一关闭，避免未提交的写事务长期占住 SQLite 写锁
    try:
        tracked = getattr(g, '_db_conns', None)
        if tracked is None:
            tracked = []
            g._db_conns = tracked
        tracked.append(conn)
    except RuntimeError:
        pass  # 无应用上下文时（脚本/裸线程）不登记
    return conn


def close_tracked_conns(exc=None):
    """关闭本次上下文内登记过的全部数据库连接（异常时先回滚释放写锁）"""
    for conn in getattr(g, '_db_conns', []) or []:
        try:
            if exc is not None:
                conn.rollback()
            conn.close()
        except Exception:
            pass


def _init_ai_model_dir(app):
    """从数据库读取并设置 AI 模型缓存路径"""
    try:
        with app.app_context():
            db = app.get_db()
            cursor = db.cursor()
            cursor.execute(
                'SELECT model_cache_dir FROM ai_api_config WHERE user_id = 1'
            )
            row = cursor.fetchone()
            cursor.close()
            db.close()
            if row and row['model_cache_dir']:
                from services.embedding import set_cache_dir
                set_cache_dir(row['model_cache_dir'])
    except Exception:
        pass


def create_app():
    app = Flask(__name__)
    app.config.from_object(Config)

    # 静默 werkzeug 访问日志
    import logging
    logging.getLogger('werkzeug').setLevel(logging.ERROR)

    # 扫描日志：打包版没有控制台，扫描/解析问题统一落盘便于排查
    # （%LOCALAPPDATA%/melodybox/scan.log）
    scan_logger = logging.getLogger('melodybox.scan')
    scan_logger.setLevel(logging.INFO)
    if not scan_logger.handlers:
        _scan_log_dir = os.path.join(
            os.environ.get('LOCALAPPDATA', os.path.expanduser('~')), 'melodybox')
        os.makedirs(_scan_log_dir, exist_ok=True)
        _sfh = logging.FileHandler(os.path.join(_scan_log_dir, 'scan.log'), encoding='utf-8')
        _sfh.setFormatter(logging.Formatter('%(asctime)s %(message)s'))
        scan_logger.addHandler(_sfh)

    # 推荐引擎日志（含耗时/条数，便于观察与调参）
    rec_logger = logging.getLogger('melodybox.recommend')
    rec_logger.setLevel(logging.INFO)
    _rec_log_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'recommend_log.txt')
    if not rec_logger.handlers:
        _fh = logging.FileHandler(_rec_log_path, encoding='utf-8')
        _fh.setFormatter(logging.Formatter('%(asctime)s %(message)s'))
        rec_logger.addHandler(_fh)

    os.makedirs(app.config['COVER_DIR'], exist_ok=True)

    CORS(app)

    init_db(app)

    from routes import music_bp
    from routes.auth import auth_bp
    from routes.stats import stats_bp
    from routes.playlist import playlist_bp
    from routes.settings import settings_bp
    from routes.folders import folders_bp
    from routes.ai import ai_bp
    from routes.cloud import cloud_bp
    from routes.weather import weather_bp
    from routes.lyrics import lyrics_bp
    from routes.analysis import analysis_bp

    app.register_blueprint(music_bp)
    app.register_blueprint(auth_bp)
    app.register_blueprint(stats_bp)
    app.register_blueprint(playlist_bp)
    app.register_blueprint(settings_bp)
    app.register_blueprint(folders_bp)
    app.register_blueprint(ai_bp)
    app.register_blueprint(cloud_bp)
    app.register_blueprint(weather_bp)
    app.register_blueprint(lyrics_bp)
    app.register_blueprint(analysis_bp)

    # ==================== B/S 管理端静态托管 ====================
    # 管理端前端构建产物位于项目根目录 dist/（npm run build 生成 admin.html）
    dist_dir = os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'dist'
    )

    @app.route('/admin')
    @app.route('/admin/')
    def serve_admin_console():
        """浏览器访问的管理端入口（B/S）：http://<host>:5000/admin"""
        admin_path = os.path.join(dist_dir, 'admin.html')
        if not os.path.isfile(admin_path):
            return jsonify({
                'error': '管理端未构建，请先在 Code 目录执行 npm run build'
            }), 404
        return send_from_directory(dist_dir, 'admin.html')

    @app.route('/assets/<path:filename>')
    def serve_admin_assets(filename):
        """管理端静态资源（JS/CSS/字体）"""
        assets_dir = os.path.join(dist_dir, 'assets')
        return send_from_directory(assets_dir, filename)

    @app.route('/api/health')
    def health():
        return {'status': 'ok', 'message': 'MelodyBox API is running'}

    app.get_db = lambda: get_db(app)
    app.db_path = app.config['DB_PATH']

    # 请求/应用上下文销毁时统一兜底关闭连接（修复写锁泄漏导致无法删除歌单等问题）
    app.teardown_appcontext(close_tracked_conns)

    # 从数据库初始化 AI 模型缓存路径
    _init_ai_model_dir(app)

    return app


if __name__ == '__main__':
    import logging
    logging.getLogger('werkzeug').setLevel(logging.ERROR)
    app = create_app()
    print('MelodyBox API starting on http://127.0.0.1:5000')
    app.run(host='127.0.0.1', port=5000, debug=False, use_reloader=False)
