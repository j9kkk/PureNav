# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS runtime

ENV NODE_ENV=production \
    PURE_DATA_DIR=/data \
    PORT=8080 \
    HOST=0.0.0.0

WORKDIR /app

COPY --chown=node:node package.json server.js ./
COPY --chown=node:node public ./public

RUN mkdir -p /data && chown -R node:node /data /app

USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
