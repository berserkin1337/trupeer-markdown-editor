# HTTP API

JSON unless noted. Errors return `{ "error": string }`: 400 for invalid input, 404 for unknown IDs, 409 for conflicts, 413 for oversized requests, and 503 or 507 when storage is busy or full. The server types live in [server/src/contract.ts](server/src/contract.ts), and the matching client types in [client/src/types.ts](client/src/types.ts).

## Documents

| Request | Response |
| --- | --- |
| `GET /api/docs` | `[{ id, title, updatedAt }]`, most recently updated first |
| `POST /api/docs` with `{ title?, markdown? }` | 201, document |
| `GET /api/docs/:id` | document |
| `PUT /api/docs/:id` with `{ title?, markdown, expectedVersion?, keepPrevious? }` | document, or 409 if `expectedVersion` is out of date |
| `DELETE /api/docs/:id` | 204 |

A document is `{ id, title, markdown, createdAt, updatedAt, version }`. `version` goes up by one on every save. Send it back as `expectedVersion` so that a save never overwrites a newer one. `keepPrevious` keeps the replaced version in history even if it is a recent autosave.

## Version history

| Request | Response |
| --- | --- |
| `GET /api/docs/:id/versions?before=<version>` | `{ items, nextBefore }`, newest first, 30 per page |
| `GET /api/docs/:id/versions/:version` | version with `markdown` and `images` |
| `POST /api/docs/:id/versions/:version/restore` with `{ expectedVersion }` | document, saved as a new version |

Each item is `{ version, title, updatedAt, restoredFromVersion }`. `images` holds the screenshot edits at that version by image ID, or `null` for versions saved before edits were recorded.

## Images

| Request | Response |
| --- | --- |
| `POST /api/images`, multipart field `file` | 201, `{ id, url, filename, mime, width, height }` |
| `GET /api/images/:id/file` | original image bytes |
| `GET /api/images/:id/meta` | the upload fields plus `annotations` and `crop` |
| `PUT /api/images/:id/meta` with `{ annotations, crop }` | updated metadata |
| `DELETE /api/images/:id` | 204 |

Documents reference an image as `![alt](/api/images/<id>)`. The original file never changes. Edits are stored next to it and drawn on top by `client/src/lib/render.ts`, in the editor and in the PDF.

### Edits

All coordinates are in pixels of the original image. A crop only changes the visible area, so annotations keep their coordinates when it is adjusted or reset.

```ts
type Stroke = { color: string; strokeWidth: number }; // hexadecimal color

type Annotation =
  | { id: string; type: 'rect' | 'ellipse'; x: number; y: number; w: number; h: number; fill?: string } & Stroke
  | { id: string; type: 'arrow'; x1: number; y1: number; x2: number; y2: number } & Stroke
  | { id: string; type: 'text'; x: number; y: number; text: string; fontSize: number; color: string }
  | { id: string; type: 'blur'; x: number; y: number; w: number; h: number; intensity: number }; // 1 to 30

type Crop = { x: number; y: number; w: number; h: number } | null;
```

## PDF exports

| Request | Response |
| --- | --- |
| `POST /api/docs/:id/exports` | 202, export |
| `GET /api/exports` | the 30 most recent exports |
| `GET /api/exports/:id` | export |
| `POST /api/exports/:id/retry` | 202, export, or 409 if it has not failed |
| `GET /api/exports/:id/file` | PDF, or 409 until it is ready |

An export is `{ id, title, status, error, downloadUrl }`, where `status` is `queued`, `rendering`, `ready`, or `failed`. It prints the document as it was when the export was requested.

## Health

`GET /api/health` returns `{ ok: true }`.
