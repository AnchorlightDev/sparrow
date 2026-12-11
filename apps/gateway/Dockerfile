FROM node:20-alpine
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --no-frozen-lockfile
EXPOSE 3002
CMD ["pnpm", "--filter", "@sparrow/gateway", "start"]
