FROM docker.io/node:lts-alpine
LABEL org.opencontainers.image.source="https://github.com/netwerk-digitaal-erfgoed/services"

WORKDIR /app

# The build bundles all dependencies into main.js.
COPY dist/main.js .

USER node
CMD [ "node", "main.js" ]
