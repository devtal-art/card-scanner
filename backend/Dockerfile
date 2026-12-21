# The backend and its private OCR service in one container, for Render's free plan (see render.yaml).
# Build from the project's root folder: docker build -f backend/Dockerfile .
FROM node:24-bookworm-slim AS node
WORKDIR /srv
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci -w backend
COPY backend/tsconfig.json backend/tsconfig.build.json backend/
COPY backend/src backend/src
RUN npm run build -w backend && npm prune --omit=dev -w backend

FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 libgomp1 && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY backend/python-ocr/requirements.txt backend/python-ocr/
RUN pip install --no-cache-dir -r backend/python-ocr/requirements.txt
COPY backend/python-ocr backend/python-ocr
RUN python backend/python-ocr/download_models.py
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /srv/node_modules node_modules
COPY --from=node /srv/backend/dist backend/dist
COPY backend/package.json backend/
COPY backend/scripts/serve.sh backend/scripts/
# The last three keep memory use low.
ENV NODE_ENV=production HOST=0.0.0.0 PHOTO_STORAGE=database OCR_URL=http://127.0.0.1:8001 \
    MALLOC_ARENA_MAX=2 OPENBLAS_NUM_THREADS=1 NODE_OPTIONS=--max-old-space-size=160
USER nobody
CMD ["bash", "backend/scripts/serve.sh"]
