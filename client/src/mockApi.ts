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

let docs: Doc[] = [];
let images = new Map<string, StoredImage>();
const seedUrls = new Map<string, string>();
const objectUrls = new Map<string, string>();
let hydrated = false;

function nowIso(): string {
  return new Date().toISOString();
}

function readStored<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    throw new ApiError(507, 'Browser storage is full, so your change could not be saved.');
  }
}

function writeImages(next: StoredImage[]): void {
  writeStored(IMAGES_KEY, next);
}

async function init(): Promise<void> {
  try {
    const seed = buildSeedData();
    for (const image of seed.images) seedUrls.set(image.id, image.url);

    const storedDocs = readStored<Doc[]>(DOCS_KEY);
    if (Array.isArray(storedDocs)) {
      docs = storedDocs;
    } else {
      docs = seed.docs;
      writeStored(DOCS_KEY, docs);
    }

    const storedImages = readStored<StoredImage[]>(IMAGES_KEY);
    if (Array.isArray(storedImages)) {
      images = new Map(storedImages.map((image) => [image.id, image]));
    } else {
      const seeded: StoredImage[] = seed.images.map(({ url: _url, ...image }) => ({ ...image, kind: 'seed' }));
      images = new Map(seeded.map((image) => [image.id, image]));
      writeImages(seeded);
    }

    hydrated = true;

    // Recreate object URLs for uploaded images from IndexedDB (best effort).
    await Promise.all(
      [...images.values()]
        .filter((image) => image.kind === 'upload')
        .map(async (image) => {
          const blob = await getBlob(image.id);
          if (blob) objectUrls.set(image.id, URL.createObjectURL(blob));
        }),
    );
  } catch {
    // Never leave the app unusable: fall back to fresh seed data in memory.
    const seed = buildSeedData();
    for (const image of seed.images) seedUrls.set(image.id, image.url);
    if (!Array.isArray(docs) || docs.length === 0) docs = seed.docs;
    hydrated = true;
  }
}

const ready: Promise<void> = init();

async function ensureReady(): Promise<void> {
  await ready;
  if (!hydrated) throw new ApiError(500, 'Local mock storage failed to initialise.');
}

function resolveUrl(image: StoredImage): string {
  if (image.kind === 'seed') return seedUrls.get(image.id) ?? '';
  return objectUrls.get(image.id) ?? '';
}

function toMeta(image: StoredImage): ImageMeta {
  return {
    id: image.id,
    url: resolveUrl(image),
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
    await ensureReady();
    return [...docs]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(({ id, title, updatedAt }) => ({ id, title, updatedAt }));
  },

  async createDoc(input: CreateDocInput = {}): Promise<Doc> {
    await ensureReady();
    const timestamp = nowIso();
    const doc: Doc = {
      id: newDocId(),
      title: input.title ?? DEFAULT_TITLE,
      markdown: input.markdown ?? '',
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const next = [doc, ...docs];
    writeStored(DOCS_KEY, next);
    docs = next;
    return { ...doc };
  },

  async getDoc(id: string): Promise<Doc> {
    await ensureReady();
    const doc = docs.find((candidate) => candidate.id === id);
    if (!doc) throw new ApiError(404, 'Document not found.');
    return { ...doc };
  },

  async updateDoc(id: string, input: UpdateDocInput): Promise<Doc> {
    await ensureReady();
    const index = docs.findIndex((candidate) => candidate.id === id);
    if (index === -1) throw new ApiError(404, 'Document not found.');
    if (typeof input.markdown !== 'string') throw new ApiError(400, 'A markdown body is required.');
    const current = docs[index]!;
    const updated: Doc = {
      ...current,
      title: input.title ?? current.title,
      markdown: input.markdown,
      updatedAt: nowIso(),
    };
    const next = docs.map((doc, i) => (i === index ? updated : doc));
    writeStored(DOCS_KEY, next);
    docs = next;
    return { ...updated };
  },

  async deleteDoc(id: string): Promise<void> {
    await ensureReady();
    if (!docs.some((doc) => doc.id === id)) throw new ApiError(404, 'Document not found.');
    const next = docs.filter((doc) => doc.id !== id);
    writeStored(DOCS_KEY, next);
    docs = next;
  },

  async uploadImage(file: File): Promise<ImageUpload> {
    await ensureReady();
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
    const url = URL.createObjectURL(file);
    await putBlob(id, file);
    const next = [...images.values(), row];
    try {
      writeImages(next);
    } catch (error) {
      URL.revokeObjectURL(url);
      void deleteBlob(id);
      throw error;
    }
    images.set(id, row);
    objectUrls.set(id, url);
    return { id, url, width, height, filename, mime };
  },

  getImageFileUrl(id: string): string {
    return seedUrls.get(id) ?? objectUrls.get(id) ?? `/api/images/${id}/file`;
  },

  async getImageMeta(id: string): Promise<ImageMeta> {
    await ensureReady();
    const image = images.get(id);
    if (!image) throw new ApiError(404, 'Image not found.');
    return toMeta(image);
  },

  async updateImageMeta(id: string, input: UpdateImageMetaInput): Promise<ImageMeta> {
    await ensureReady();
    const image = images.get(id);
    if (!image) throw new ApiError(404, 'Image not found.');
    if (!Array.isArray(input.annotations)) throw new ApiError(400, 'Annotations must be an array.');
    assertCrop(input.crop);
    const updated: StoredImage = {
      ...image,
      annotations: structuredClone(input.annotations),
      crop: input.crop ? { x: input.crop.x, y: input.crop.y, w: input.crop.w, h: input.crop.h } : null,
    };
    const next = [...images.values()].map((candidate) => (candidate.id === id ? updated : candidate));
    writeImages(next);
    images.set(id, updated);
    return toMeta(updated);
  },

  async deleteImage(id: string): Promise<void> {
    await ensureReady();
    const image = images.get(id);
    if (!image) throw new ApiError(404, 'Image not found.');
    const next = [...images.values()].filter((candidate) => candidate.id !== id);
    writeImages(next);
    images.delete(id);
    const url = objectUrls.get(id);
    if (url) {
      URL.revokeObjectURL(url);
      objectUrls.delete(id);
    }
    if (image.kind === 'upload') await deleteBlob(id);
  },
};
