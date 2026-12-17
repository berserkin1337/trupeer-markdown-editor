# Folio

Folio is a standalone Markdown editor with in-document screenshot editing and background PDF export.

## Start the app

Use Node.js 22.12 or later. From the repository root, run `npm run setup` once to install the locked dependencies and Chromium. Start the app with this command.

```sh
npm run dev
```

Open [Folio in the browser](http://localhost:5173). The API runs on port 4000 and imports the three supplied samples on first launch. `npm run build` followed by `npm start` serves the built editor and API together on port 4000.

Set `FOLIO_CLIENT_PORT` or `PORT` to use a different editor or API port.

## Architecture and tradeoffs

- **Editor.** React and TipTap provide a single rich editing surface and serialize documents to Markdown. Autosave keeps a recovery copy in the current browser tab until the server acknowledges the write. If the server changed independently, the editor offers both versions through the recovery controls.
- **Several tabs.** Saving in one tab updates the others through `BroadcastChannel`, and a tab also checks for newer versions when it regains focus. A tab with unsaved edits keeps them and asks which copy to use.
- **Version history.** Each version stores the title, Markdown, and screenshot edits, and restoring one brings back all three. Autosaves within five minutes of the previous version share one entry. Restores, screenshot edits, conflicting saves, and the last save before a pause always keep their own.
- **Persistence.** Hono serves the document and image APIs. SQLite stores Markdown, image metadata, and export jobs. Original image files stay on disk, and crop and annotation coordinates stay separate and reversible. The local storage design keeps setup small and places the API and workers on one host.
- **PDF export.** The API saves the current document and screenshot edits as a snapshot and queues the job in SQLite. Two separate Chromium workers render jobs by default. A claim lease lets another worker recover interrupted jobs, and the current lease holder publishes the result. The editor stays usable while the queue runs.
- **Rendering.** Chromium prints Markdown as selectable text and uses the same canvas renderer as the editor for screenshots. Print layout keeps each image together and scales tall screenshots to fit. Fixed page settings and fonts within the same worker environment make repeat exports consistent.

Run `npm test --prefix server` for the API and queue regression tests and `npm run test:reload` for the Chromium draft recovery checks. Browser verification also covered screenshot edits after server restart and a burst of ten exports recovered across a restart. See the [server README](server/README.md) for worker and storage settings.

## Current limits

External image links export as alt text. Upload images to include their pixels in the PDF. Exported files stay in the local data directory, and draft recovery works within the browser tab that made the edits.
