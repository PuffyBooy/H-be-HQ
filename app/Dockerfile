FROM node:24-alpine
RUN apk add --no-cache git \
 && mkdir -p /data /srv/www \
 && chown node:node /data /srv/www
WORKDIR /app
COPY . .
USER node
ENV DATEN=/data WWW=/srv/www PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
