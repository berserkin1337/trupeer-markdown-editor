# Markdown & Screenshot Editor — Implementation Plan

Two apps in one repo: `client/` (Vite + React + TS) and `server/` (Node + Hono + TS, SQLite via better-sqlite3).
**Scope for now: markdown editor + screenshot editor + persistence. PDF export comes later — do NOT build it.**

## Phase 1 (current): FRONTEND ONLY, mocked API
- Build `client/` only. The backend will be implemented later against the API contract below.
- The frontend must call the API exclusively through one module, `client/src/api.ts`, exposing typed
  functions matching the contract below exactly (same names, params, return types).
- For now `api.ts` is a MOCK implementation (in-memory + localStorage persistence, images as
  object URLs or small data-URL seeds) with the identical interface, so swapping in real `fetch`
  calls later touches zero other files. Structure it as `mock impl` + a one-line flag/switch.
- Seed the mock with 2–3 realistic sample documents so the app never looks empty.
- UX polish is the TOP priority for this phase — see "Client design" + the quality bar.

## Ports & wiring
- Server: `http://localhost:4000` (API under `/api`, image files under `/api/images/:id/file`)
- Client dev: Vite on 5173, proxying `/api` → `http://localhost:4000`
- `npm run dev` at repo root runs both via concurrently. `npm run setup` installs everything.
- Server must also serve `client/dist` statically when it exists (prod mode).

## Hard boundary between the two agents
- Backend agent touches ONLY `server/**` (and may run npm install in `server/`).
- Frontend agent touches ONLY `client/**` (and may run npm install in `client/`).
- Neither may edit `package.json`, `PLAN.md`, or `samples/**` at the repo root.
- Both must satisfy the shared contract below EXACTLY.

## Data model

### documents (SQLite)
`id TEXT PK`, `title TEXT NOT NULL`, `markdown TEXT NOT NULL`, `created_at TEXT`, `updated_at TEXT`
IDs: nanoid-style random strings.

### images (SQLite)
- `id TEXT PK`, `doc_id TEXT NULL`, `filename TEXT` (original name), `mime TEXT`, `width INTEGER`, `height INTEGER`,
  `annotations TEXT NOT NULL DEFAULT '[]'` (JSON), `crop TEXT NULL` (JSON), `created_at TEXT`
- Binary file bytes stored on disk under `server/data/uploads/<id>` (create dir on boot).
- `width/height` read from the actual image (use `image-size` npm pkg; also works for the sample PNGs).

### Annotation JSON (canonical types — both apps must use these)
Coordinates are ALWAYS in original-image pixel space.

```ts
type Stroke = { color: string; strokeWidth: number }   // hex color

type Annotation =
  | ({ id: string; type: 'rect' }    & { x: number; y: number; w: number; h: number } & Stroke & { fill?: string })
  | ({ id: string; type: 'ellipse' } & { x: number; y: number; w: number; h: number } & Stroke & { fill?: string })
  | ({ id: string; type: 'arrow' }   & { x1: number; y1: number; x2: number; y2: number } & Stroke)
  | ({ id: string; type: 'text' }    & { x: number; y: number; text: string; fontSize: number; color: string })
  | ({ id: string; type: 'blur' }    & { x: number; y: number; w: number; h: number; intensity: number }) // 1..30 pixel radius

type Crop = { x: number; y: number; w: number; h: number } | null   // in original-image px, null = no crop
```

Rendering order: crop applies FIRST (viewport into original image), then annotations are drawn
offset by `(crop.x, crop.y)`. Blur = take the source pixels under the region (post-crop space),
downscale then upscale with `imageSmoothingEnabled=false`, or gaussian blur; must render
identically in the document view and the screenshot editor. **Never bake pixels into the stored
image — everything renders live from original + JSON (non-destructive).**

## HTTP API (exact paths & shapes; JSON unless noted)

```
GET    /api/health                          → { ok: true }

GET    /api/docs                            → [{ id, title, updatedAt }]   // list, newest-updated first
POST   /api/docs   { title?, markdown? }    → 201 { id, title, markdown, createdAt, updatedAt }
GET    /api/docs/:id                        → { id, title, markdown, createdAt, updatedAt } | 404
PUT    /api/docs/:id { title?, markdown }   → { id, title, markdown, createdAt, updatedAt } | 404
DELETE /api/docs/:id                        → 204

POST   /api/images   multipart/form-data field "file"   → 201
       { id, url, width, height, filename, mime }
       // url is "/api/images/<id>/file"; reads width/height from bytes; sanitizes mime
GET    /api/images/:id/file                 → binary image (correct Content-Type, cacheable)
GET    /api/images/:id/meta                 → { id, url, filename, mime, width, height, annotations, crop }
PUT    /api/images/:id/meta  { annotations, crop }   → same shape as meta | 404
DELETE /api/images/:id                      → 204 (delete file + row)
```

Errors: `4xx { error: string }` with correct status codes; 404 for unknown ids; 400 for malformed bodies.
CORS: not required (same-origin/proxy), but harmless to add for localhost.

## Markdown ↔ images convention
Images are embedded in markdown as plain references: `![alt](/api/images/<id>)`.
The client's custom TipTap image node parses that URL, extracts the id, fetches `/meta`, and renders
the original image + live annotation overlay. On save, the node serializes back to that markdown.
An image's `doc_id` is set when first inserted into a document (best effort).

## Seed data
On server boot, if the documents table is empty, import every doc from `../samples/*/*/`:
read `document.md` as markdown, folder name as title; for each image referenced in the markdown
(text like `images/foo.png` inside `![...](...)` — resolve relative to the sample folder), copy the
file into uploads and rewrite the markdown URL to `/api/images/<id>`. Idempotent (skipped when table non-empty).

## Client design

### Layout
Left sidebar: document list (title + relative updated time), "New document" button, delete on hover.
Main area: title input (borderless, large) + TipTap editor. Autosave: debounced 600ms after any
change (markdown + title), with a subtle "Saving…/Saved" indicator. Reload must never lose work.

### Rich WYSIWYG editor
Use TipTap v2 + `tiptap-markdown` for markdown serialization (`editor.storage.markdown.getMarkdown()`
on every autosave; `setContent` on load). Inline formatting as you type — NO split preview panes.
Toolbar: H1/H2/H3, bullet/ordered list, bold/italic, inline code, link, blockquote, code block,
table (insert with a 3x3 grid), image upload button. Keyboard shortcuts come free from TipTap.
Paste/drop of image files anywhere in the editor → upload → insert node at cursor/drop point.

### Screenshot editor (click an image in the doc → full-screen modal)
Canvas-based editor on the original image (scaled to fit viewport, zoom-to-fit).
- Tools: select, rect, ellipse, arrow, text, blur, crop.
- Draw by dragging; select/move/resize existing annotations with 8 resize handles; delete key
  removes selection; double-click a text annotation to edit its content.
- Blur tool: drag a region → `blur` annotation; renders pixelated underneath.
- Crop tool: drag a rect → becomes `crop` (single, replaceable); UI shows "Reset crop" button.
- Undo/redo (Cmd+Z / Cmd+Shift+Z): snapshot stack of `{annotations, crop}`; push on every
  committed operation (not every mousemove). Buttons in the toolbar too.
- Save → `PUT /api/images/:id/meta` with `{annotations, crop}`; Cancel discards.
- The SAME render function draws: (a) the modal canvas and (b) the overlay in the document —
  identical output, defined once in `client/src/lib/render.ts`.
- Draw hits-testing/selection UI only in the modal; document view draws annotations only.

### File map (client)
```
client/src/
  main.tsx, App.tsx, api.ts, types.ts, styles.css
  components/Sidebar.tsx, Editor.tsx, Toolbar.tsx, DocImage.tsx, ScreenshotEditor.tsx
  lib/render.ts        # single source of truth for annotation+crop rendering
  extensions/Image.ts  # TipTap node
```

## Server file map
```
server/src/index.ts   # hono app + static + boot
server/src/db.ts      # schema/init (WAL mode)
server/src/routes/docs.ts, routes/images.ts
server/src/seed.ts
```

## Quality bar
- TypeScript strict; `tsc --noEmit` must pass in both packages.
- No `any` where avoidable; small, focused modules; no dead code.
- Server must survive malformed requests, unknown ids, and concurrent writes (SQLite WAL + transactions).
