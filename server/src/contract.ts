import { HTTPException } from 'hono/http-exception';
import { bodyLimit } from 'hono/body-limit';

type Point = { x: number; y: number };
type Box = Point & { w: number; h: number };
type Stroke = { color: string; strokeWidth: number };
type Shape = { id: string; fill?: string } & Box & Stroke;

export type Annotation =
  | (Shape & { type: 'rect' })
  | (Shape & { type: 'ellipse' })
  | ({ id: string; type: 'arrow'; x1: number; y1: number; x2: number; y2: number } & Stroke)
  | ({ id: string; type: 'text'; text: string; fontSize: number; color: string } & Point)
  | ({ id: string; type: 'blur'; intensity: number } & Box);

export type Crop = Box | null;

export type Doc = {
  id: string;
  title: string;
  markdown: string;
  createdAt: string;
  updatedAt: string;
  /** Monotonic counter bumped on every write; the optimistic-concurrency token is this value. */
  version: number;
};

export type DocSummary = Pick<Doc, 'id' | 'title' | 'updatedAt'>;
export type DocVersionSummary = Pick<Doc, 'version' | 'title' | 'updatedAt'> & { restoredFromVersion: number | null };
/** Screenshot edits by image ID, as they were when the version was saved. */
export type VersionImages = Record<string, ImageEdits>;
/** `images` is null for versions saved before screenshot edits were recorded. */
export type DocVersion = DocVersionSummary & Pick<Doc, 'markdown'> & { images: VersionImages | null };
export type DocVersionPage = { items: DocVersionSummary[]; nextBefore: number | null };
export type CreateDoc = { title?: string; markdown?: string };
export type UpdateDoc = {
  title?: string;
  markdown: string;
  expectedVersion?: number;
  /** Keep the replaced version in history even when it is a recent autosave. */
  keepPrevious?: boolean;
};

export type ImageUpload = {
  id: string;
  url: string;
  filename: string;
  mime: string;
  width: number;
  height: number;
};

export type ImageEdits = { annotations: Annotation[]; crop: Crop };
export type ImageMeta = ImageUpload & ImageEdits;

export function badRequest(message: string): never {
  throw new HTTPException(400, { message });
}

export function notFound(message: string): never {
  throw new HTTPException(404, { message });
}

export function limitRequest(megabytes: number) {
  return bodyLimit({
    maxSize: megabytes * 1024 * 1024,
    onError: (context) => context.json({ error: `Request body exceeds ${megabytes} MiB.` }, 413),
  });
}

type Fields = Record<string, unknown>;

function object(value: unknown, label: string): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    badRequest(`${label} must be an object.`);
  }
  return value as Fields;
}

export function parseJson(body: string, allowEmpty = false): Fields {
  if (allowEmpty && body.length === 0) return {};
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    badRequest('Request body must be valid JSON.');
  }
  return object(value, 'Request body');
}

function stringField(fields: Fields, key: string): string {
  const value = fields[key];
  if (typeof value !== 'string') badRequest(`${key} must be a string.`);
  return value;
}

export function readCreateDoc(fields: Fields): CreateDoc {
  return {
    title: fields.title === undefined ? undefined : stringField(fields, 'title'),
    markdown: fields.markdown === undefined ? undefined : stringField(fields, 'markdown'),
  };
}

export function readUpdateDoc(fields: Fields): UpdateDoc {
  const { title, markdown } = readCreateDoc(fields);
  if (markdown === undefined) badRequest('markdown must be a string.');
  const expectedVersion = fields.expectedVersion === undefined
    ? undefined
    : numberField(fields, 'expectedVersion');
  if (fields.keepPrevious !== undefined && typeof fields.keepPrevious !== 'boolean') {
    badRequest('keepPrevious must be a boolean.');
  }
  return { title, markdown, expectedVersion, keepPrevious: fields.keepPrevious };
}

export function readVersionNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    badRequest(`${label} must be a positive integer.`);
  }
  return value;
}

function numberField(fields: Fields, key: string, positive = false): number {
  const value = fields[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || (positive && value <= 0)) {
    badRequest(`${key} must be a ${positive ? 'positive' : 'finite'} number.`);
  }
  return value;
}

function colorField(fields: Fields, key: string): string {
  const color = stringField(fields, key);
  if (!/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color)) {
    badRequest(`${key} must be a hexadecimal color.`);
  }
  return color;
}

function readPoint(fields: Fields): Point {
  return { x: numberField(fields, 'x'), y: numberField(fields, 'y') };
}

function readBox(fields: Fields): Box {
  return { ...readPoint(fields), w: numberField(fields, 'w', true), h: numberField(fields, 'h', true) };
}

function readStroke(fields: Fields): Stroke {
  return { color: colorField(fields, 'color'), strokeWidth: numberField(fields, 'strokeWidth', true) };
}

function readAnnotation(value: unknown): Annotation {
  const fields = object(value, 'Annotation');
  const id = stringField(fields, 'id');
  if (!id.trim()) badRequest('Annotation id cannot be empty.');
  const type = fields.type;
  switch (type) {
    case 'rect':
    case 'ellipse': {
      const fill = fields.fill === undefined ? {} : { fill: colorField(fields, 'fill') };
      return { id, type, ...readBox(fields), ...readStroke(fields), ...fill };
    }
    case 'arrow':
      return {
        id, type, ...readStroke(fields),
        x1: numberField(fields, 'x1'), y1: numberField(fields, 'y1'),
        x2: numberField(fields, 'x2'), y2: numberField(fields, 'y2'),
      };
    case 'text':
      return {
        id, type, ...readPoint(fields), text: stringField(fields, 'text'),
        fontSize: numberField(fields, 'fontSize', true), color: colorField(fields, 'color'),
      };
    case 'blur': {
      const intensity = numberField(fields, 'intensity');
      if (intensity < 1 || intensity > 30) badRequest('Blur intensity must be between 1 and 30.');
      return { id, type, ...readBox(fields), intensity };
    }
    default:
      badRequest('Unsupported annotation type.');
  }
}

export function readImageEdits(fields: Fields, image: Pick<ImageMeta, 'width' | 'height'>): ImageEdits {
  if (!Array.isArray(fields.annotations)) badRequest('annotations must be an array.');
  const annotations = fields.annotations.map(readAnnotation);
  if (new Set(annotations.map(({ id }) => id)).size !== annotations.length) {
    badRequest('Annotation IDs must be unique.');
  }
  const crop = fields.crop === null ? null : readBox(object(fields.crop, 'Crop'));
  if (crop && (crop.x < 0 || crop.y < 0 || crop.x + crop.w > image.width || crop.y + crop.h > image.height)) {
    badRequest('Crop must fit within the original image.');
  }
  return { annotations, crop };
}
