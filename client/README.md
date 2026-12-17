# Folio — Markdown & Screenshot Editor (client)

Folio includes a single-surface WYSIWYG Markdown editor, a canvas screenshot editor, and background
PDF exports when connected to the server. A typed in-browser mock supports standalone frontend development.

## Run it

```bash
cd client
npm install
npm run dev        # http://localhost:5173
```

Other scripts:

```bash
npm run typecheck  # tsc --noEmit (strict)
npm run build      # tsc --noEmit && vite build → client/dist
npm run preview    # serve the production build on :4173
```

The root `npm run dev` command starts both the editor and the real API. To connect a separately running server on port 4000 from `client/`, use the real API flag.

```bash
USE_REAL_API=1 npm run dev
```

That switches `src/api.ts` from the mock to `src/httpApi.ts` (same interface) and turns on the
Vite `/api` → `http://localhost:4000` proxy in `vite.config.ts`. By default no proxy is registered
because nothing calls `/api` over the network.

## What's in the app

- **Sidebar** — document list (newest updated first, relative time), _New document_ (`⌘/Ctrl+N`),
  hover delete with confirmation, mobile drawer.
- **WYSIWYG editor** — TipTap v2 + `tiptap-markdown`. Inline formatting as you type (markdown input
  rules for headings, lists, quotes, code fences, …) and markdown serialization for persistence.
  Toolbar: H1–H3, bullet / numbered / checklist lists, bold, italic, inline code, link popover,
  blockquote, code block, 3×3 table (+ contextual row/column/table controls), image upload.
  In the compact toolbar, Format opens the formatting tools. Image, table, and save status stay visible.
  Placeholder text is shown while a document is empty.
- **Images** — custom block node rendered by `components/DocImage.tsx`: shows the original image
  with the live annotation/crop overlay, opens the screenshot editor on click, can be removed on
  hover. Insert via toolbar picker, clipboard paste, or drag-and-drop; all three upload through the
  API and insert at the original cursor or drop point, tracked through edits during the upload.
- **Screenshot editor** (full-screen modal, `components/ScreenshotEditor.tsx`) — tools: select,
  rect, ellipse, arrow, text, blur/redact, crop. Draw by dragging; select / move / resize with
  handles (8 handles for rect, ellipse, blur and text; 2 endpoints for arrows); double-click (or
  Enter) a text annotation to edit it inline (`Enter` commits, `Shift+Enter` newline, `Esc`
  cancels); `Delete` removes the selection; `Esc` deselects / steps back / asks before discarding.
  Crop draws a single replaceable viewport; _Reset crop_ restores the full image. Contextual
  properties panel with color, fill, stroke width, font size and blur strength. On narrow screens,
  open it with _Properties_, or tap _Delete annotation_ when an annotation is selected. Zoom with
  + or −, drag with the hand tool to pan, and use _Fit_ to see the full screenshot. Mouse and trackpad
  scrolling and arrow keys on the focused canvas can also pan the zoomed view. Undo/redo snapshot
  stack (`⌘/Ctrl+Z`, `⌘/Ctrl+Shift+Z`, toolbar buttons) pushed only on committed operations.
  Save (`⌘/Ctrl+S` or button) → `api.updateImageMeta`; Cancel discards (with confirmation when
  dirty). Tab stays inside the active dialog, and closing it returns focus to the opener when available.
- **Autosave** — 600 ms debounce on title + markdown with a `Saving… / Saved / Couldn't save`
  indicator, serialized saves, forced save on `⌘/Ctrl+S`, and flush when the page hides. Switching
  documents waits for pending uploads and a successful save. A failed save leaves the editor open
  with its edits and a retry control. A tab-local recovery copy preserves pending edits across a
  reload. If the server has a newer copy, the editor asks which version to keep.
- **PDF exports** — with the real API enabled, **Export PDF** saves pending edits and queues a
  snapshot for a background worker. Open **PDF exports** to track jobs, retry failures, and download PDFs.
- **Polish** — loading skeletons, empty states, error toasts, confirmation dialogs, focus rings,
  reduced-motion support, responsive layout (keyboard-accessible sidebar drawer at 900px and below).

### Keyboard shortcuts

| Where | Keys | Action |
| --- | --- | --- |
| App | `⌘/Ctrl+N` | New document |
| App | `⌘/Ctrl+S` | Save now (forced flush) |
| Screenshot editor | `V R O A T B C` | Select, Rectangle, Ellipse, Arrow, Text, Blur, Crop |
| Screenshot editor | `⌘/Ctrl+Z` / `⌘/Ctrl+Shift+Z` (or `Ctrl+Y`) | Undo / Redo |
| Screenshot editor | `Delete` / `Backspace` | Delete selected annotation |
| Screenshot editor | `Esc` | Cancel drag / deselect / back to select / close (confirms if dirty) |
| Screenshot editor | `Enter` (text selected) | Edit text |

## Source map

```
src/
  main.tsx                 React entry
  App.tsx                  shell: doc list, active doc, loading/empty/error states, confirm + toasts
  api.ts                   the ONLY backend entry point: typed functions + one-line mock switch
  mockApi.ts               mock implementation (localStorage + IndexedDB blobs + seeded samples)
  httpApi.ts               fetch implementation of the same interface (for the future server)
  seed.ts, seed-docs/, seed-assets/   bundled sample docs + screenshots (copied from samples/)
  types.ts                 canonical Annotation / Crop + API DTO types, ApiError
  styles.css               hand-written design system (no Tailwind / UI kit)
  components/
    Sidebar.tsx            document list, new doc, delete affordance, shortcut hints
    Editor.tsx             TipTap setup, autosave engine, image upload/paste/drop, title input
    Toolbar.tsx            sticky formatting toolbar, link popover, table sub-bar
    DocImage.tsx           image node view: shared-renderer canvas, hover chip, delete, modal host
    ScreenshotEditor.tsx   full-screen canvas editor + property panel + inline text editor
    ConfirmDialog.tsx      accessible confirm dialog (delete doc / discard edits)
    Toasts.tsx             toast viewport
  extensions/Image.ts      TipTap image node (markdown `![alt](/api/images/<id>)` round-trip)
  lib/
    render.ts              SINGLE source of truth for drawing image + crop + annotations
    geometry.ts            text metrics, hit-testing, move/resize math, style presets, drafts
    editorState.ts         undo/redo reducer for the screenshot editor
    id.ts, idb.ts, platform.ts, time.ts, toast.ts
```

## How the mock works

`api.ts` exposes the exact PLAN.md contract: `listDocs, createDoc, getDoc, updateDoc, deleteDoc,
uploadImage, getImageFileUrl, getImageMeta, updateImageMeta, deleteImage` (plus `ApiError` and
`errorMessage`). `const USE_MOCK = !__USE_REAL_API__` picks `mockApi` or `httpApi`; no other file
knows which is active.

- **Documents** live in `localStorage`. First run seeds three realistic
  documents (Webhook Delivery Runbook, SSO Onboarding Guide, Checkout Visual Audit) with image
  references rewritten to the canonical `/api/images/<id>` form. The billing screenshot ships with
  three blur redactions + a text note so annotations are visible immediately.
- **Image metadata** holds filename, dimensions, annotations and crop for every seed or uploaded
  image. Documents and image metadata are written under per-record keys to preserve changes to
  different records across tabs. The original `trupeer.mock.v1.docs` and `trupeer.mock.v1.images`
  arrays supply existing records until each one is changed or deleted.
- **Image bytes**: seed screenshots are Vite-bundled asset URLs; uploaded files go to IndexedDB
  (`trupeer-mock` / `image-blobs`). An upload reports success once its bytes and metadata are stored.
  Object URLs are recreated when a document opens an uploaded image.
- The mock validates payloads, returns `ApiError(status, message)`
  like the HTTP API (404 unknown ids, 400 malformed image/crop, 507 storage full), and sanitizes
  uploaded mime types to PNG/JPEG/WebP/GIF.

### Markdown round-trip notes

- `getMarkdown()` uses `tiptap-markdown`'s node/mark specs with prosemirror-markdown's stock
  `MarkdownSerializerState`. tiptap-markdown 0.8's own state relocates emphasis delimiters, which
  corrupts formatting like ``**digits (`842`) without masking**`` found in the samples; the stock
  state keeps all three sample documents round-tripping cleanly (the only change is equivalent
  emphasis placement inside inline code/nested marks).
- `Markdown.configure({ html: true })` is a safety net: a table cell with several paragraphs (or
  another structure GFM cannot express) serializes as embedded HTML instead of degrading to a
  `[table]` placeholder. Regular tables serialize as GFM pipe tables.
- The custom `image` node always serializes to `![alt](/api/images/<id>)`; anything that is not an
  `/api/images/...` reference renders as a plain external image.

## Rendering contract

`lib/render.ts` draws image → annotations → crop-scrim in original-image pixel coordinates:

1. Crop applies first: `drawScene` translates the context by `-crop.(x|y)` and clips to the
   viewport; annotations stay in original-image px so they are simply offset by the crop origin.
2. Blur: the region under the blur rect is downscaled step-by-step (box averaging) and redrawn with
   `imageSmoothingEnabled = false` — a pixel mosaic with cell size `2 × intensity` original px.
   Nothing is baked into stored images; `meta` keeps only JSON annotations + crop.
3. The document view (`renderFittedToCanvas`) and the modal (`drawScene(..., { showFull: true })`)
   share every primitive (stroke, arrow head, text font/line-height/shadow, fill alpha, mosaic), so
   output is identical. The modal shows the full original with the crop area bright and everything
   else dimmed, and draws selection/crop handles + hit-testing in its own overlay canvas.

## Known limits / next steps

- Font is the system UI stack with `Inter` first (no webfont download; keeps the app offline-safe).
- Uploaded image blobs live in IndexedDB in the mock. The real server stores them on disk.
- `deleteImage` is implemented in both API layers but not surfaced in the UI yet (there is no
  image library screen).
