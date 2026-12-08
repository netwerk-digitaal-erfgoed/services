FROM docker.io/node:lts-alpine
LABEL org.opencontainers.image.source="https://github.com/netwerk-digitaal-erfgoed/services"

ENV HOST=0.0.0.0

WORKDIR /app

# The build bundles all dependencies into main.js.
COPY dist/main.js .

USER node
CMD [ "node", "main.js" ]
