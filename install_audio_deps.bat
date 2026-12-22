@echo off
chcp 65001 >nul
echo ===== 安装 AI 音频特征依赖（EmbeddingGemma 2） =====
echo.
echo 依赖列表:
echo   - librosa       : 音频加载与处理
echo   - soundfile     : 音频文件读写
echo   - onnxruntime-gpu: ONNX 推理（CUDA，不可用时自动回退 CPU）
echo.
echo 说明: EmbeddingGemma 2 模型权重由应用首次使用时自动下载，无需手动导出 ONNX。
echo.

echo [1/1] 安装依赖...
D:\Download\Tools\Python\Python313\python.exe -m pip install librosa soundfile onnxruntime-gpu -i https://pypi.tuna.tsinghua.edu.cn/simple --trusted-host pypi.tuna.tsinghua.edu.cn

echo.
echo [验证] 检查安装...
D:\Download\Tools\Python\Python313\python.exe -c "import librosa; import soundfile; import onnxruntime; print('所有依赖安装成功! providers:', onnxruntime.get_available_providers())"

if errorlevel 1 (
  echo.
  echo ===== 安装可能不完整，请手动检查 =====
) else (
  echo.
  echo ===== 安装完成！=====
)

pause
