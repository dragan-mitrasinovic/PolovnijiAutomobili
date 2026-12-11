# PolovnijiAutomobili as a single container: the API, the collector, the live stream and the built web app on one
# port (3000). A TLS-terminating reverse proxy (Coolify's Caddy) forwards the domain to it. Data lives in /data.

# Full image, so native devDependencies install without extra packages. A failing check fails the deploy.
# No install scripts, as in .npmrc (not copied: its release-age limit must not block urgent security updates).
FROM node:26.14.0 AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run typecheck && npm test && npm run build

# The server bundle is dependency-free (SQLite is the built-in node:sqlite), so no node_modules here.
FROM node:26.14.0-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DB_PATH=/data/polovnijiautomobili.db BACKUP_DIR=/data/backups STATIC_DIR=/app/web
WORKDIR /app
RUN mkdir -p /data && chown node:node /data
COPY --from=build /src/dist/server /app/server
COPY --from=build /src/dist/web /app/web
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "server/index.mjs"]
