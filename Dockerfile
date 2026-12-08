FROM node:24-alpine
WORKDIR /app
COPY package.json guide.html try.html try.js ./
COPY server server
COPY src src
COPY icons icons
ENV NODE_ENV=production DATA_DIR=/data PORT=3000
EXPOSE 3000
# Hosts mount the disk as root, so hand it to the unprivileged user before starting.
CMD ["sh", "-c", "mkdir -p /data && chown -R node /data && exec su node -s /bin/sh -c 'exec node server/index.js'"]
