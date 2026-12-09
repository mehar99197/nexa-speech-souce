FROM nvidia/cuda:12.4.1-cudnn-runtime-ubuntu22.04

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    NEXA_MODEL_CACHE=/models

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip ffmpeg libsndfile1 git curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace
COPY requirements.txt ./
RUN pip3 install --no-cache-dir -r requirements.txt

COPY app ./app

# Zero inbound ports required: outbound HTTPS worker lease loop to Control API + R2
# The run loop touches /tmp/nexaspeech-worker-alive each iteration; the
# healthcheck fails if the loop stalls for > 120 s (container stays up and
# restarts via the orchestrator's restart policy, never exits on its own).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python3 -c "import os,time; p='/tmp/nexaspeech-worker-alive'; exit(0 if os.path.exists(p) and time.time()-os.path.getmtime(p)<120 else 1)"
CMD ["python3", "-m", "app.worker"]
