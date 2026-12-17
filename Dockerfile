FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY client/package.json client/package-lock.json client/
COPY server/package.json server/package-lock.json server/
RUN npm ci --prefix client && npm ci --prefix server
COPY client client
COPY server server
RUN npm run build --prefix client && npm run build --prefix server && npm prune --omit=dev --prefix server

FROM node:24-bookworm-slim
WORKDIR /app/server
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4000 FOLIO_DATA_DIR=/data
COPY --from=build /app/server/package.json ./
COPY --from=build /app/server/node_modules node_modules
# PDF exports run headless Chromium, which also needs system libraries and fonts.
RUN node_modules/.bin/playwright install --with-deps --only-shell chromium && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/server/dist dist
COPY --from=build /app/client/dist ../client/dist
COPY samples ../samples
# Mount a persistent volume at /data. It holds the SQLite database, uploads, and PDFs.
EXPOSE 4000
CMD ["node", "dist/index.js"]
