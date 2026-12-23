FROM node:22-alpine
RUN corepack enable
WORKDIR /app
ARG CACHEBUST=dev
COPY . .
RUN pnpm install --no-frozen-lockfile
EXPOSE 3002
CMD ["pnpm", "--filter", "@sparrow/gateway", "start"]
