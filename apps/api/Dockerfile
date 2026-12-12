FROM node:20-alpine
RUN corepack enable
WORKDIR /app
ARG CACHEBUST=dev
COPY . .
RUN pnpm install --no-frozen-lockfile
EXPOSE 3001
CMD ["pnpm", "--filter", "@sparrow/api", "start"]
