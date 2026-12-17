/**
 * In-browser mock of the HTTP API (PLAN.md "HTTP API").
 *
 *  - documents + image metadata/annotations live in localStorage (survive reload)
 *  - uploaded image bytes live in IndexedDB (avoiding the ~5 MB localStorage quota) and are
 *    exposed as object URLs, so annotations and uploads both survive reloads
 *  - seed screenshots are bundled asset URLs; their markdown references stay canonical
 *    `/api/images/<id>` paths, exactly like the real server
 */
import type { Api } from './api';
import { deleteBlob, getBlob, putBlob } from './lib/idb';
import { newDocId, newImageId } from './lib/id';
import { buildSeedData } from './seed';
import {
  ApiError,
  type Annotation,
  type CreateDocInput,
  type Crop,
  type Doc,
  type DocSummary,
  type ImageMeta,
  type ImageUpload,
  type UpdateDocInput,
  type UpdateImageMetaInput,
} from './types';

const DOCS_KEY = 'trupeer.mock.v1.docs';
const IMAGES_KEY = 'trupeer.mock.v1.images';
const DEFAULT_TITLE = 'Untitled document';
const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

type StoredImage = {
  id: string;
  kind: 'seed' | 'upload';
  filename: string;
  mime: string;
  width: number;
  height: number;
  annotations: Annotation[];
  crop: Crop;
  createdAt: string;
};

const seed = buildSeedData();
const seedUrls = new Map(seed.images.map(({ id, url }) => [id, url]));
const objectUrls = new Map<string, string>();

function nowIso(): string {
  return new Date().toISOString();
}

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    throw new ApiError(507, 'Browser storage is full, so your change could not be saved.');
  }
}

function createCollection<T extends { id: string }>(key: string, defaults: T[]) {
  const stored = readStored<T[] | null>(key, null);
  const initial = Array.isArray(stored) ? stored : defaults;
  if (!Array.isArray(stored)) {
    try {
      writeStored(key, initial);
    } catch {
      // First-run samples are readable even when browser storage is blocked.
    }
  }
  const base = new Map(initial.map((row) => [row.id, row]));
  const prefix = `${key}.`;
  // Keep the original array readable for existing installs. Each mutation writes one record,
  // so tabs working on different records cannot overwrite each other's changes.
  const get = (id: string) => readStored<T | null>(prefix + id, base.get(id) ?? null);
  return {
    get,
    list(): T[] {
      const ids = new Set(base.keys());
      try {
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith(prefix)) ids.add(key.slice(prefix.length));
        }
      } catch {
        // Fall back to the initial rows if browser storage is blocked.
      }
      return Array.from(ids, get).filter((row): row is T => row !== null);
    },
    set(id: string, row: T | null): void {
      // A null entry masks a deleted record in the original array.
      writeStored(prefix + id, row);
    },
  };
}

const docs = createCollection<Doc>(DOCS_KEY, seed.docs);
const images = createCollection<StoredImage>(IMAGES_KEY, seed.images.map(({ url: _url, ...image }) => ({ ...image, kind: 'seed' })));

async function resolveUrl(image: StoredImage): Promise<string> {
  if (image.kind === 'seed') return seedUrls.get(image.id) ?? '';
  const cached = objectUrls.get(image.id);
  if (cached) return cached;
  const blob = await getBlob(image.id);
  if (!blob || !images.get(image.id)) throw new ApiError(404, 'The original screenshot is no longer available.');
  const url = objectUrls.get(image.id) ?? URL.createObjectURL(blob);
  objectUrls.set(image.id, url);
  return url;
}

function toMeta(image: StoredImage, url: string): ImageMeta {
  return {
    id: image.id,
    url,
    filename: image.filename,
    mime: image.mime,
    width: image.width,
    height: image.height,
    annotations: structuredClone(image.annotations),
    crop: image.crop ? { ...image.crop } : null,
  };
}

function normalizeMime(file: File): string {
  const declared = file.type.toLowerCase();
  if (declared === 'image/jpg') return 'image/jpeg';
  if (ALLOWED_MIME.has(declared)) return declared;

  const extension = file.name.toLowerCase().split('.').pop() ?? '';
  const byExtension: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
  };
  const inferred = byExtension[extension];
  if (inferred) return inferred;
  throw new ApiError(400, 'Unsupported image type. Use a PNG, JPG, WebP, or GIF file.');
}

function readImageSize(blob: Blob): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        resolve({ width: image.naturalWidth, height: image.naturalHeight });
      } else {
        reject(new ApiError(400, 'That file could not be read as an image.'));
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new ApiError(400, 'That file could not be read as an image.'));
    };
    image.src = objectUrl;
  });
}

function assertCrop(crop: unknown): asserts crop is Crop {
  if (crop === null) return;
  if (typeof crop !== 'object' || crop === undefined) throw new ApiError(400, 'Invalid crop payload.');
  const { x, y, w, h } = crop as Record<string, unknown>;
  if (![x, y, w, h].every((value) => typeof value === 'number' && Number.isFinite(value)) || (w as number) <= 0 || (h as number) <= 0) {
    throw new ApiError(400, 'Invalid crop payload.');
  }
}

export const mockApi: Api = {
  async listDocs(): Promise<DocSummary[]> {
    return docs.list()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(({ id, title, updatedAt }) => ({ id, title, updatedAt }));
  },

  async createDoc(input: CreateDocInput = {}): Promise<Doc> {
    const timestamp = nowIso();
    const doc: Doc = {
      id: newDocId(),
      title: input.title ?? DEFAULT_TITLE,
      markdown: input.markdown ?? '',
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    docs.set(doc.id, doc);
    return { ...doc };
  },

  async getDoc(id: string): Promise<Doc> {
    const doc = docs.get(id);
    if (!doc) throw new ApiError(404, 'Document not found.');
    return { ...doc };
  },

  async updateDoc(id: string, input: UpdateDocInput): Promise<Doc> {
    const current = docs.get(id);
    if (!current) throw new ApiError(404, 'Document not found.');
    if (typeof input.markdown !== 'string') throw new ApiError(400, 'A markdown body is required.');
    const updated: Doc = {
      ...current,
      title: input.title ?? current.title,
      markdown: input.markdown,
      updatedAt: nowIso(),
    };
    docs.set(id, updated);
    return { ...updated };
  },

  async deleteDoc(id: string): Promise<void> {
    if (!docs.get(id)) throw new ApiError(404, 'Document not found.');
    docs.set(id, null);
  },

  async uploadImage(file: File): Promise<ImageUpload> {
    const mime = normalizeMime(file);
    const { width, height } = await readImageSize(file);
    const id = newImageId();
    const filename = file.name?.trim() || `screenshot.${mime.split('/')[1] ?? 'png'}`;
    const row: StoredImage = {
      id,
      kind: 'upload',
      filename,
      mime,
      width,
      height,
      annotations: [],
      crop: null,
      createdAt: nowIso(),
    };
    await putBlob(id, file);
    let url: string | undefined;
    try {
      url = URL.createObjectURL(file);
      images.set(id, row);
    } catch (error) {
      if (url) URL.revokeObjectURL(url);
      await deleteBlob(id).catch(() => {});
      throw error;
    }
    objectUrls.set(id, url);
    return { id, url, width, height, filename, mime };
  },

  getImageFileUrl(id: string): string {
    return seedUrls.get(id) ?? objectUrls.get(id) ?? `/api/images/${id}/file`;
  },

  async getImageMeta(id: string): Promise<ImageMeta> {
    const image = images.get(id);
    if (!image) throw new ApiError(404, 'Image not found.');
    return toMeta(image, await resolveUrl(image));
  },

  async updateImageMeta(id: string, input: UpdateImageMetaInput): Promise<ImageMeta> {
    const image = images.get(id);
    if (!image) throw new ApiError(404, 'Image not found.');
    if (!Array.isArray(input.annotations)) throw new ApiError(400, 'Annotations must be an array.');
    assertCrop(input.crop);
    const url = await resolveUrl(image);
    if (!images.get(id)) throw new ApiError(404, 'Image not found.');
    const updated: StoredImage = {
      ...image,
      annotations: structuredClone(input.annotations),
      crop: input.crop ? { x: input.crop.x, y: input.crop.y, w: input.crop.w, h: input.crop.h } : null,
    };
    images.set(id, updated);
    return toMeta(updated, url);
  },

  async deleteImage(id: string): Promise<void> {
    const image = images.get(id);
    if (!image) throw new ApiError(404, 'Image not found.');
    images.set(id, null);
    const url = objectUrls.get(id);
    if (url) {
      URL.revokeObjectURL(url);
      objectUrls.delete(id);
    }
    if (image.kind === 'upload') await deleteBlob(id).catch(() => {});
  },
};
