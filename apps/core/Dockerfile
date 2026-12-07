FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    make \
    g++ \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

WORKDIR /app

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/tsconfig.json ./packages/contracts/
COPY apps/core/package.json apps/core/tsconfig.json ./apps/core/

RUN pnpm install --frozen-lockfile || pnpm install

COPY packages/contracts/src ./packages/contracts/src
COPY apps/core/src ./apps/core/src

RUN pnpm -r build

ENV NODE_ENV=production
CMD ["node", "apps/core/dist/index.js"]
