FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force && mkdir /data && chown node:node /data && chmod 700 /data
COPY lib/ lib/
COPY vendor/ vendor/
COPY src/ src/
COPY web/ web/
COPY LICENSE NOTICE ./
ENV NODE_ENV=production HOST=0.0.0.0 DATA_DIR=/data
USER node
EXPOSE 8080 8787
HEALTHCHECK --interval=20s --timeout=4s --start-period=5s --retries=3 \
  CMD ["node","-e","fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1))"]
CMD ["node", "src/main.mjs"]
