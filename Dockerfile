# Stage 1: Build static whisper-cli & fetch ggml-tiny model
FROM debian:bookworm-slim AS whisper-builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential cmake git curl ca-certificates && \
    rm -rf /var/lib/apt/lists/*

RUN git clone --depth 1 https://github.com/ggml-org/whisper.cpp.git /whisper && \
    cd /whisper && \
    cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON && \
    cmake --build build --target whisper-cli -j$(nproc) && \
    mkdir -p /models && \
    curl -fSL --retry 3 https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin -o /models/ggml-tiny.bin

# Stage 2: Official BgUtils BotGuard PO-Token server (Node 26 Bookworm Slim)
FROM brainicism/bgutil-ytdlp-pot-provider:2.0.2 AS bgutil

# Stage 3: Production runtime on Node 26 Bookworm Slim
FROM node:26-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg curl python3 python3-pip python-is-python3 ca-certificates libgomp1 \
    libcairo2 libpango-1.0-0 libpangocairo-1.0-0 libjpeg62-turbo libgif7 librsvg2-2 libpixman-1-0 && \
    python3 -m pip install --break-system-packages --no-cache-dir -U "yt-dlp[default]" bgutil-ytdlp-pot-provider && \
    rm -rf /var/lib/apt/lists/*

COPY --from=whisper-builder /whisper/build/bin/whisper-cli /usr/local/bin/whisper-cli
RUN chmod a+rx /usr/local/bin/whisper-cli

COPY --from=bgutil /app /bgutil

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY . .
COPY --from=whisper-builder /models/ggml-tiny.bin /app/models/ggml-tiny.bin

CMD ["node", "index.js"]
