# Multi-stage Dockerfile for Railway deployment
# Default build is HTTP-first (fast, low RAM, no browser download).
# To enable optional Playwright Chromium fallback, build with:
#   docker build --build-arg INSTALL_PLAYWRIGHT=true -t leadharbor .

FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY . .
RUN npm run build

FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

ARG INSTALL_PLAYWRIGHT=false

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

# Optionally install Playwright + headless Chromium when requested
RUN if [ "$INSTALL_PLAYWRIGHT" = "true" ]; then \
      npm install --no-save playwright && \
      npx playwright install --with-deps chromium; \
    fi

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/tests ./tests

RUN mkdir -p /app/data

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server.js"]
