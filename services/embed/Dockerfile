FROM python:3.12-slim
# torch cpu-only keeps the image small; weights (3GB bf16) live on the mounted
# volume at /data/hf — survives redeploys, no re-download.
ENV HF_HOME=/data/hf \
    PYTHONUNBUFFERED=1 \
    OMP_NUM_THREADS=4 \
    TOKENIZERS_PARALLELISM=false
WORKDIR /app
RUN pip install --no-cache-dir \
    torch==2.5.1 --index-url https://download.pytorch.org/whl/cpu && \
    pip install --no-cache-dir \
    transformers==4.47.1 safetensors==0.4.5 numpy==1.26.4 \
    fastapi==0.115.6 uvicorn==0.32.1 huggingface_hub==0.26.5 psutil==6.1.0
COPY server.py reference-vectors.json ./
EXPOSE 8090
# weights download happens once into the volume on first boot (~3GB, a few
# minutes), subsequent boots are warm.
HEALTHCHECK --interval=30s --timeout=10s --start-period=900s --retries=5 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8090/healthz', timeout=8).status==200 else 1)"
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8090", "--workers", "1"]
