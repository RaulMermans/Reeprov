# Reeprov container: private by default, isolated demo on credential-free Cloud Run.
FROM node:22-alpine AS builder
RUN apk add --no-cache libc6-compat
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production
RUN npm run build && mkdir -p .next/standalone/.next && cp -R .next/static .next/standalone/.next/static && if [ -d public ]; then cp -R public .next/standalone/public; fi
# The image runs the build; it does not need what made it.
RUN rm -rf .next/cache && npm prune --omit=dev

FROM node:22-alpine AS runner
RUN apk add --no-cache libc6-compat && addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs
WORKDIR /app
COPY --from=builder --chown=nextjs:nodejs /app /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV REEPROV_MODE=self_hosted
ENV REEPROV_HOME=/home/nextjs/.reeprov
ENV REEPROV_STORE_DIR=/home/nextjs/.reeprov
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
RUN mkdir -p /home/nextjs/.reeprov && chown -R nextjs:nodejs /home/nextjs/.reeprov
VOLUME ["/home/nextjs/.reeprov"]
USER nextjs
EXPOSE 3000 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1
CMD ["sh", "scripts/container-entrypoint.sh"]
