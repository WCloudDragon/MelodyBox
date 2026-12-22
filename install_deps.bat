@echo off
echo [1/3] Installing tokenizers + pillow + langdetect...
D:\Download\Tools\Python\Python313\python.exe -m pip install tokenizers pillow langdetect -i https://pypi.tuna.tsinghua.edu.cn/simple --trusted-host pypi.tuna.tsinghua.edu.cn
echo.
echo [2/3] Installing onnxruntime-gpu (CUDA)...
D:\Download\Tools\Python\Python313\python.exe -m pip install onnxruntime-gpu -i https://pypi.tuna.tsinghua.edu.cn/simple --trusted-host pypi.tuna.tsinghua.edu.cn
echo.
echo [3/3] Installing CUDA runtime libs + audio deps...
D:\Download\Tools\Python\Python313\python.exe -m pip install nvidia-cuda-runtime-cu12 nvidia-cublas-cu12 nvidia-cudnn-cu12 nvidia-cufft-cu12 nvidia-cuda-nvrtc-cu12 nvidia-nvjitlink-cu12 librosa soundfile -i https://pypi.tuna.tsinghua.edu.cn/simple --trusted-host pypi.tuna.tsinghua.edu.cn
echo.
echo All done. Restart backend to apply.
pause >nul
