FROM node:22-alpine
RUN corepack enable
WORKDIR /app
ARG CACHEBUST=dev
COPY . .
RUN pnpm install --no-frozen-lockfile
EXPOSE 3001
# Bring the database up to date first. Safe to run every time.
CMD ["sh", "-c", "pnpm --filter @sparrow/db push && exec pnpm --filter @sparrow/api start"]
