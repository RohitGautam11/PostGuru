import { api, ApiError } from './api';
import type { MediaAsset } from './types';

export const ACCEPTED_MEDIA = 'image/jpeg,image/png,image/gif,image/webp,video/mp4,video/quicktime,video/webm';
const ACCEPTED_SET = new Set(ACCEPTED_MEDIA.split(','));

export interface MediaConfig {
  driver: string;
  maxBytes: number;
}

let configPromise: Promise<MediaConfig> | null = null;
/** Storage limits from the API, cached per page load. */
export function getMediaConfig(): Promise<MediaConfig> {
  configPromise ??= api<MediaConfig>('/media/config').catch((e) => {
    configPromise = null;
    throw e;
  });
  return configPromise;
}

const mb = (n: number) => `${Math.round((n / 1024 / 1024) * 10) / 10} MB`;

/** Client-side check before any network call. Returns an error message, or null when the file is acceptable. The API re-checks the actual bytes. */
export async function validateMediaFile(file: File): Promise<string | null> {
  if (!ACCEPTED_SET.has(file.type)) {
    return `${file.name}: unsupported type${file.type ? ` (${file.type})` : ''}. Use JPG, PNG, GIF, WebP, MP4, MOV or WebM. HEIC photos must be converted to JPG first.`;
  }
  if (file.size === 0) return `${file.name} is empty.`;
  try {
    const { maxBytes } = await getMediaConfig();
    if (file.size > maxBytes) return `${file.name} is ${mb(file.size)}; the limit on this server is ${mb(maxBytes)}.`;
  } catch {
    /* config unavailable: the API enforces the limit */
  }
  return null;
}

/**
 * Normalises a stored media URL for display. Files served by the API (/api/uploads, /api/media/file) are
 * same-origin, so an absolute URL saved under an old WEB_URL (e.g. http://localhost:3000) is rewritten to a
 * root-relative path that works on any host.
 */
export function mediaSrc(url: string | null | undefined): string {
  if (!url) return '';
  const m = url.match(/^https?:\/\/[^/]+(\/api\/(?:uploads|media\/file)\/.*)$/);
  return m ? m[1] : url;
}

function putWithProgress(url: string, file: File, onProgress?: (pct: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', file.type);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new ApiError(`Upload failed (${xhr.status})`, xhr.status)));
    xhr.onerror = () => reject(new ApiError('Upload failed. Check your storage CORS settings.', 0));
    xhr.send(file);
  });
}

/** Multipart upload through the API with real progress (fetch has no upload progress). */
function postFormWithProgress(url: string, form: FormData, onProgress?: (pct: number) => void) {
  return new Promise<MediaAsset>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.min(99, Math.round((e.loaded / e.total) * 100)));
    xhr.onload = () => {
      let body: { message?: string | string[] } & Partial<MediaAsset> = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* non-JSON error page */
      }
      if (xhr.status < 300) {
        onProgress?.(100);
        resolve(body as MediaAsset);
      } else {
        const msg = Array.isArray(body.message) ? body.message.join(', ') : body.message;
        reject(new ApiError(msg || (xhr.status === 413 ? 'File is too large for this server.' : `Upload failed (${xhr.status})`), xhr.status));
      }
    };
    xhr.onerror = () => reject(new ApiError('Upload failed: network error.', 0));
    xhr.send(form);
  });
}

/** Uploads a file straight to object storage (S3/R2) or, in local mode, through the API. */
export async function uploadFile(file: File, onProgress?: (pct: number) => void): Promise<MediaAsset> {
  const invalid = await validateMediaFile(file);
  if (invalid) throw new ApiError(invalid, 400);
  const target = await api<{ mode: 'local' | 's3' | 'blob'; key: string; uploadUrl?: string; clientToken?: string }>('/media/upload-url', {
    method: 'POST',
    body: { fileName: file.name, mimeType: file.type, size: file.size },
  });
  if (target.mode === 'local') {
    const form = new FormData();
    form.append('file', file);
    try {
      return await postFormWithProgress('/api/media/local', form, onProgress);
    } catch (e) {
      // Expired access token: the API client refreshes the session and retries.
      if (e instanceof ApiError && e.status === 401) return api<MediaAsset>('/media/local', { method: 'POST', body: form });
      throw e;
    }
  }
  if (target.mode === 'blob') {
    // Vercel Blob: upload straight from the browser with a single-use client token.
    const { put } = await import('@vercel/blob/client');
    const blob = await put(target.key, file, {
      access: 'public',
      token: target.clientToken!,
      contentType: file.type,
      multipart: file.size > 50 * 1024 * 1024,
      onUploadProgress: (e) => onProgress?.(Math.round(e.percentage)),
    });
    return api<MediaAsset>('/media/complete', {
      method: 'POST',
      body: { key: target.key, url: blob.url, fileName: file.name, mimeType: file.type, size: file.size },
    });
  }
  await putWithProgress(target.uploadUrl!, file, onProgress);
  return api<MediaAsset>('/media/complete', {
    method: 'POST',
    body: { key: target.key, fileName: file.name, mimeType: file.type, size: file.size },
  });
}
