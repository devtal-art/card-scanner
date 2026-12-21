# The backend and its private OCR service in one container. Render finds this file by itself when Root Directory is "backend".
FROM node:24-bookworm-slim AS node
WORKDIR /srv
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src src
RUN npm run build && npm prune --omit=dev

FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 libgomp1 && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY python-ocr/requirements.txt python-ocr/
RUN pip install --no-cache-dir -r python-ocr/requirements.txt
COPY python-ocr python-ocr
RUN python python-ocr/download_models.py
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /srv/node_modules node_modules
COPY --from=node /srv/dist dist
COPY package.json ./
COPY scripts/serve.sh scripts/

# Settings that are the same for everyone. Passwords and secrets are entered in Render.
# TRUST_PROXY counts Vercel, Cloudflare and Render, so that sign-in limits apply to each visitor.
ENV NODE_ENV=production HOST=0.0.0.0 PHOTO_STORAGE=database OCR_URL=http://127.0.0.1:8001 COOKIE_SECURE=true TRUST_PROXY=3
# Keep memory use low enough for the free plan.
ENV MALLOC_ARENA_MAX=2 OPENBLAS_NUM_THREADS=1 NODE_OPTIONS=--max-old-space-size=160
USER nobody
CMD ["bash", "scripts/serve.sh"]
