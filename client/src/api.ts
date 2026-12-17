/**
 * The single entry point for all backend calls.
 *
 * Every function below mirrors one endpoint of the PLAN.md HTTP API (same names, params and return
 * types). Requests go through httpApi.ts; this module also tells other tabs about changes.
 */
import { httpApi } from './httpApi';
import { notifyOtherTabs, type SyncMessage } from './lib/tabSync';
import type {
  CreateDocInput,
  Doc,
  DocSummary,
  DocVersion,
  DocVersionPage,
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
  listDocVersions(id: string, before?: number): Promise<DocVersionPage>;
  getDocVersion(id: string, version: number): Promise<DocVersion>;
  restoreDocVersion(id: string, version: number, expectedVersion: number): Promise<Doc>;
  deleteDoc(id: string): Promise<void>;
  uploadImage(file: File): Promise<ImageUpload>;
  getImageFileUrl(id: string): string;
  getImageMeta(id: string): Promise<ImageMeta>;
  updateImageMeta(id: string, input: UpdateImageMetaInput): Promise<ImageMeta>;
  deleteImage(id: string): Promise<void>;
}

/** Tell the other tabs once a change has been stored. */
async function announce<T>(change: Promise<T>, message: (result: T) => SyncMessage): Promise<T> {
  const result = await change;
  notifyOtherTabs(message(result));
  return result;
}

export function listDocs(): Promise<DocSummary[]> {
  return httpApi.listDocs();
}

export function createDoc(input?: CreateDocInput): Promise<Doc> {
  return announce(httpApi.createDoc(input), ({ id }) => ({ type: 'doc', id }));
}

export function getDoc(id: string): Promise<Doc> {
  return httpApi.getDoc(id);
}

export function updateDoc(id: string, input: UpdateDocInput): Promise<Doc> {
  return announce(httpApi.updateDoc(id, input), () => ({ type: 'doc', id }));
}

export function listDocVersions(id: string, before?: number): Promise<DocVersionPage> {
  return httpApi.listDocVersions(id, before);
}

export function getDocVersion(id: string, version: number): Promise<DocVersion> {
  return httpApi.getDocVersion(id, version);
}

export function restoreDocVersion(id: string, version: number, expectedVersion: number): Promise<Doc> {
  return announce(httpApi.restoreDocVersion(id, version, expectedVersion), () => ({ type: 'doc', id }));
}

export function deleteDoc(id: string): Promise<void> {
  return announce(httpApi.deleteDoc(id), () => ({ type: 'doc', id }));
}

export function uploadImage(file: File): Promise<ImageUpload> {
  return httpApi.uploadImage(file);
}

export function getImageFileUrl(id: string): string {
  return httpApi.getImageFileUrl(id);
}

export function getImageMeta(id: string): Promise<ImageMeta> {
  return httpApi.getImageMeta(id);
}

export function updateImageMeta(id: string, input: UpdateImageMetaInput): Promise<ImageMeta> {
  return announce(httpApi.updateImageMeta(id, input), () => ({ type: 'image', id }));
}

export function deleteImage(id: string): Promise<void> {
  return httpApi.deleteImage(id);
}

export { pdfExports } from './httpApi';
export { ApiError, errorMessage } from './types';
