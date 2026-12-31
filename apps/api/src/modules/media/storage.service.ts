import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { del as blobDelete, head as blobHead } from '@vercel/blob';
import { generateClientTokenFromReadWriteToken } from '@vercel/blob/client';
import { promises as fs } from 'fs';
import { dirname, resolve, sep } from 'path';
import { env } from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';

export const LOCAL_UPLOAD_DIR = resolve(process.cwd(), 'uploads');

/** URL paths under which files kept by the API itself (local disk / database) are served. */
export const LOCAL_PREFIX = '/api/uploads/';
export const DB_PREFIX = '/api/media/file/';

export type StorageDriver = 'local' | 's3' | 'blob' | 'db';

/** Metadata the storage reports for an uploaded object, used to verify a browser upload (audit PG-25). */
export interface StoredObjectInfo {
  size: number;
  contentType: string | null;
}

/**
 * Serverless platforms (Vercel, Lambda) have a read-only or ephemeral disk: files written there vanish
 * between invocations, which is exactly the "uploaded image disappears / never loads" failure. On such
 * hosts the local driver is never used.
 */
const ephemeralDisk = () => Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private s3: S3Client | null = null;
  private warned = false;

  constructor(private readonly prisma: PrismaService) {}

  /**
   * The storage driver in use. An explicit STORAGE_DRIVER wins, except `local` on a serverless host, which
   * falls back to the database driver. When unset: Vercel Blob if its token exists, S3 if a bucket is
   * configured, the database on serverless / production, and local disk in development.
   */
  get driver(): StorageDriver {
    const e = env();
    const explicit = e.STORAGE_DRIVER;
    if (explicit && !(explicit === 'local' && ephemeralDisk())) return explicit;
    if (explicit === 'local' && !this.warned) {
      this.warned = true;
      this.logger.warn('STORAGE_DRIVER=local does not persist on serverless hosting; storing media in the database instead.');
    }
    if (!explicit && e.BLOB_READ_WRITE_TOKEN) return 'blob';
    if (!explicit && e.S3_BUCKET) return 's3';
    if (ephemeralDisk() || e.NODE_ENV === 'production') return 'db';
    return 'local';
  }

  /** Largest file the selected driver accepts. Files sent through the API (local/db) are capped lower. */
  maxBytes() {
    const e = env();
    const mb = this.driver === 'db' ? Math.min(e.MAX_UPLOAD_MB, e.DB_MAX_UPLOAD_MB) : e.MAX_UPLOAD_MB;
    return mb * 1024 * 1024;
  }

  /** True when the browser sends the file to the API (multipart) rather than straight to object storage. */
  get viaApi() {
    return this.driver === 'local' || this.driver === 'db';
  }

  private client() {
    if (this.s3) return this.s3;
    const e = env();
    if (!e.S3_BUCKET || !e.S3_ACCESS_KEY_ID || !e.S3_SECRET_ACCESS_KEY) {
      throw new InternalServerErrorException('S3 storage is not configured (S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY)');
    }
    this.s3 = new S3Client({
      region: e.S3_REGION,
      endpoint: e.S3_ENDPOINT || undefined,
      forcePathStyle: Boolean(e.S3_ENDPOINT),
      credentials: { accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY },
    });
    return this.s3;
  }

  private blobToken() {
    const token = env().BLOB_READ_WRITE_TOKEN;
    if (!token) throw new InternalServerErrorException('Vercel Blob storage is not configured (BLOB_READ_WRITE_TOKEN)');
    return token;
  }

  /** Vercel Blob: a short-lived client token that only allows uploading this one pathname. */
  async blobClientToken(key: string, mimeType: string) {
    return generateClientTokenFromReadWriteToken({
      token: this.blobToken(),
      pathname: key,
      allowedContentTypes: [mimeType],
      maximumSizeInBytes: this.maxBytes(),
      addRandomSuffix: false,
      validUntil: Date.now() + 10 * 60 * 1000,
    });
  }

  /** True if `url` is the public Vercel Blob URL of `key` (as returned to the browser after upload). */
  isBlobUrlFor(url: string, key: string) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && u.hostname.endsWith('.public.blob.vercel-storage.com') && decodeURIComponent(u.pathname) === `/${key}`;
    } catch {
      return false;
    }
  }

  /**
   * URL stored on the asset. Files served by the API itself are stored as a root-relative path, so they keep
   * working when the site's domain or port changes; `absoluteUrl` turns them into a full URL when a social
   * platform has to download the file.
   */
  publicUrl(key: string) {
    const e = env();
    if (this.driver === 'local') return `${LOCAL_PREFIX}${key}`;
    if (this.driver === 'db') return `${DB_PREFIX}${key}`;
    if (this.driver === 'blob') {
      // Read-write tokens look like vercel_blob_rw_<storeId>_<secret>.
      const storeId = (e.BLOB_READ_WRITE_TOKEN ?? '').split('_')[3]?.toLowerCase();
      return `https://${storeId}.public.blob.vercel-storage.com/${key}`;
    }
    const base = e.S3_PUBLIC_URL || `https://${e.S3_BUCKET}.s3.${e.S3_REGION}.amazonaws.com`;
    return `${base.replace(/\/$/, '')}/${key}`;
  }

  /** Browser uploads straight to the bucket, bypassing serverless body-size limits. */
  async presignPut(key: string, mimeType: string, size: number) {
    const cmd = new PutObjectCommand({
      Bucket: env().S3_BUCKET,
      Key: key,
      ContentType: mimeType,
      ContentLength: size,
      CacheControl: 'public, max-age=31536000, immutable',
    });
    return getSignedUrl(this.client(), cmd, { expiresIn: 600 });
  }

  /** Stores bytes received by the API (local disk or database driver). */
  async saveFromApi(workspaceId: string, key: string, buffer: Buffer, mimeType: string) {
    if (this.driver === 'db') {
      await this.prisma.mediaBlob.create({ data: { key, workspaceId, mimeType, size: buffer.length, data: buffer } });
      return;
    }
    const path = this.localPath(key);
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, buffer);
  }

  /** Reads a database-stored file for serving. */
  readDb(key: string) {
    return this.prisma.mediaBlob.findUnique({ where: { key } });
  }

  /**
   * Confirms a browser upload really reached object storage before the asset is recorded (audit PG-25).
   * Returns null when the object does not exist.
   */
  async inspectRemote(key: string, url?: string): Promise<StoredObjectInfo | null> {
    try {
      if (this.driver === 'blob') {
        const info = await blobHead(url ?? this.publicUrl(key), { token: this.blobToken() });
        return { size: info.size, contentType: info.contentType ?? null };
      }
      if (this.driver === 's3') {
        const info = await this.client().send(new HeadObjectCommand({ Bucket: env().S3_BUCKET, Key: key }));
        return { size: Number(info.ContentLength ?? 0), contentType: info.ContentType ?? null };
      }
    } catch (err) {
      const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (e?.name === 'NotFound' || e?.name === 'BlobNotFoundError' || e?.$metadata?.httpStatusCode === 404) return null;
      throw err;
    }
    return null;
  }

  /** Deletes the stored file. Throws when the storage refuses, so callers can surface it (audit PG-28). */
  async remove(key: string, url?: string) {
    if (this.driver === 'blob' || url?.includes('.blob.vercel-storage.com/')) {
      await blobDelete(url ?? this.publicUrl(key), { token: this.blobToken() });
      return;
    }
    if (this.driver === 'db' || url?.startsWith(DB_PREFIX)) {
      await this.prisma.mediaBlob.deleteMany({ where: { key } });
      return;
    }
    if (this.driver === 'local' || url?.includes(LOCAL_PREFIX)) {
      await fs.rm(this.localPath(key), { force: true });
      return;
    }
    await this.client().send(new DeleteObjectCommand({ Bucket: env().S3_BUCKET, Key: key }));
  }

  private localPath(key: string) {
    const path = resolve(LOCAL_UPLOAD_DIR, key);
    if (!path.startsWith(LOCAL_UPLOAD_DIR + sep)) throw new InternalServerErrorException('Invalid key');
    return path;
  }
}

/**
 * Full URL a social platform can download. Root-relative paths (files served by the API, and legacy
 * absolute URLs saved with an old WEB_URL) are resolved against the current public site URL.
 */
export function absoluteMediaUrl(url: string) {
  const path = apiServedPath(url);
  return path ? `${env().WEB_URL.replace(/\/$/, '')}${path}` : url;
}

/** For files served by this API, the root-relative path (e.g. /api/uploads/…); otherwise null. */
export function apiServedPath(url: string): string | null {
  if (url.startsWith(LOCAL_PREFIX) || url.startsWith(DB_PREFIX)) return url;
  const m = /^https?:\/\/[^/]+(\/api\/(?:uploads|media\/file)\/.+)$/.exec(url);
  return m ? m[1] : null;
}

