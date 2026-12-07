# ---------- Stage 1: build the static site ----------
# Angular 22 needs Node 22.12+; Node 24 also ships npm 11 like your project
FROM node:24-alpine AS build
WORKDIR /app

# Same caching trick: install packages before copying the source
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build
# Output lands in /app/dist/book-manager-ui/browser

# ---------- Stage 2: serve it with nginx ----------
FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/book-manager-ui/browser /usr/share/nginx/html
EXPOSE 80