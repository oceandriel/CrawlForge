# ---------- stage 1: build the TypeScript frontend ----------
FROM node:20-alpine AS web

WORKDIR /build
COPY package.json tsconfig.json ./
RUN npm install --no-audit --no-fund
COPY web/src ./web/src
RUN npm run build

# ---------- stage 2: python runtime (standard library only) ----------
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    CRAWLFORGE_HOST=0.0.0.0 \
    CRAWLFORGE_PORT=8080 \
    CRAWLFORGE_DATA=/data \
    CRAWLFORGE_RUN_TIMEOUT=600 \
    CRAWLFORGE_MAX_ITEMS=50

WORKDIR /app

COPY app.py ./
COPY core ./core
COPY web/index.html web/styles.css ./web/
COPY --from=web /build/web/assets ./web/assets

RUN useradd --create-home --uid 10001 crawler \
    && mkdir -p /data \
    && chown -R crawler:crawler /data /app

USER crawler
VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=8s --retries=3 \
    CMD python -c "import os,urllib.request;urllib.request.urlopen('http://127.0.0.1:%s/api/health'%os.environ.get('CRAWLFORGE_PORT','8080'),timeout=4)" || exit 1

CMD ["python", "app.py"]
