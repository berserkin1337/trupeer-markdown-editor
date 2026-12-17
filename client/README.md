# Folio — Markdown & Screenshot Editor (client)

Folio includes a single-surface WYSIWYG Markdown editor, a canvas screenshot editor, and background
PDF exports. It needs the API server in `server/`.

## Run it

From the repository root, `npm run dev` starts the editor on http://localhost:5173 together with the
API on port 4000, and installs everything on the first run. To run only the editor against an API server that is already running:

```bash
cd client
npm install
npm run dev        # proxies /api to http://localhost:4000 (set PORT to change it)
```

Other scripts:

```bash
npm run typecheck  # tsc --noEmit (strict)
npm test           # Markdown round-trip tests
npm run build      # tsc --noEmit && vite build → client/dist
npm run preview    # serve the production build on :4173
```

## What's in the app

- **Sidebar** — document list (newest updated first, relative time), _New document_ (`⌥⌘N` / `Ctrl+Alt+N`),
  hover delete with confirmation, mobile drawer.
- **WYSIWYG editor** — TipTap 3 + `@tiptap/markdown`. Inline formatting as you type: headings, lists,
  quotes, code fences, `[text](address)` links, and tables (type a `| a | b |` line, then
  `| --- | --- |` and Enter). Documents are saved as Markdown.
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
- **PDF exports** — **Export PDF** saves pending edits and queues a
  snapshot for a background worker. Open **PDF exports** to track jobs, retry failures, and download PDFs.
- **Polish** — loading skeletons, empty states, error toasts, confirmation dialogs, focus rings,
  reduced-motion support, responsive layout (keyboard-accessible sidebar drawer at 900px and below).

### Keyboard shortcuts

| Where | Keys | Action |
| --- | --- | --- |
| App | `⌥⌘N` / `Ctrl+Alt+N` | New document |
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
  api.ts                   the ONLY backend entry point: typed functions, announces changes to other tabs
  httpApi.ts               fetch implementation of the API contract
  types.ts                 canonical Annotation / Crop + API DTO types, ApiError
  styles.css               hand-written design system (no Tailwind / UI kit)
  components/
    Sidebar.tsx            document list, new doc, delete affordance, shortcut hints
    Editor.tsx             the document page: TipTap setup, title, layout; uses editor/
    editor/
      useAutosave.ts       saving, recovery drafts, conflicts, sync with other tabs
      useImageUploads.ts   image picker, paste and drop
      useLinkChip.tsx      Open / Copy / Remove chip for links
      SaveStatus.tsx       save indicator and conflict banner
    Toolbar.tsx            sticky formatting toolbar, link popover, table sub-bar
    DocImage.tsx           image node view: shared-renderer canvas, hover chip, delete, modal host
    ScreenshotEditor.tsx   full-screen screenshot editor, loaded when first needed; uses screenshot/
    screenshot/
      tools.ts             the tools: labels, shortcuts, icons, style controls
      useAnnotations.ts    annotations, crop, selection, undo; drags and typing as gestures
      useCanvasView.ts     zoom and pan
      useDrawing.ts        drawing new shapes and crops
      useTextEditing.tsx   typing into labels
      useShortcuts.ts      keyboard shortcuts
      ScreenshotCanvas.tsx Konva scene: selecting, moving, resizing
      PropertiesPanel.tsx  style controls, crop details, shortcut list
    ConfirmDialog.tsx      accessible confirm dialog (delete doc / discard edits)
    VersionHistory.tsx     version list, preview and restore
    ExportControl.tsx      export button, job status and downloads
    ImageViewer.tsx        large screenshot preview
    CodeBlockView.tsx      code block with a copy button
    Toasts.tsx             toast viewport
  extensions/
    markdown.ts            Markdown parsing and serialization fixes, so documents survive a round trip
    markdownTyping.ts      links and tables that convert while typing
    Image.ts               TipTap image node (`![alt](/api/images/<id>)`)
    documentExtensions.ts  the full TipTap extension list, with code and quote behaviour
    imageUploadPositions.ts  keeps the place of an upload while the user types
    stickyCode.ts          keeps newly typed text inside toggled inline code
  lib/
    render.ts              SINGLE source of truth for drawing image + crop + annotations
    geometry.ts            text metrics, keeping moves inside the image, style presets
    editorState.ts         undo/redo reducer for the screenshot editor
    docDraft.ts            tab-local recovery copy of unsaved edits
    tabSync.ts             announces saves to other tabs
    replaceDocument.ts     swaps in a newer copy without losing the cursor
    href.ts, id.ts, platform.ts, time.ts, toast.ts, useFontsLoaded.ts, useModalFocus.ts
```

## Markdown round-trip notes

Saving and reopening a document must not change it. `@tiptap/markdown` misses that in several cases,
so `extensions/markdown.ts` replaces the affected hooks:

- Images are inline in Markdown but blocks in the editor, so paragraphs are split around them.
- Text that looks like a heading, list, rule or table marker is escaped.
- Code fences grow when the code itself contains backticks, and ordered lists keep their start
  number and the indentation of nested code.
- Bare URLs in a saved file stay plain text, as in the PDF. Only explicit links are links.

`test/markdown.test.mjs` covers these cases and round-trips all three samples.

## Rendering contract

`lib/render.ts` draws the image and its annotations in original-image pixel coordinates:

1. Crop applies first: `drawScene` translates the context by `-crop.(x|y)` and clips to the
   viewport; annotations stay in original-image px so they are simply offset by the crop origin.
2. Blur: the region under the blur rect is downscaled step-by-step (box averaging) and redrawn with
   `imageSmoothingEnabled = false` — a pixel mosaic with cell size `2 × intensity` original px.
   Nothing is baked into stored images; `meta` keeps only JSON annotations + crop.
3. The document view and PDF export (`renderFittedToCanvas`) and the modal (`ScreenshotCanvas`) all
   paint annotations with `drawAnnotation`, so strokes, arrow heads, text, fills and mosaics match.
   In the modal each annotation is a Konva shape that calls it, and Konva handles selecting,
   dragging and resizing. The modal shows the full original with everything outside the crop dimmed.

To add an annotation type: add it to `types.ts` (and the server's validation), draw it in
`drawAnnotation`, build it in `buildShapeAnnotation`, and list its tool and style controls in
`components/screenshot/tools.ts`. TypeScript reports the other places that need a case.

## Known limits / next steps

- Inter is bundled with the app, so it works offline. It has no CJK letters; those use system fonts.
- `deleteImage` is implemented but not surfaced in the UI yet (there is no
  image library screen).
