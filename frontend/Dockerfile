FROM node:22-bookworm-slim AS build
WORKDIR /ui
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html tsconfig.json ./
COPY src/ src/
RUN npm run typecheck && npm run build

FROM nginxinc/nginx-unprivileged:stable-alpine
COPY --chmod=755 auth-config.sh /docker-entrypoint.d/25-bank-auth-config.sh
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /ui/dist/ /usr/share/nginx/html/
EXPOSE 8080 8082 8083
