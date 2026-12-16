# syntax=docker/dockerfile:1.7

FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# Every stage runs the Prisma CLI: no update check, no telemetry (#524).
ENV CHECKPOINT_DISABLE=1
# The lockfile, exactly: an image built today and one built next month hold
# the same dependencies.
RUN npm ci --ignore-scripts

FROM node:24-alpine AS build
WORKDIR /app
ENV CHECKPOINT_DISABLE=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# npm run build generates the Prisma client into src/generated from the
# schema, then compiles it with the rest into dist/ (ADR 1071), and copies the
# PDF fonts beside dist/ (ADR 0039). Then the dev dependencies go (the
# compiler, tsx, tailwind, the types); the client is in dist/, so the prune
# cannot take it. The built-in database is for `npm start` (ADR 0054);
# compose runs its own Postgres.
RUN npm run build \
 && npm prune --omit=dev \
 && rm -rf node_modules/embedded-postgres node_modules/@embedded-postgres

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV CHECKPOINT_DISABLE=1
# The three CLI engines (docs/ai-engines.md), pinned for the same reason as
# the lockfile. Bump them together, after a Test on /settings → AI engine.
ARG CLAUDE_CODE_VERSION=2.1.274
ARG GEMINI_CLI_VERSION=0.61.0
ARG CODEX_VERSION=0.157.1
RUN apk add --no-cache tini \
 && npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@google/gemini-cli@${GEMINI_CLI_VERSION}" "@openai/codex@${CODEX_VERSION}"
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Static assets served by the dashboard (keyword matcher for /jobs/:id/target).
COPY --from=build /app/src/web/public ./src/web/public
COPY --from=build /app/prisma ./prisma
# The Prisma CLI's config, for manual use only (migrate dev, diff, status, resolve; generate). No start runs the CLI (ADR 1071).
COPY --from=build /app/prisma.config.ts ./prisma.config.ts
COPY --from=build /app/package.json ./package.json
USER node
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/index.js"]
