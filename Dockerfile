# 《審判庭棋局》backend — zero dependencies, multi-arch (ARM64 + x86_64).
# node:24-alpine is published for both architectures; no native builds needed
# because the server only uses Node built-ins (node:sqlite included).
FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY web ./web
COPY scripts ./scripts

# Build the web bundle inside the image so it always matches the engine.
RUN node scripts/build-web.mjs \
  && mkdir -p /app/data \
  && chown -R node:node /app

USER node
ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/app/data/chessforark.db
EXPOSE 3000
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.ts"]
