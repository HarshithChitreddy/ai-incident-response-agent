FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginx:alpine
# nginx fills in ${BACKEND} at startup and leaves its own $variables alone
ENV BACKEND=backend:8000 NGINX_ENVSUBST_FILTER=BACKEND
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
