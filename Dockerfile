ARG VITE_API_URL=http://localhost:4000

FROM node:22-alpine AS build
ARG VITE_API_URL
WORKDIR /app
RUN apk add --no-cache openssl
# Keep local secrets out of the image; runtime services receive env vars from Compose.
COPY . .
ENV DATABASE_URL=postgresql://devmesh:devmesh_local_password@postgres:5432/devmesh?schema=public
ENV VITE_API_URL=${VITE_API_URL}
RUN npm ci
RUN npm run db:generate
RUN npm run build

FROM build AS api
ENV NODE_ENV=production
USER node
CMD ["npm", "run", "start", "--workspace", "@devmesh/api"]

FROM build AS worker
ENV NODE_ENV=production
USER node
CMD ["npm", "run", "start", "--workspace", "@devmesh/worker"]

# Serve the compiled dashboard with Nginx; Vite's preview server is for local preview only.
FROM nginx:stable-alpine AS web
ENV NGINX_ENVSUBST_FILTER=^API_ORIGIN$
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
COPY deploy/nginx-web.conf.template /etc/nginx/templates/default.conf.template
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
