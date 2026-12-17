/**
 * Shared types for the Markdown & Screenshot Editor.
 *
 * The Annotation / Crop section is the canonical JSON contract from PLAN.md — coordinates are
 * ALWAYS in original-image pixel space. Do not change these shapes without updating the server.
 */

export type Stroke = { color: string; strokeWidth: number };

export type Annotation =
  | ({ id: string; type: 'rect' } & { x: number; y: number; w: number; h: number } & Stroke & { fill?: string })
  | ({ id: string; type: 'ellipse' } & { x: number; y: number; w: number; h: number } & Stroke & { fill?: string })
  | ({ id: string; type: 'arrow' } & { x1: number; y1: number; x2: number; y2: number } & Stroke)
  | ({ id: string; type: 'text' } & { x: number; y: number; text: string; fontSize: number; color: string })
  | ({ id: string; type: 'blur' } & { x: number; y: number; w: number; h: number; intensity: number });

export type Crop = { x: number; y: number; w: number; h: number } | null;

/* ------------------------------------------------------------------------------------------------
 * Convenience aliases derived from the canonical union (used by the renderer & editor).
 * ---------------------------------------------------------------------------------------------- */

export type RectAnnotation = Extract<Annotation, { type: 'rect' }>;
export type EllipseAnnotation = Extract<Annotation, { type: 'ellipse' }>;
export type ArrowAnnotation = Extract<Annotation, { type: 'arrow' }>;
export type TextAnnotation = Extract<Annotation, { type: 'text' }>;
export type BlurAnnotation = Extract<Annotation, { type: 'blur' }>;
export type AnnotationType = Annotation['type'];
export type Rect = { x: number; y: number; w: number; h: number };
export type Point = { x: number; y: number };

/* ------------------------------------------------------------------------------------------------
 * HTTP API contract (PLAN.md "HTTP API"). These mirror the JSON bodies exactly.
 * ---------------------------------------------------------------------------------------------- */

export type DocSummary = {
  id: string;
  title: string;
  updatedAt: string;
};

export type Doc = {
  id: string;
  title: string;
  markdown: string;
  createdAt: string;
  updatedAt: string;
  /** Monotonic counter bumped on every write; used as the autosave concurrency token. */
  version: number;
};

export type DocVersionSummary = Pick<Doc, 'version' | 'title' | 'updatedAt'> & { restoredFromVersion: number | null };
/** Screenshot edits by image ID, as they were when the version was saved. */
export type VersionImages = Record<string, UpdateImageMetaInput>;
/** `images` is null for versions saved before screenshot edits were recorded. */
export type DocVersion = DocVersionSummary & Pick<Doc, 'markdown'> & { images: VersionImages | null };
export type DocVersionPage = { items: DocVersionSummary[]; nextBefore: number | null };

export type CreateDocInput = {
  title?: string;
  markdown?: string;
};

export type UpdateDocInput = {
  title?: string;
  markdown: string;
  /**
   * Optimistic-concurrency token: the document version the caller last saw. When it no longer
   * matches the server copy, the write is rejected with 409 instead of silently overwriting
   * newer work.
   */
  expectedVersion?: number;
  /** Keep the replaced version in history even when it is a recent autosave. */
  keepPrevious?: boolean;
};

export type ImageUpload = {
  id: string;
  url: string;
  width: number;
  height: number;
  filename: string;
  mime: string;
};

export type ImageMeta = {
  id: string;
  url: string;
  filename: string;
  mime: string;
  width: number;
  height: number;
  annotations: Annotation[];
  crop: Crop;
};

export type UpdateImageMetaInput = {
  annotations: Annotation[];
  crop: Crop;
};

export type PdfExport = {
  id: string;
  title: string;
  status: 'queued' | 'rendering' | 'ready' | 'failed';
  error: string | null;
  downloadUrl: string | null;
};

/** Error thrown by every API call; `status` mirrors the HTTP status code. */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong. Please try again.';
}
