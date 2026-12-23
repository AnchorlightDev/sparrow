# Build: compile the service, and collect only the packages it needs to run.
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /app
ARG CACHEBUST=dev
COPY . .
RUN pnpm install --frozen-lockfile
RUN node scripts/bundle.mjs /out/dist apps/api/src/index.ts packages/db/src/push.ts \
 && rm -rf node_modules apps/*/node_modules packages/*/node_modules \
 && pnpm install --prod --frozen-lockfile --ignore-scripts --config.node-linker=hoisted --filter "@sparrow/api..." \
 && rm -rf node_modules/@sparrow && mv node_modules /out/node_modules

# Run: no build tools or package managers, so there is less to attack and patch.
FROM node:22-alpine
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules /opt/yarn* /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
EXPOSE 3001
# Bring the database up to date first. Safe to run every time.
CMD ["sh", "-c", "node dist/push.mjs && exec node dist/index.mjs"]
