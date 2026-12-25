"""
Embedding 向量生成服务（EmbeddingGemma 2 三模态版）

模型：google/embeddinggemma-2（onnx-community/embeddinggemma-2-ONNX 导出）
- 文本 / 音频 / 封面图像统一映射到同一个 768 维向量空间
- 量化方案 A：文本 backbone + 音频编码器 int8（q8），视觉编码器 int4（q4）
- 模型目录：<model_dir>/embeddinggemma2/（默认 %APPDATA%/melodybox/models/embeddinggemma2）
- ONNX Runtime 推理：CUDA > DirectML > CPU，失败自动回退 CPU
- 仅在生成向量时按需加载，生成结束后由上层调用 unload_models 释放
"""
import gc
import math
import os
import threading
import time

import numpy as np

_MODEL_DIM = 768
_HIDDEN_SIZE = 512          # 多模态 soft token 维度（送入文本 backbone 的 features 宽度）
_MODEL_NAME = 'google/embeddinggemma-2'
_MODEL_HF_REPO = 'onnx-community/embeddinggemma-2-ONNX'
_MODEL_DIR_NAME = 'embeddinggemma2'

# 方案 A：文本 backbone + 音频 int8，视觉 int4
_TEXT_ONNX = 'onnx/model_quantized.onnx'
_VISION_ONNX = 'onnx/vision_encoder_q4.onnx'
_AUDIO_ONNX = 'onnx/audio_encoder_quantized.onnx'

# 必需文件与精确字节数（用于下载完整性校验；与 HF 仓库一致）
_REQUIRED_FILES = {
    'config.json': 5031,
    'config_sentence_transformers.json': 1565,
    'preprocessor_config.json': 560,
    'processor_config.json': 1788,
    'tokenizer.json': 32170510,
    'tokenizer_config.json': 1599,
    'onnx/audio_encoder_quantized.onnx': 249330,
    'onnx/audio_encoder_quantized.onnx_data': 340058624,
    'onnx/model_quantized.onnx': 495165,
    'onnx/model_quantized.onnx_data': 313724928,
    'onnx/vision_encoder_q4.onnx': 159400,
    'onnx/vision_encoder_q4.onnx_data': 108957696,
}
_TOTAL_DOWNLOAD_MB = round(sum(_REQUIRED_FILES.values()) / 1024 / 1024, 1)
_DOWNLOAD_BASE = f'https://hf-mirror.com/{_MODEL_HF_REPO}/resolve/main/'

# 特殊 token id（与 config.json / tokenizer.json 一致）
_BOS_ID = 2
_EOS_ID = 1
_PAD_ID = 0
_IMAGE_TOKEN_ID = 258880
_AUDIO_TOKEN_ID = 258881
_BOI_ID = 255999
_EOI_ID = 258882
_BOA_ID = 256000
_EOA_ID = 258883

# 全局单例，延迟加载
_MODEL = None               # 文本 backbone ONNX InferenceSession
_AUDIO_MODEL = None         # 音频编码器 ONNX InferenceSession
_VISION_MODEL = None        # 视觉编码器 ONNX InferenceSession
_CPU_MODEL = None           # CPU 回退：backbone（仅 CUDA 推理异常时懒加载）
_CPU_AUDIO_MODEL = None     # CPU 回退：音频编码器
_CPU_VISION_MODEL = None    # CPU 回退：视觉编码器
_CPU_FALLBACK_LOCK = threading.Lock()
_TOKENIZER = None
_MODEL_PROVIDER = None      # 当前文本模型使用的推理后端列表
_AUDIO_PROVIDER = None
_VISION_PROVIDER = None
_CACHE_DIR = None           # 用户自定义模型缓存目录
_GENERATION_ACTIVE = False  # embedding 生成进行中标志

_MODEL_INIT_LOCK = threading.Lock()
_AUDIO_MODEL_INIT_LOCK = threading.Lock()
_VISION_MODEL_INIT_LOCK = threading.Lock()
_TOKENIZER_LOCK = threading.Lock()
_DOWNLOAD_LOCK = threading.Lock()

# 下载进度（模块级共享，供 API 轮询）
_download_progress = {
    'status': 'idle',
    'percent': 0,
    'downloaded_mb': 0,
    'total_mb': _TOTAL_DOWNLOAD_MB,
    'message': '',
}
_downloaded = threading.Event()   # 模型文件全部就绪时 set()
_download_failed = False


# ==================== 缓存目录与下载 ====================

def _resolve_cache_dir():
    """解析 EmbeddingGemma 2 模型目录（统一到 Config.resolve_model_dir + embeddinggemma2 子目录）"""
    from config.config import Config
    root = Config.resolve_model_dir()
    return os.path.join(root, _MODEL_DIR_NAME)


def _get_cache_dir():
    return _CACHE_DIR or _resolve_cache_dir()


def set_cache_dir(path):
    """设置模型缓存目录"""
    global _CACHE_DIR
    _CACHE_DIR = (path or '').strip() or None


def get_cache_dir():
    """返回当前模型缓存目录配置"""
    return _CACHE_DIR


def _files_ready(cache_dir=None):
    """检查全部模型文件是否已下载完整（不触发下载）"""
    root = cache_dir or _get_cache_dir()
    try:
        for rel, size in _REQUIRED_FILES.items():
            p = os.path.join(root, rel)
            if not os.path.isfile(p) or os.path.getsize(p) != size:
                return False
        return True
    except Exception:
        return False


def is_text_model_cached():
    """检查 EmbeddingGemma 2 模型是否已完整下载到本地（不触发下载）"""
    return _files_ready()


def _update_progress(**kw):
    _download_progress.update(kw)


def _download_one(rel, expected, root):
    """流式下载单个文件（支持断点续传与重试）"""
    import requests
    url = _DOWNLOAD_BASE + rel
    dst = os.path.join(root, rel)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    for attempt in range(1, 5):
        try:
            pos = os.path.getsize(dst) if os.path.exists(dst) else 0
            if pos == expected:
                return
            if pos > expected:
                os.remove(dst)
                pos = 0
            headers = {'Range': f'bytes={pos}-'} if pos > 0 else {}
            with requests.get(url, headers=headers, stream=True, timeout=(20, 90)) as r:
                if r.status_code == 416:
                    return
                if r.status_code not in (200, 206):
                    raise RuntimeError(f'HTTP {r.status_code}')
                mode = 'ab' if (pos > 0 and r.status_code == 206) else 'wb'
                if mode == 'wb':
                    pos = 0
                with open(dst, mode) as f:
                    for chunk in r.iter_content(1024 * 1024):
                        if chunk:
                            f.write(chunk)
                            pos += len(chunk)
                            yield pos
            if os.path.getsize(dst) == expected:
                return
            raise RuntimeError(f'文件大小不匹配: {rel}')
        except Exception:
            if attempt >= 4:
                raise
            _update_progress(message=f'下载中断，{attempt * 2} 秒后重试 ({rel})...')
            time.sleep(attempt * 2)


def _ensure_downloaded():
    """确保模型文件齐全；首次使用时从 hf-mirror 下载。返回是否就绪。"""
    global _download_failed
    root = _get_cache_dir()
    if _files_ready(root):
        _update_progress(status='completed', percent=100,
                         downloaded_mb=_TOTAL_DOWNLOAD_MB, message='模型已就绪')
        _downloaded.set()
        return True
    with _DOWNLOAD_LOCK:
        if _files_ready(root):
            _downloaded.set()
            return True
        try:
            _update_progress(status='checking', percent=0, downloaded_mb=0,
                             total_mb=_TOTAL_DOWNLOAD_MB, message='正在检查模型文件...')
            done_bytes = 0
            for rel, size in _REQUIRED_FILES.items():
                p = os.path.join(root, rel)
                if os.path.isfile(p) and os.path.getsize(p) == size:
                    done_bytes += size
            total_bytes = sum(_REQUIRED_FILES.values())
            for rel, size in _REQUIRED_FILES.items():
                p = os.path.join(root, rel)
                if os.path.isfile(p) and os.path.getsize(p) == size:
                    continue
                _update_progress(status='downloading', message=f'正在下载模型 {rel} ...')
                last_pos = os.path.getsize(p) if os.path.isfile(p) and os.path.getsize(p) < size else 0
                for pos in _download_one(rel, size, root):
                    cur = done_bytes + pos
                    _update_progress(
                        status='downloading',
                        percent=min(99, int(cur / total_bytes * 100)),
                        downloaded_mb=round(cur / 1024 / 1024, 1),
                        total_mb=_TOTAL_DOWNLOAD_MB,
                        message=f'正在下载模型 {rel} ...',
                    )
                done_bytes += size
            if not _files_ready(root):
                raise RuntimeError('模型文件校验失败')
            _update_progress(status='completed', percent=100,
                             downloaded_mb=_TOTAL_DOWNLOAD_MB, message='模型已就绪')
            _downloaded.set()
            return True
        except Exception as e:
            _download_failed = True
            _update_progress(status='error', message=f'模型下载失败: {e}')
            return False


def _retry_snapshot_download(*args, **kwargs):
    """兼容旧接口（不再使用 huggingface_hub 下载）"""
    raise NotImplementedError


def _clear_e5_cache():
    """删除 EmbeddingGemma 2 模型缓存目录，强制重新下载"""
    import shutil
    dirs_to_clear = [_get_cache_dir()]
    cleared = False
    for d in dirs_to_clear:
        if os.path.isdir(d):
            shutil.rmtree(d, ignore_errors=True)
            cleared = True
    _downloaded.clear()
    _update_progress(status='idle', percent=0, downloaded_mb=0, message='')
    return cleared


def wait_for_e5_download(timeout=600):
    """等待模型下载完成（供 worker 线程调用）"""
    _downloaded.wait(timeout=timeout)


def wait_for_mert_download(timeout=600):
    """等待模型下载完成（供 worker 线程调用，兼容旧名）"""
    _downloaded.wait(timeout=timeout)


def get_download_progress():
    """获取模型下载进度（供 API 轮询）"""
    return dict(_download_progress)


def get_mert_download_progress():
    """获取模型下载进度（供 API 轮询，兼容旧名）"""
    return dict(_download_progress)


# ==================== 依赖与 Provider 检测 ====================

_DEPS_OK = None


def is_available():
    """检查 EmbeddingGemma 2 运行依赖是否可用（onnxruntime + tokenizers + numpy）"""
    global _DEPS_OK
    if _DEPS_OK is None:
        try:
            import onnxruntime  # noqa: F401
            import tokenizers  # noqa: F401
            _DEPS_OK = True
        except ImportError:
            _DEPS_OK = False
    return _DEPS_OK


def is_audio_available():
    """检查音频编码依赖是否可用（onnxruntime + librosa + soundfile）"""
    if not is_available():
        return False
    try:
        import librosa  # noqa: F401
        import soundfile  # noqa: F401
        return True
    except ImportError:
        return False


def is_image_available():
    """检查封面图像编码依赖是否可用（onnxruntime + PIL）"""
    if not is_available():
        return False
    try:
        import PIL  # noqa: F401
        return True
    except ImportError:
        return False


def is_mert_downloaded():
    """检查模型文件是否已就绪（兼容旧名，音频/视觉编码器包含在同一模型目录）"""
    return _files_ready()


def is_gpu_install_pending():
    """兼容旧接口：不再后台安装 GPU 组件"""
    return False


def _is_directml_installed():
    """检查 onnxruntime-directml 是否已安装（不导入 onnxruntime）"""
    try:
        import importlib.metadata
        return importlib.metadata.distribution('onnxruntime-directml') is not None
    except Exception:
        pass
    try:
        import subprocess, sys, json
        result = subprocess.run(
            [sys.executable, '-m', 'pip', 'list', '--format=json'],
            capture_output=True, text=True, timeout=10
        )
        if result.returncode == 0:
            packages = json.loads(result.stdout)
            return any(p.get('name') == 'onnxruntime-directml' for p in packages)
    except Exception:
        pass
    return False


def _detect_providers():
    """检测可用的 ONNX Runtime 执行提供者，优先级：CUDA > CPU。

    CUDA 需要 onnxruntime-gpu + CUDA/cuDNN 运行库（pip nvidia-*-cu12 或系统安装）；
    没有 CUDA 时自动降级为 CPU。DirectML 对 EmbeddingGemma 2 的视觉/音频编码器存在
    Reshape 算子不兼容（0x80070057），且文本 q8 在 DML 上反而比 CPU 慢，因此不启用 DML。
    """
    try:
        import onnxruntime as ort
        available = set(ort.get_available_providers())
        if 'CUDAExecutionProvider' in available:
            return ['CUDAExecutionProvider', 'CPUExecutionProvider']
    except Exception:
        pass
    return ['CPUExecutionProvider']


def get_active_provider():
    """返回当前使用的推理后端"""
    if _MODEL is not None and _MODEL_PROVIDER:
        return _MODEL_PROVIDER[0]
    providers = _detect_providers()
    return providers[0] if providers else 'cpu'


def get_model_dim():
    """返回文本 embedding 向量维度"""
    return _MODEL_DIM


def get_audio_model_dim():
    """返回音频 embedding 向量维度"""
    return _MODEL_DIM


def is_loaded():
    """检查模型是否已加载到内存"""
    return _MODEL is not None or _AUDIO_MODEL is not None or _VISION_MODEL is not None


def get_text_cpu_threads():
    """CPU 推理线程数：逻辑核/2，限制在 4~8（16 核机器用 8 线程实测最快，给界面留余量）。"""
    logical = os.cpu_count() or 4
    return max(4, min(8, logical // 2))


def set_generation_active(val):
    """设置 embedding 生成进行中标志"""
    global _GENERATION_ACTIVE
    _GENERATION_ACTIVE = val


def get_generation_active():
    """获取 embedding 生成进行中标志"""
    return _GENERATION_ACTIVE


# ==================== 模型加载 ====================

_CUDA_DLLS_READY = False
_CUDA_DLLS_LOCK = threading.Lock()
_DLL_DIR_HANDLES = []   # 必须持有 add_dll_directory 返回值，否则 GC 会移除搜索路径
_SESSION_CREATE_LOCK = threading.Lock()   # 串行创建 ONNX 会话，避免多线程同时初始化 CUDA EP


def _preload_cuda_dlls():
    """加载 pip 安装的 CUDA/cuDNN 运行库（nvidia-*-cu12），使 onnxruntime-gpu 可用 CUDA。

    ORT 的 preload_dlls 只加载主 DLL；cuDNN 的引擎子库（cudnn_engines_tensor_ir 等）
    需要把各 nvidia/*/bin 目录加入 DLL 搜索路径才能被找到（句柄需保持引用）。
    加锁保证多线程下所有会话创建前 DLL 已加载完成。
    """
    global _CUDA_DLLS_READY
    if _CUDA_DLLS_READY:
        return
    with _CUDA_DLLS_LOCK:
        if _CUDA_DLLS_READY:
            return
        try:
            import glob
            import sys as _sys
            for sp in _sys.path:
                nv = os.path.join(sp, 'nvidia')
                if not os.path.isdir(nv):
                    continue
                for bin_dir in glob.glob(os.path.join(nv, '*', 'bin')):
                    try:
                        if hasattr(os, 'add_dll_directory'):
                            _DLL_DIR_HANDLES.append(os.add_dll_directory(bin_dir))
                    except Exception:
                        pass
                    cur_path = os.environ.get('PATH', '')
                    if bin_dir not in cur_path:
                        os.environ['PATH'] = bin_dir + os.pathsep + cur_path
        except Exception:
            pass
        try:
            import onnxruntime as ort
            if hasattr(ort, 'preload_dlls'):
                ort.preload_dlls()
        except Exception:
            pass
        _CUDA_DLLS_READY = True


def _make_session_options():
    import onnxruntime as ort
    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    # 关闭 CUDA 内存池缓存：每次推理后释放临时显存，显著降低峰值显存占用
    try:
        so.enable_cuda_mem_arena = False
    except Exception:
        pass
    return so


# CUDA EP 显存优化：按需扩展内存池、不使用 cuDNN 大 workspace、启发式算法搜索
_CUDA_PROVIDER_OPTIONS = {
    'arena_extend_strategy': 'kSameAsRequested',
    'cudnn_conv_use_max_workspace': '0',
    'cudnn_conv_algo_search': 'HEURISTIC',
}


def _create_session(onnx_path, cpu_only=False):
    """加载 ONNX 会话；GPU 加载失败时回退 CPU。返回 (session, providers)"""
    import onnxruntime as ort
    so = _make_session_options()
    providers = ['CPUExecutionProvider'] if cpu_only else _detect_providers()
    if providers and providers[0] == 'CUDAExecutionProvider':
        _preload_cuda_dlls()
        providers = [('CUDAExecutionProvider', dict(_CUDA_PROVIDER_OPTIONS)), 'CPUExecutionProvider']
    if providers and providers[0] == 'CPUExecutionProvider':
        so.intra_op_num_threads = get_text_cpu_threads()
    with _SESSION_CREATE_LOCK:
        try:
            sess = ort.InferenceSession(onnx_path, sess_options=so, providers=providers)
            return sess, sess.get_providers()
        except Exception:
            if cpu_only:
                raise
            so2 = _make_session_options()
            so2.intra_op_num_threads = get_text_cpu_threads()
            sess = ort.InferenceSession(onnx_path, sess_options=so2, providers=['CPUExecutionProvider'])
            return sess, sess.get_providers()


def _get_tokenizer():
    global _TOKENIZER
    if _TOKENIZER is not None:
        return _TOKENIZER
    with _TOKENIZER_LOCK:
        if _TOKENIZER is not None:
            return _TOKENIZER
        if not _ensure_downloaded():
            return None
        from tokenizers import Tokenizer
        _TOKENIZER = Tokenizer.from_file(os.path.join(_get_cache_dir(), 'tokenizer.json'))
        return _TOKENIZER


def _self_check_text_session(sess):
    """用一条短序列自检会话输出是否有限（CUDA 量化算子异常时能及时发现）。

    注意：序列过短（≤5）会触发 CUDA EP 的 sliding-attention Reshape 异常，
    因此自检使用 32 tokens 的伪输入。
    """
    try:
        length = 32
        ids = np.full((1, length), 100, dtype=np.int64)
        ids[0, 0] = _BOS_ID
        ids[0, -1] = _EOS_ID
        mask = np.ones_like(ids)
        empty = np.zeros((0, _HIDDEN_SIZE), dtype=np.float32)
        out = sess.run(None, {
            'input_ids': ids, 'attention_mask': mask,
            'image_features': empty, 'video_features': empty, 'audio_features': empty,
        })
        names = [o.name for o in sess.get_outputs()]
        emb = out[names.index('sentence_embedding')][0]
        return bool(np.isfinite(emb).all())
    except Exception:
        return False


def _get_model():
    """加载文本 backbone ONNX（含模型下载）。返回 session 或 None。"""
    global _MODEL, _MODEL_PROVIDER
    if _MODEL is not None:
        return _MODEL
    with _MODEL_INIT_LOCK:
        if _MODEL is not None:
            return _MODEL
        if not is_available() or not _ensure_downloaded():
            return None
        try:
            path = os.path.join(_get_cache_dir(), _TEXT_ONNX)
            sess, providers = _create_session(path)
            if not _self_check_text_session(sess):
                sess, providers = _create_session(path, cpu_only=True)
            _MODEL = sess
            _MODEL_PROVIDER = providers
            return _MODEL
        except Exception:
            return None


def _get_cpu_session(kind):
    """懒加载 CPU 回退会话（kind: 'text' | 'audio' | 'vision'）。

    CUDA EP 在部分序列长度下 sliding-attention 的 Reshape 存在异常（0x80070057 类错误），
    推理失败时用 CPU 会话重试，避免丢失该条向量。
    """
    global _CPU_MODEL, _CPU_AUDIO_MODEL, _CPU_VISION_MODEL
    target = {'text': '_CPU_MODEL', 'audio': '_CPU_AUDIO_MODEL', 'vision': '_CPU_VISION_MODEL'}[kind]
    cur = globals()[target]
    if cur is not None:
        return cur
    with _CPU_FALLBACK_LOCK:
        cur = globals()[target]
        if cur is not None:
            return cur
        if not is_available() or not _ensure_downloaded():
            return None
        rel = {'text': _TEXT_ONNX, 'audio': _AUDIO_ONNX, 'vision': _VISION_ONNX}[kind]
        try:
            sess, _prov = _create_session(os.path.join(_get_cache_dir(), rel), cpu_only=True)
        except Exception:
            return None
        globals()[target] = sess
        return sess


def _get_cpu_model():
    """CPU 回退的 backbone 会话（仅在 CUDA 推理异常时使用）"""
    return _get_cpu_session('text')


def _get_cpu_audio_model():
    return _get_cpu_session('audio')


def _get_cpu_vision_model():
    return _get_cpu_session('vision')


def _get_audio_model():
    """加载音频编码器 ONNX。返回 session 或 None。"""
    global _AUDIO_MODEL, _AUDIO_PROVIDER
    if _AUDIO_MODEL is not None:
        return _AUDIO_MODEL
    with _AUDIO_MODEL_INIT_LOCK:
        if _AUDIO_MODEL is not None:
            return _AUDIO_MODEL
        if not is_available() or not _ensure_downloaded():
            return None
        try:
            path = os.path.join(_get_cache_dir(), _AUDIO_ONNX)
            sess, providers = _create_session(path)
            _AUDIO_MODEL = sess
            _AUDIO_PROVIDER = providers
            return _AUDIO_MODEL
        except Exception:
            return None


def _get_vision_model():
    """加载视觉编码器 ONNX。返回 session 或 None。"""
    global _VISION_MODEL, _VISION_PROVIDER
    if _VISION_MODEL is not None:
        return _VISION_MODEL
    with _VISION_MODEL_INIT_LOCK:
        if _VISION_MODEL is not None:
            return _VISION_MODEL
        if not is_available() or not _ensure_downloaded():
            return None
        try:
            path = os.path.join(_get_cache_dir(), _VISION_ONNX)
            sess, providers = _create_session(path)
            _VISION_MODEL = sess
            _VISION_PROVIDER = providers
            return _VISION_MODEL
        except Exception:
            return None


def unload_models():
    """生成结束后主动卸载全部模型，释放 RAM/显存（下次使用懒加载重建）。"""
    global _MODEL, _AUDIO_MODEL, _VISION_MODEL, _MODEL_PROVIDER, _AUDIO_PROVIDER, _VISION_PROVIDER, _TOKENIZER
    global _CPU_MODEL, _CPU_AUDIO_MODEL, _CPU_VISION_MODEL
    _MODEL = None
    _AUDIO_MODEL = None
    _VISION_MODEL = None
    _CPU_MODEL = None
    _CPU_AUDIO_MODEL = None
    _CPU_VISION_MODEL = None
    _MODEL_PROVIDER = None
    _AUDIO_PROVIDER = None
    _VISION_PROVIDER = None
    _TOKENIZER = None
    gc.collect()
    try:
        import torch
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass
    gc.collect()


def release_encoder(kind):
    """卸载指定会话（保留其余会话），降低阶段切换时的显存占用。

    kind: 'text' | 'audio' | 'vision'。销毁会话会一并释放其 CUDA 内存池缓存；
    生成流程按 文本 → 封面 → 音频 顺序执行，每个阶段结束后释放当前会话，
    下一阶段按需重建（新会话 = 全新内存池），避免阶段间显存缓存叠加。
    """
    global _AUDIO_MODEL, _AUDIO_PROVIDER, _VISION_MODEL, _VISION_PROVIDER
    global _MODEL, _MODEL_PROVIDER, _CPU_MODEL
    if kind == 'text':
        _MODEL = None
        _MODEL_PROVIDER = None
        _CPU_MODEL = None
    elif kind == 'audio':
        _AUDIO_MODEL = None
        _AUDIO_PROVIDER = None
    elif kind == 'vision':
        _VISION_MODEL = None
        _VISION_PROVIDER = None
    gc.collect()


# ==================== 通用工具 ====================

def _l2_normalize(v):
    v = np.asarray(v, dtype=np.float32)
    n = float(np.linalg.norm(v))
    return v / n if n > 0 else v


def _finalize_ids(ids):
    """统一补齐 BOS/EOS（若 tokenizer 未自动添加）"""
    ids = list(ids)
    if not ids or ids[0] != _BOS_ID:
        ids = [_BOS_ID] + ids
    if ids[-1] != _EOS_ID:
        ids = ids + [_EOS_ID]
    return ids


def _run_backbone(input_ids, attention_mask, image_features=None, audio_features=None):
    """运行文本 backbone，返回 sentence_embedding (batch, 768)"""
    sess = _get_model()
    if sess is None:
        raise RuntimeError('无法加载 EmbeddingGemma 2 文本模型')
    empty = np.zeros((0, _HIDDEN_SIZE), dtype=np.float32)
    feeds = {
        'input_ids': np.asarray(input_ids, dtype=np.int64),
        'attention_mask': np.asarray(attention_mask, dtype=np.int64),
        'image_features': (np.asarray(image_features, dtype=np.float32)
                           if image_features is not None else empty),
        'video_features': empty,
        'audio_features': (np.asarray(audio_features, dtype=np.float32)
                           if audio_features is not None else empty),
    }
    try:
        out = sess.run(None, feeds)
    except Exception:
        cpu_sess = _get_cpu_model()
        if cpu_sess is None or cpu_sess is sess:
            raise
        out = cpu_sess.run(None, feeds)
    names = [o.name for o in sess.get_outputs()]
    return out[names.index('sentence_embedding')]


# ==================== 文本 Embedding ====================

_TEXT_PREFIX = 'task: sentence similarity | query: '


def _format_text(text):
    """加任务指令前缀（EmbeddingGemma 2 要求文本侧带 task prefix；已带前缀则不重复）"""
    t = (text or '').strip()
    if not t:
        return ''
    if t.startswith('task:') or t.startswith('title:'):
        return t
    return _TEXT_PREFIX + t


def build_song_text(song):
    """
    构建歌曲的文本表示，用于生成 embedding。

    格式: task: sentence similarity | query: title | artist | genre | year | 解析后的干净原文歌词前512字符
    （歌词解析在后端统一模块 lyrics_parser，去除标签/时间戳/翻译/制作信息后再截断）
    （对称相似度任务前缀：歌曲-歌曲相似、用户画像、情绪查询都在同一语义空间）
    """
    from services.lyrics_parser import extract_original_lyrics

    title = (song.get('title') or '').strip()
    artist = (song.get('artist') or '').strip()
    genre = (song.get('genre') or '').strip()
    year = str(song.get('year') or '').strip()
    raw_lyrics = (song.get('lyrics') or '').strip()
    lyrics = extract_original_lyrics(raw_lyrics)[:512] if raw_lyrics else ''

    parts = []
    if title:
        parts.append(title)
    if artist:
        parts.append(artist)
    if genre:
        parts.append(genre)
    if year and year != '0':
        parts.append(year)
    if lyrics:
        parts.append(lyrics)
    return _format_text(' | '.join(parts))


def _tokenize_texts(texts):
    """把文本列表编码成 (input_ids, attention_mask)，批内右侧 pad 到最长。"""
    tok = _get_tokenizer()
    if tok is None:
        raise RuntimeError('无法加载 EmbeddingGemma 2 tokenizer')
    encoded = [tok.encode(t) for t in texts]
    id_lists = [_finalize_ids(e.ids) for e in encoded]
    # 最短 8 tokens：CUDA EP 在极短序列（≤5）下 sliding-attention Reshape 会异常
    max_len = max(8, max(len(x) for x in id_lists))
    input_ids = np.full((len(id_lists), max_len), _PAD_ID, dtype=np.int64)
    attention_mask = np.zeros((len(id_lists), max_len), dtype=np.int64)
    for i, ids in enumerate(id_lists):
        input_ids[i, :len(ids)] = ids
        attention_mask[i, :len(ids)] = 1
    return input_ids, attention_mask


def encode_text(text):
    """将文本编码为 768 维向量（自动加任务前缀）"""
    input_ids, attention_mask = _tokenize_texts([_format_text(text)])
    embs = _run_backbone(input_ids, attention_mask)
    return _l2_normalize(embs[0])


def encode_songs_batch(songs, batch_size=32, progress_callback=None, use_cpu=False):
    """
    批量生成歌曲的文本 embedding 向量。

    Args:
        songs: list of dict
        batch_size: 编码批大小
        progress_callback: (current, total) 进度回调
        use_cpu: 兼容旧接口（模型统一由 provider 决定，忽略）

    Returns:
        list of numpy arrays
    """
    if not songs:
        return []
    texts = [build_song_text(s) for s in songs]
    total = len(texts)
    # 逐条推理（batch=1）：长歌词序列的激活显存峰值最低；文本 CUDA 单条约 40ms，890 首约 40s
    batch_size = 1
    results = []
    for i in range(0, total, batch_size):
        batch_texts = texts[i:i + batch_size]
        input_ids, attention_mask = _tokenize_texts(batch_texts)
        embs = _run_backbone(input_ids, attention_mask)
        for emb in embs:
            results.append(_l2_normalize(emb))
        if progress_callback:
            progress_callback(min(i + batch_size, total), total)
    return results


def embedding_to_blob(embedding):
    """将 numpy embedding 向量转换为二进制 BLOB"""
    return embedding.astype(np.float32).tobytes()


def blob_to_embedding(blob):
    """将二进制 BLOB 还原为 numpy embedding 向量"""
    return np.frombuffer(blob, dtype=np.float32)


# ==================== 音频 Embedding（EmbeddingGemma 2 音频编码器） ====================
#
# 音频编码器：USM 架构（2 层下采样卷积 + 12 层 Conformer），输入 16kHz 单声道 Mel 特征，
# 每 40ms 输出 1 个 512 维 soft token；soft token 送入文本 backbone 得到 768 维向量。
# 每首歌取最多 3 段 × 4 秒片段，逐段编码后 L2 归一化平均。

_AUDIO_SAMPLE_RATE = 16000
_AUDIO_CLIP_SECONDS = 4
_AUDIO_MAX_CLIPS = 2   # 2 段 × 4 秒（主歌/副歌各一段），兼顾质量与 CPU 编码耗时
_AUDIO_POSITION_SETS = {
    1: (0.5,),
    2: (0.25, 0.75),
    3: (0.2, 0.5, 0.8),
}
# Gemma4AudioFeatureExtractor 参数（来自模型 preprocessor_config.json）
_MEL_FRAME_LENGTH = 320   # 20ms @ 16kHz
_MEL_HOP_LENGTH = 160     # 10ms
_MEL_FFT_LENGTH = 512
_MEL_BINS = 128
_MEL_FLOOR = 1e-3
_MEL_FILTERS = None
_MEL_WINDOW = None


def _get_mel_tables():
    """懒加载 Mel 滤波器组与周期 Hann 窗（与 Gemma4AudioFeatureExtractor 一致，纯 numpy 实现避免 librosa 慢导入）"""
    global _MEL_FILTERS, _MEL_WINDOW
    if _MEL_FILTERS is None:
        n_bins = _MEL_FFT_LENGTH // 2 + 1
        fft_freqs = np.linspace(0.0, _AUDIO_SAMPLE_RATE // 2, n_bins)
        mel_min = 2595.0 * np.log10(1.0 + 0.0 / 700.0)
        mel_max = 2595.0 * np.log10(1.0 + 8000.0 / 700.0)
        mel_freqs = np.linspace(mel_min, mel_max, _MEL_BINS + 2)
        filter_freqs = 700.0 * (10.0 ** (mel_freqs / 2595.0) - 1.0)
        filter_diff = np.diff(filter_freqs)
        slopes = np.expand_dims(filter_freqs, 0) - np.expand_dims(fft_freqs, 1)
        down_slopes = -slopes[:, :-2] / filter_diff[:-1]
        up_slopes = slopes[:, 2:] / filter_diff[1:]
        _MEL_FILTERS = np.maximum(0.0, np.minimum(down_slopes, up_slopes)).astype(np.float32)
        n = np.arange(_MEL_FRAME_LENGTH)
        _MEL_WINDOW = (0.5 - 0.5 * np.cos(2 * np.pi * n / _MEL_FRAME_LENGTH)).astype(np.float32)
    return _MEL_FILTERS, _MEL_WINDOW


def _extract_mel(wav):
    """16kHz 单声道波形 → (T, 128) log-Mel 特征（semicausal padding，与官方一致）"""
    mel_filters, window = _get_mel_tables()
    x = np.pad(np.asarray(wav, dtype=np.float32), (_MEL_FRAME_LENGTH // 2, 0), mode='constant')
    frame_size = _MEL_FRAME_LENGTH + 1
    num_frames = (len(x) - frame_size) // _MEL_HOP_LENGTH + 1
    if num_frames <= 0:
        return None
    frames = np.lib.stride_tricks.sliding_window_view(x, frame_size)[::_MEL_HOP_LENGTH][:num_frames]
    frames = frames[:, :-1] * window
    spec = np.abs(np.fft.rfft(frames, n=_MEL_FFT_LENGTH, axis=-1))
    mel = np.log(spec @ mel_filters + _MEL_FLOOR)
    return mel.astype(np.float32)


def _get_audio_duration(file_path):
    """获取音频文件时长（秒），优先 soundfile，回退 librosa"""
    try:
        import soundfile as sf
        info = sf.info(file_path)
        return info.duration
    except Exception:
        try:
            import librosa
            return librosa.get_duration(path=file_path)
        except Exception:
            return None

def _clip_offsets(duration):
    """按百分比取样中心计算起点；短歌自动减少段数并尽量错开。"""
    clip = _AUDIO_CLIP_SECONDS
    if duration is None or duration <= 0:
        return [0.0]
    if duration <= clip:
        return [0.0]
    n = min(_AUDIO_MAX_CLIPS, max(1, int(duration // clip)))
    if n > 1 and duration <= n * clip + 1.0:
        step = (duration - clip) / (n - 1)
        return [round(i * step, 3) for i in range(n)]
    centers = _AUDIO_POSITION_SETS[n]
    offsets = []
    for center in centers:
        start = center * duration - clip / 2
        start = max(0.0, min(duration - clip, start))
        if all(abs(start - s) > 0.1 for s in offsets):
            offsets.append(round(start, 3))
    return offsets or [0.0]


def _load_audio_segment(file_path, offset, duration):
    """加载指定片段并转为 16kHz 单声道 float32，失败返回 None。

    优先 soundfile + scipy 重采样（避免 librosa 首次导入的数分钟开销），
    不支持的格式再回退 librosa（项目 bin 目录带 ffmpeg）。
    """
    target_samples = _AUDIO_SAMPLE_RATE * duration
    try:
        import soundfile as sf
        from scipy.signal import resample_poly
        info = sf.info(file_path)
        sr = info.samplerate
        start = int(round(max(0.0, offset) * sr))
        frames = int(round(duration * sr))
        data, _ = sf.read(file_path, start=start, frames=frames, dtype='float32', always_2d=False)
        if data.ndim > 1:
            data = data.mean(axis=1)
        if sr != _AUDIO_SAMPLE_RATE:
            g = math.gcd(_AUDIO_SAMPLE_RATE, sr)
            data = resample_poly(data, _AUDIO_SAMPLE_RATE // g, sr // g).astype(np.float32)
        if len(data) < target_samples:
            data = np.pad(data, (0, target_samples - len(data)))
        else:
            data = data[:target_samples]
        return data.astype(np.float32)
    except Exception:
        pass
    try:
        import librosa
        waveform, sr = librosa.load(
            file_path,
            sr=None,
            mono=True,
            duration=duration,
            offset=offset,
            res_type='kaiser_fast',
        )
        if sr != _AUDIO_SAMPLE_RATE:
            waveform = librosa.resample(
                waveform, orig_sr=sr, target_sr=_AUDIO_SAMPLE_RATE, res_type='kaiser_fast'
            )
        if len(waveform) < target_samples:
            waveform = np.pad(waveform, (0, target_samples - len(waveform)))
        else:
            waveform = waveform[:target_samples]
        return waveform.astype(np.float32)
    except Exception:
        return None


def _load_audio_clips(file_path):
    """加载一首歌的多个取样片段，返回 list[np.ndarray]（失败/无音频返回空列表）。"""
    try:
        duration = _get_audio_duration(file_path)
    except Exception:
        duration = None
    clips = []
    for offset in _clip_offsets(duration):
        waveform = _load_audio_segment(file_path, offset, _AUDIO_CLIP_SECONDS)
        if waveform is not None:
            clips.append(waveform)
    return clips


def _average_audio_embeddings(embeddings):
    """逐段 L2 归一化后取平均，再归一化（避免某段能量过大主导）。"""
    if not embeddings:
        return None
    stack = np.stack(embeddings).astype(np.float32)
    norms = np.linalg.norm(stack, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    mean = (stack / norms).mean(axis=0)
    norm = np.linalg.norm(mean)
    return mean / norm if norm > 0 else mean


def _encode_audio_waveform(wav):
    """单段 4 秒波形 → 768 维向量；失败返回 None。"""
    audio_sess = _get_audio_model()
    if audio_sess is None:
        return None
    mel = _extract_mel(wav)
    if mel is None or mel.shape[0] < 4:
        return None
    input_features = mel[None, :, :].astype(np.float32)
    input_features_mask = np.ones((1, mel.shape[0]), dtype=bool)
    audio_feeds = {
        'input_features': input_features,
        'input_features_mask': input_features_mask,
    }
    try:
        af = audio_sess.run(None, audio_feeds)[0]
    except Exception:
        cpu_audio = _get_cpu_audio_model()
        if cpu_audio is None or cpu_audio is audio_sess:
            return None
        af = cpu_audio.run(None, audio_feeds)[0]
    if af is None or af.shape[0] <= 0 or not np.isfinite(af).all():
        return None
    n = int(af.shape[0])
    ids = _finalize_ids([_BOA_ID] + [_AUDIO_TOKEN_ID] * n + [_EOA_ID])
    input_ids = np.array([ids], dtype=np.int64)
    attention_mask = np.ones_like(input_ids)
    emb = _run_backbone(input_ids, attention_mask, audio_features=af.astype(np.float32))[0]
    if not np.isfinite(emb).all():
        return None
    return _l2_normalize(emb)


def _encode_song_audio(file_path):
    """编码单首歌曲音频（多段平均），失败返回 None。"""
    clips = _load_audio_clips(file_path)
    if not clips:
        return None
    embs = []
    for wav in clips:
        emb = _encode_audio_waveform(wav)
        if emb is not None:
            embs.append(emb)
    return _average_audio_embeddings(embs) if embs else None


def encode_audio_batch(clips, batch_size=8, progress_callback=None):
    """
    批量生成音频 embedding（每首歌取多段，归一化后平均）。

    Args:
        clips: list of (song_id, file_path) tuples
        batch_size: 兼容旧接口（逐首处理）
        progress_callback: callable(done, total) 进度回调（按歌曲计数）

    Returns:
        list of (song_id, embedding_numpy_array_or_None)
    """
    total = len(clips)
    if total == 0:
        return []
    if _get_audio_model() is None or _get_model() is None:
        return [(sid, None) for sid, _ in clips]
    results = []
    for i, (song_id, file_path) in enumerate(clips):
        try:
            emb = _encode_song_audio(file_path)
        except Exception:
            emb = None
        results.append((song_id, emb))
        if progress_callback:
            progress_callback(i + 1, total)
    return results


def encode_single_audio(file_path):
    """编码单首歌曲的音频（多段平均），返回 numpy array 或 None"""
    if _get_audio_model() is None or _get_model() is None:
        return None
    return _encode_song_audio(file_path)


# ==================== 封面图像 Embedding（EmbeddingGemma 2 视觉编码器） ====================
#
# 视觉编码器：ViT（patch 16，280 soft tokens/图），封面预处理与 Gemma4ImageProcessor 一致：
# 保持宽高比缩放到 48 的倍数 → /255 → 切成 16x16 patch → 位置编码；soft token 送入 backbone。

_VISION_PATCH_SIZE = 16
_VISION_POOLING = 3
# 140 soft tokens（patches 1260）：显存峰值约为 280 预算的 1/3，封面语义质量仍可接受
_VISION_MAX_SOFT_TOKENS = 140
_VISION_MAX_PATCHES = _VISION_MAX_SOFT_TOKENS * _VISION_POOLING ** 2  # 1260


def _aspect_resize_size(height, width):
    """保持宽高比，计算不超过 patch 预算且为 pooling*patch 倍数的目标尺寸（与官方一致）"""
    patch = _VISION_PATCH_SIZE
    side_mult = _VISION_POOLING * patch
    max_patches = _VISION_MAX_PATCHES
    total_px = height * width
    target_px = max_patches * (patch ** 2)
    factor = math.sqrt(target_px / total_px)
    ideal_height = factor * height
    ideal_width = factor * width
    target_height = int(math.floor(ideal_height / side_mult)) * side_mult
    target_width = int(math.floor(ideal_width / side_mult)) * side_mult
    max_side_length = (max_patches // _VISION_POOLING ** 2) * side_mult
    if target_height == 0 and target_width == 0:
        target_height = side_mult
        target_width = side_mult
    elif target_height == 0:
        target_height = side_mult
        target_width = min(int(math.floor(width / height)) * side_mult, max_side_length)
    elif target_width == 0:
        target_width = side_mult
        target_height = min(int(math.floor(height / width)) * side_mult, max_side_length)
    return target_height, target_width


def _preprocess_cover(image_path):
    """封面图片 → (pixel_values, position_ids, num_soft_tokens)；失败返回 None。"""
    from PIL import Image
    with Image.open(image_path) as im:
        im = im.convert('RGB')
        w, h = im.size
        if w <= 0 or h <= 0:
            return None
        th, tw = _aspect_resize_size(h, w)
        resample = getattr(Image, 'Resampling', Image).BICUBIC
        im2 = im.resize((tw, th), resample)
        arr = np.asarray(im2, dtype=np.float32) / 255.0
    arr = arr.transpose(2, 0, 1)  # (3, H, W)
    patch = _VISION_PATCH_SIZE
    ph, pw = th // patch, tw // patch
    patches = arr.reshape(3, ph, patch, pw, patch).transpose(1, 3, 2, 4, 0).reshape(ph * pw, -1)
    grid_x, grid_y = np.meshgrid(np.arange(pw), np.arange(ph), indexing='xy')
    positions = np.stack([grid_x, grid_y], axis=-1).reshape(ph * pw, 2).astype(np.int64)
    num_patches = patches.shape[0]
    if num_patches > _VISION_MAX_PATCHES:
        return None
    pixel_values = np.zeros((1, _VISION_MAX_PATCHES, patch * patch * 3), dtype=np.float32)
    position_ids = np.full((1, _VISION_MAX_PATCHES, 2), -1, dtype=np.int64)
    pixel_values[0, :num_patches] = patches
    position_ids[0, :num_patches] = positions
    num_soft_tokens = num_patches // (_VISION_POOLING ** 2)
    if num_soft_tokens <= 0:
        return None
    return pixel_values, position_ids, num_soft_tokens


def _encode_cover(cover_path):
    """编码单张封面 → 768 维向量；失败返回 None。"""
    vision_sess = _get_vision_model()
    if vision_sess is None:
        return None
    try:
        prep = _preprocess_cover(cover_path)
    except Exception:
        return None
    if prep is None:
        return None
    pixel_values, position_ids, _num_soft = prep
    vision_feeds = {
        'pixel_values': pixel_values,
        'pixel_position_ids': position_ids,
    }
    try:
        imf = vision_sess.run(None, vision_feeds)[0]
    except Exception:
        cpu_vision = _get_cpu_vision_model()
        if cpu_vision is None or cpu_vision is vision_sess:
            return None
        imf = cpu_vision.run(None, vision_feeds)[0]
    if imf is None or imf.shape[0] <= 0 or not np.isfinite(imf).all():
        return None
    n = int(imf.shape[0])
    ids = _finalize_ids([_BOI_ID] + [_IMAGE_TOKEN_ID] * n + [_EOI_ID])
    input_ids = np.array([ids], dtype=np.int64)
    attention_mask = np.ones_like(input_ids)
    emb = _run_backbone(input_ids, attention_mask, image_features=imf.astype(np.float32))[0]
    if not np.isfinite(emb).all():
        return None
    return _l2_normalize(emb)


def encode_image_batch(items, progress_callback=None):
    """
    批量生成封面图像 embedding（同封面只编码一次）。

    Args:
        items: list of (song_id, cover_path) tuples
        progress_callback: callable(done, total) 进度回调

    Returns:
        list of (song_id, embedding_numpy_array_or_None)
    """
    total = len(items)
    if total == 0:
        return []
    if _get_vision_model() is None or _get_model() is None:
        return [(sid, None) for sid, _ in items]
    cache = {}
    results = []
    for i, (song_id, cover_path) in enumerate(items):
        emb = None
        if cover_path and os.path.isfile(cover_path):
            key = (cover_path, os.path.getmtime(cover_path))
            if key in cache:
                emb = cache[key]
            else:
                try:
                    emb = _encode_cover(cover_path)
                except Exception:
                    emb = None
                cache[key] = emb
        results.append((song_id, emb))
        if progress_callback:
            progress_callback(i + 1, total)
    return results
