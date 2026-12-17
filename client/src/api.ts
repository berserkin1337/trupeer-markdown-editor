/**
 * The single entry point for all backend calls.
 *
 * Every function below mirrors one endpoint of the PLAN.md HTTP API (same names, params and return
 * types). Phase 1 runs against the in-browser mock; swapping in the real server is a one-line
 * switch: set USE_MOCK to false (or start Vite with USE_REAL_API=1). No other file changes.
 */
import { httpApi, pdfApi } from './httpApi';
import { mockApi } from './mockApi';
import type {
  CreateDocInput,
  Doc,
  DocSummary,
  ImageMeta,
  ImageUpload,
  UpdateDocInput,
  UpdateImageMetaInput,
} from './types';

export interface Api {
  listDocs(): Promise<DocSummary[]>;
  createDoc(input?: CreateDocInput): Promise<Doc>;
  getDoc(id: string): Promise<Doc>;
  updateDoc(id: string, input: UpdateDocInput): Promise<Doc>;
  deleteDoc(id: string): Promise<void>;
  uploadImage(file: File): Promise<ImageUpload>;
  getImageFileUrl(id: string): string;
  getImageMeta(id: string): Promise<ImageMeta>;
  updateImageMeta(id: string, input: UpdateImageMetaInput): Promise<ImageMeta>;
  deleteImage(id: string): Promise<void>;
}

/** ← The one-line switch. `false` talks to the real server via src/httpApi.ts. */
const USE_MOCK = !__USE_REAL_API__;

const impl: Api = USE_MOCK ? mockApi : httpApi;

export const pdfExports = USE_MOCK ? undefined : pdfApi;

export function listDocs(): Promise<DocSummary[]> {
  return impl.listDocs();
}

export function createDoc(input?: CreateDocInput): Promise<Doc> {
  return impl.createDoc(input);
}

export function getDoc(id: string): Promise<Doc> {
  return impl.getDoc(id);
}

export function updateDoc(id: string, input: UpdateDocInput): Promise<Doc> {
  return impl.updateDoc(id, input);
}

export function deleteDoc(id: string): Promise<void> {
  return impl.deleteDoc(id);
}

export function uploadImage(file: File): Promise<ImageUpload> {
  return impl.uploadImage(file);
}

export function getImageFileUrl(id: string): string {
  return impl.getImageFileUrl(id);
}

export function getImageMeta(id: string): Promise<ImageMeta> {
  return impl.getImageMeta(id);
}

export function updateImageMeta(id: string, input: UpdateImageMetaInput): Promise<ImageMeta> {
  return impl.updateImageMeta(id, input);
}

export function deleteImage(id: string): Promise<void> {
  return impl.deleteImage(id);
}

export { ApiError, errorMessage } from './types';
