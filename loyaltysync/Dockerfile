# syntax=docker/dockerfile:1.7
# LoyaltySync: one image, two roles (ROLE=api serves HTTP and the hosted pages; ROLE=worker runs the scheduler).
FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# headless Chromium for browser-agent recipes (the HEADLESS engine), in a fixed place every stage shares
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

FROM base AS build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
# the integration tests run recipes against the mock site in real headless Chromium (cached with the dependencies)
RUN npx playwright-core install --with-deps chromium && rm -rf /var/lib/apt/lists/*
COPY prisma ./prisma
RUN npx prisma generate
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npx nest build

FROM build AS test
COPY jest.config.js ./
COPY test ./test
COPY mock-site ./mock-site
COPY recipes ./recipes
ENV NODE_ENV=test
CMD ["sh", "-c", "npx jest --config jest.config.js --coverage && npx jest --config test/jest-integration.config.js --runInBand"]

FROM base AS runtime
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# playwright-core and headless Chromium: browser-agent recipes can run here (AGENT_DRIVER=playwright) or in the
# member's own browser through the local runner (sync-runner/)
RUN npm ci --omit=dev --no-audit --no-fund && npx playwright-core install --with-deps chromium && npm cache clean --force && rm -rf /var/lib/apt/lists/*
COPY prisma ./prisma
RUN npx prisma generate
COPY scripts ./scripts
COPY recipes ./recipes
COPY --from=build /app/dist ./dist
RUN chown -R node:node /app
USER node
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD node -e "if(process.env.ROLE==='worker')process.exit(0);fetch('http://127.0.0.1:'+(process.env.LS_PORT||4100)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "-c", "node scripts/ensure-db.js && npx prisma migrate deploy && node dist/main.js"]
