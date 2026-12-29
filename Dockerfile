FROM node:lts-alpine AS build

WORKDIR /usr/src/app

RUN npm install --ignore-scripts -g pnpm@10.12.1

COPY package.json ./
COPY pnpm-lock.yaml ./
COPY .npmrc ./

RUN pnpm i --ignore-scripts --frozen-lockfile

COPY src ./src
COPY tsconfig.app.json tsconfig.json tsconfig.spec.json ./
COPY angular.json ./

RUN pnpm build --base-href=/admin/

FROM nginx/nginx-unprivileged:mainline-alpine-slim AS runtime

# Upgrade the base image
USER root
RUN apk update && apk upgrade --no-cache
USER 101

WORKDIR /usr/share/nginx/html

COPY nginx/nginx.conf /etc/nginx/conf.d/default.conf

COPY --from=build /usr/src/app/dist/admin/browser ./admin

EXPOSE 1080

# Copy the merged runtime filesystem so replaced packages from base layers are not shipped.
FROM scratch AS production

COPY --from=runtime / /

ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
WORKDIR /usr/share/nginx/html
USER 101

EXPOSE 8080 1080
STOPSIGNAL SIGQUIT
ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]
