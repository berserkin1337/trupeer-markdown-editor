/** HTTP implementation of the API contract (PLAN.md "HTTP API"). */
import type { Api } from './api';
import {
  ApiError,
  type CreateDocInput,
  type Doc,
  type DocSummary,
  type DocVersion,
  type DocVersionPage,
  type ImageMeta,
  type ImageUpload,
  type PdfExport,
  type UpdateDocInput,
  type UpdateImageMetaInput,
} from './types';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.');
  }
  if (!response.ok) {
    let message = `Request failed with status ${response.status}.`;
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === 'string' && body.error) message = body.error;
    } catch {
      // Response had no JSON error body; keep the generic message.
    }
    throw new ApiError(response.status, message);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const pdfExports = {
  list: () => request<PdfExport[]>('/api/exports'),
  start: (id: string) => request<PdfExport>(`/api/docs/${encodeURIComponent(id)}/exports`, { method: 'POST' }),
  retry: (id: string) => request<PdfExport>(`/api/exports/${encodeURIComponent(id)}/retry`, { method: 'POST' }),
};

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export const httpApi: Api = {
  listDocs(): Promise<DocSummary[]> {
    return request<DocSummary[]>('/api/docs');
  },

  createDoc(input: CreateDocInput = {}): Promise<Doc> {
    return request<Doc>('/api/docs', jsonInit('POST', input));
  },

  getDoc(id: string): Promise<Doc> {
    return request<Doc>(`/api/docs/${encodeURIComponent(id)}`);
  },

  updateDoc(id: string, input: UpdateDocInput): Promise<Doc> {
    return request<Doc>(`/api/docs/${encodeURIComponent(id)}`, jsonInit('PUT', input));
  },

  listDocVersions(id: string, before?: number): Promise<DocVersionPage> {
    const query = before === undefined ? '' : `?before=${before}`;
    return request<DocVersionPage>(`/api/docs/${encodeURIComponent(id)}/versions${query}`);
  },

  getDocVersion(id: string, version: number): Promise<DocVersion> {
    return request<DocVersion>(`/api/docs/${encodeURIComponent(id)}/versions/${version}`);
  },

  restoreDocVersion(id: string, version: number, expectedVersion: number): Promise<Doc> {
    return request<Doc>(`/api/docs/${encodeURIComponent(id)}/versions/${version}/restore`, jsonInit('POST', { expectedVersion }));
  },

  deleteDoc(id: string): Promise<void> {
    return request<void>(`/api/docs/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async uploadImage(file: File): Promise<ImageUpload> {
    const form = new FormData();
    form.append('file', file);
    return request<ImageUpload>('/api/images', { method: 'POST', body: form });
  },

  getImageFileUrl(id: string): string {
    return `/api/images/${encodeURIComponent(id)}/file`;
  },

  getImageMeta(id: string): Promise<ImageMeta> {
    return request<ImageMeta>(`/api/images/${encodeURIComponent(id)}/meta`);
  },

  updateImageMeta(id: string, input: UpdateImageMetaInput): Promise<ImageMeta> {
    return request<ImageMeta>(`/api/images/${encodeURIComponent(id)}/meta`, jsonInit('PUT', input));
  },

  deleteImage(id: string): Promise<void> {
    return request<void>(`/api/images/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
};
