FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build
FROM nginx:alpine
ENV NGINX_PORT=80 \
    CORE_UPSTREAM=core-engine:8080 \
    NGINX_ENVSUBST_FILTER="^(NGINX_PORT|CORE_UPSTREAM)$"
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80 3000
