# Build context là root monorepo: docker build -f apps/upload-gc-worker/Dockerfile .
FROM registry.access.redhat.com/hi/nodejs:26-builder AS build

USER 0
WORKDIR /app

# Node 26 không còn Corepack; ảnh Red Hat chỉ ship npm. Cài pnpm từ / để tránh
# devEngines.packageManager (npm bị EBADDEVENGINES nếu chạy trong /app).
RUN cd / && npm install -g pnpm@12.21.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/embed-worker/package.json ./apps/embed-worker/package.json
COPY apps/ai-backend/package.json ./apps/ai-backend/package.json
COPY apps/upload-gc-worker/package.json ./apps/upload-gc-worker/package.json
COPY apps/embed-worker/native-runtime/package.json ./apps/embed-worker/native-runtime/package.json
RUN pnpm install --frozen-lockfile --filter upload-gc-worker-node...

COPY . .
RUN pnpm --filter upload-gc-worker-node build

FROM registry.access.redhat.com/hi/nodejs:26

WORKDIR /app

ENV NODE_ENV=production

# Toàn bộ dependency đã bundle vào dist/ (xem vite.config pack.alwaysBundle).
COPY --from=build --chown=65532:0 /app/apps/upload-gc-worker/dist ./dist

USER 65532

CMD ["node", "dist/main.mjs"]
