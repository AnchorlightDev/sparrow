FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /app
ARG CACHEBUST=dev
COPY . .
RUN pnpm install --frozen-lockfile
ARG VITE_API_URL
ARG VITE_GATEWAY_URL
ENV VITE_API_URL=$VITE_API_URL
ENV VITE_GATEWAY_URL=$VITE_GATEWAY_URL
ARG VITE_COMMIT
ARG VITE_VERSION
ENV VITE_COMMIT=$VITE_COMMIT
ENV VITE_VERSION=$VITE_VERSION
RUN pnpm --filter @sparrow/web build

# Runs without root, for hosts that drop container privileges. Listens on 8080.
FROM nginxinc/nginx-unprivileged:alpine
USER root
RUN apk upgrade --no-cache
USER nginx
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
# app (SPA) at /app, marketing site at /site (brand assets from public, then site overlay)
COPY --from=build /app/apps/web/dist /usr/share/nginx/html/app
COPY apps/web/public/ /usr/share/nginx/html/site/
COPY apps/web/site/ /usr/share/nginx/html/site/
EXPOSE 8080
