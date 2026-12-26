FROM node:24-alpine
RUN apk add --no-cache git docker-cli docker-cli-buildx \
 && mkdir -p /data /srv/www /srv/arbeit \
 && chown node:node /data /srv/www /srv/arbeit
WORKDIR /app
COPY . .
USER node
ENV DATEN=/data WWW=/srv/www PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
