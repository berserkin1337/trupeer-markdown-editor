/**
 * Real HTTP implementation of the API contract (PLAN.md "HTTP API"). It is not used while
 * `USE_MOCK` in api.ts is true, but it is complete: flip the switch (or run with USE_REAL_API=1)
 * and the rest of the app keeps working unchanged.
 */
import type { Api } from './api';
import {
  ApiError,
  type CreateDocInput,
  type Doc,
  type DocSummary,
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

export const pdfApi = {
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
