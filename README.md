# Folio

Folio is a standalone Markdown editor with in-document screenshot editing and background PDF export.

## Start the app

You need Node.js 22.12 or later. From the repository root, run:

```sh
npm start
```

Then open [http://localhost:4000](http://localhost:4000). The first run installs the dependencies and Chromium, which can take a few minutes. It also imports the three supplied samples. Set `PORT` to use a different port.

To work on the code, use `npm run dev` instead. It reloads on changes and serves the editor at [http://localhost:5173](http://localhost:5173) with the API on port 4000. Set `FOLIO_CLIENT_PORT` or `PORT` to change them.

## Architecture and tradeoffs

- **Editor.** React and TipTap provide a single rich editing surface and serialize documents to Markdown. Autosave keeps a recovery copy in the current browser tab until the server acknowledges the write. If the server changed independently, the editor offers both versions through the recovery controls.
- **Several tabs.** Saving in one tab updates the others through `BroadcastChannel`, and a tab also checks for newer versions when it regains focus. A tab with unsaved edits keeps them and asks which copy to use.
- **Version history.** Each version stores the title, Markdown, and screenshot edits, and restoring one brings back all three. Autosaves within five minutes of the previous version share one entry. Restores, screenshot edits, conflicting saves, and the last save before a pause always keep their own.
- **Persistence.** Hono serves the document and image APIs. SQLite stores Markdown, image metadata, and export jobs. Original image files stay on disk, and crop and annotation coordinates stay separate and reversible. The local storage design keeps setup small and places the API and workers on one host.
- **PDF export.** The API saves the current document and screenshot edits as a snapshot and queues the job in SQLite. Two separate Chromium workers render jobs by default. A claim lease lets another worker recover interrupted jobs, and the current lease holder publishes the result. The editor stays usable while the queue runs.
- **Rendering.** Chromium prints Markdown as selectable text and uses the same canvas renderer as the editor for screenshots. Print layout keeps each image together and scales tall screenshots to fit. Fixed page settings and fonts within the same worker environment make repeat exports consistent.

Run `npm test` for everything: Markdown round trips, the API and export queue, and browser checks for typing, draft recovery, version history, and tab sync. The [API reference](API.md) lists every endpoint. See the [server README](server/README.md) for worker and storage settings.

## Current limits

External image links export as alt text. Upload images to include their pixels in the PDF. Exported files stay in the local data directory, and draft recovery works within the browser tab that made the edits.

## What I'd improve next

- **Storage cleanup.** Expire old exports, and remove images that no document or saved version uses.
- **Merging conflicts.** Show the differences between two copies and merge edits that don't overlap, instead of asking the user to choose one.
- **PDF page breaks.** Avoid leaving a single code line or table row alone at the bottom of a page.
- **External images.** Copy linked images into local storage when they are added, so they appear in the PDF and exports stay repeatable.
