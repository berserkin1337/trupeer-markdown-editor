# Folio API

The Hono server implements the [HTTP API](../API.md). It stores Markdown and image metadata in SQLite and keeps the original bytes of each image on disk.

## Run from the repository root

Use Node.js 22.12 or later for the full app. Node.js 24 is the version tested here.

```sh
npm run dev
```

The first run installs the dependencies and Chromium. The editor opens at `http://localhost:5173`, and Vite forwards API requests to the server on port `4000`. The server imports the three sample documents and their screenshots on first launch.

## Serve the built client and API together

```sh
npm start
```

Open `http://localhost:4000`. To run the server alone, use `npm run dev --prefix server`. Run `npm test --prefix server` to check seeding, persistence, request validation, concurrent writes, and export recovery.

The browser checks (`npm run test:reload` in the project root) use Chromium. To run them in Firefox or in WebKit, Safari's engine, install the browser once with `npx playwright install firefox webkit` in `server`, then set `FOLIO_TEST_BROWSER=firefox` or `FOLIO_TEST_BROWSER=webkit`.

## PDF exports

Use **Export PDF** to queue a snapshot of the saved document. Open **PDF exports** in the toolbar to track jobs and download completed files.

SQLite stores export state. Snapshot files and finished PDFs live under `server/data/exports/`. Jobs survive restarts, and an expired worker claim can be reclaimed by another worker. Two separate worker processes run by default, each rendering one PDF at a time. `FOLIO_EXPORT_WORKERS` sets the number the API starts. Set it to `0` when starting workers separately with `npm run worker --prefix server` after building. Point each worker at the same `FOLIO_DATA_DIR` on the same host.

Use `FOLIO_CHROMIUM_PATH` to select a local Chromium executable. The renderer uses the same canvas code as the editor for stored screenshots. External image URLs appear as alt text in the PDF. Upload those images into the document to include their pixels.

## Storage

- `server/data/folio.sqlite` holds documents, image metadata, and edit state.
- `server/data/uploads/` holds the original image files.
- `FOLIO_DATA_DIR` overrides the storage directory. Keep both the SQLite database and uploads on the same persistent volume when deploying in a container.
- `HOST` and `PORT` override the default bind address of `127.0.0.1:4000`.
- `FOLIO_PASSWORD` requires a password, with the username `folio`, for everything except `/api/health`. Set it whenever the server is reachable from the internet.

Image uploads accept PNG, JPEG, WebP, and GIF. The multipart request limit is 50 MiB and the JSON request limit is 8 MiB. Deleting a document detaches its images so references in other documents still resolve. Deleting an image through its endpoint removes its metadata and original file.
