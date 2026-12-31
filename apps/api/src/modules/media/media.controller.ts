import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { SkipThrottle } from '@nestjs/throttler';
import { IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';
import type { Request, Response } from 'express';
import { randomToken } from '../../common/crypto';
import { AuthUser, CurrentUser, MinRole, Public } from '../../common/decorators';
import { ALLOWED_MEDIA_RE, AllowedMediaMime, extensionFor, sameMediaFamily, sniffMediaType } from '../../common/file-type';
import { PrismaService } from '../../prisma/prisma.service';
import { DB_PREFIX, StorageService } from './storage.service';

const TYPE_MESSAGE = 'Unsupported file type. Use JPG, PNG, GIF, WEBP, MP4, MOV or WEBM.';

class UploadRequestDto {
  @IsString() @MaxLength(200) fileName: string;
  @IsString() @Matches(ALLOWED_MEDIA_RE, { message: TYPE_MESSAGE }) mimeType: string;
  @IsInt() @Min(1) size: number;
}

class CompleteUploadDto extends UploadRequestDto {
  @IsString() @MaxLength(300) key: string;
  /** Vercel Blob: the public URL returned by the upload. */
  @IsOptional() @IsString() @MaxLength(600) url?: string;
}

/** Statuses in which a post still needs its media (it has not been published yet). */
const UNPUBLISHED = ['DRAFT', 'SCHEDULED', 'PUBLISHING', 'FAILED', 'PARTIAL'] as const;

@Controller('media')
export class MediaController {
  private readonly logger = new Logger(MediaController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query('type') type?: string, @Query('cursor') cursor?: string) {
    const items = await this.prisma.mediaAsset.findMany({
      where: { workspaceId: user.workspaceId, ...(type === 'IMAGE' || type === 'VIDEO' ? { type } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 41,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const hasMore = items.length > 40;
    return { items: items.slice(0, 40), nextCursor: hasMore ? items[39].id : null };
  }

  /** Upload limits for the browser, so it can reject unsuitable files before sending them. */
  @Get('config')
  config() {
    return { driver: this.storage.driver, maxBytes: this.storage.maxBytes(), accepted: ALLOWED_MEDIA_RE.source };
  }

  /** Step 1: ask for an upload target. S3 → presigned URL; Blob → client token; local/db → POST /media/local. */
  @MinRole('EDITOR')
  @Post('upload-url')
  async uploadUrl(@CurrentUser() user: AuthUser, @Body() dto: UploadRequestDto) {
    this.assertSize(dto.size);
    const key = this.makeKey(user.workspaceId, dto.mimeType as AllowedMediaMime);
    const maxBytes = this.storage.maxBytes();
    if (this.storage.viaApi) return { mode: 'local', key, maxBytes };
    if (this.storage.driver === 'blob') return { mode: 'blob', key, maxBytes, clientToken: await this.storage.blobClientToken(key, dto.mimeType) };
    return { mode: 's3', key, maxBytes, uploadUrl: await this.storage.presignPut(key, dto.mimeType, dto.size) };
  }

  /** Upload through the API: local disk (development / self-hosted) or the database driver. */
  @MinRole('EDITOR')
  @Post('local')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 200 * 1024 * 1024, files: 1 } }))
  async uploadLocal(@CurrentUser() user: AuthUser, @UploadedFile() file: Express.Multer.File) {
    if (!this.storage.viaApi) throw new BadRequestException('Uploads go directly to object storage. Request an upload URL first.');
    if (!file?.buffer?.length) throw new BadRequestException('No file uploaded');
    this.assertSize(file.size);
    // The stored type comes from the file's bytes, never from the browser's claim (audit PG-02).
    const actual = sniffMediaType(file.buffer);
    if (!actual) throw new BadRequestException(`${TYPE_MESSAGE} This file's contents are not a supported image or video.`);
    if (file.mimetype && ALLOWED_MEDIA_RE.test(file.mimetype) && !sameMediaFamily(file.mimetype, actual)) {
      throw new BadRequestException(`The file is named as ${file.mimetype} but its contents are ${actual}.`);
    }
    const key = this.makeKey(user.workspaceId, actual);
    await this.storage.saveFromApi(user.workspaceId, key, file.buffer, actual);
    return this.register(user, { key, fileName: cleanName(file.originalname), mimeType: actual, size: file.size });
  }

  /** Step 2 (S3 / Blob): verify the object really exists in storage, then record the asset (audit PG-25). */
  @MinRole('EDITOR')
  @Post('complete')
  async complete(@CurrentUser() user: AuthUser, @Body() dto: CompleteUploadDto) {
    if (this.storage.viaApi) throw new BadRequestException('Use POST /media/local for this storage driver');
    if (!dto.key.startsWith(`${user.workspaceId}/`) || dto.key.includes('..')) throw new BadRequestException('Invalid key');
    if (this.storage.driver === 'blob' && (!dto.url || !this.storage.isBlobUrlFor(dto.url, dto.key))) {
      throw new BadRequestException('Invalid upload URL');
    }
    if (await this.prisma.mediaAsset.findUnique({ where: { key: dto.key } })) throw new ConflictException('This upload was already recorded');

    const info = await this.storage.inspectRemote(dto.key, dto.url);
    if (!info) throw new BadRequestException('The upload did not reach storage. Please try again.');
    if (info.size !== dto.size) {
      await this.storage.remove(dto.key, dto.url).catch(() => undefined);
      throw new BadRequestException('The uploaded file is incomplete. Please try again.');
    }
    const storedType = info.contentType?.split(';')[0].trim();
    if (storedType && storedType !== dto.mimeType && !(ALLOWED_MEDIA_RE.test(storedType) && sameMediaFamily(dto.mimeType, storedType as AllowedMediaMime))) {
      await this.storage.remove(dto.key, dto.url).catch(() => undefined);
      throw new BadRequestException(TYPE_MESSAGE);
    }
    // Check the real bytes too when the object is publicly readable (first bytes only).
    const url = this.storage.driver === 'blob' && dto.url ? dto.url : this.storage.publicUrl(dto.key);
    const actual = await sniffRemote(url);
    if (actual === 'mismatch') {
      await this.storage.remove(dto.key, dto.url).catch(() => undefined);
      throw new BadRequestException(`${TYPE_MESSAGE} This file's contents are not a supported image or video.`);
    }
    return this.register(user, { ...dto, fileName: cleanName(dto.fileName), mimeType: actual ?? dto.mimeType });
  }

  /**
   * Serves files kept in the database driver. Public on purpose (social platforms download post media from
   * it); keys carry 128 random bits, so they cannot be guessed. Headers make the response inert even if
   * opened directly: fixed sniffed type, nosniff, and a sandboxing CSP.
   */
  @Public()
  @SkipThrottle()
  @Get('file/*')
  async serve(@Req() req: Request, @Res() res: Response) {
    const key = decodeURIComponent(req.path.slice(req.path.indexOf(DB_PREFIX) + DB_PREFIX.length));
    const blob = key ? await this.storage.readDb(key) : null;
    if (!blob) throw new NotFoundException('File not found');
    const etag = `"${blob.key.split('/').pop()}"`;
    setSafeMediaHeaders(res, blob.mimeType);
    res.setHeader('ETag', etag);
    res.setHeader('Content-Length', String(blob.size));
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    return res.status(200).end(Buffer.from(blob.data));
  }

  /**
   * Deletes a library file. Refuses while an unpublished post still uses it (the post would fail to publish),
   * and reports storage failures instead of silently orphaning the file (audit PG-28).
   */
  @MinRole('EDITOR')
  @Delete(':id')
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('force') force?: string) {
    const asset = await this.prisma.mediaAsset.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!asset) throw new NotFoundException('Media not found');
    if (force !== 'true') {
      const inUse = await this.prisma.post.count({
        where: { workspaceId: user.workspaceId, status: { in: [...UNPUBLISHED] }, media: { array_contains: [{ id }] } },
      });
      if (inUse) {
        throw new ConflictException(`This file is used by ${inUse} unpublished post${inUse > 1 ? 's' : ''}. Remove it from ${inUse > 1 ? 'those posts' : 'that post'} first.`);
      }
    }
    try {
      await this.storage.remove(asset.key, asset.url);
    } catch (err) {
      this.logger.error(`Deleting ${asset.key} from storage failed: ${(err as Error).message}`);
      throw new ServiceUnavailableException('The file could not be deleted from storage. Nothing was removed; please try again.');
    }
    await this.prisma.mediaAsset.delete({ where: { id } });
    return { ok: true };
  }

  private register(user: AuthUser, dto: CompleteUploadDto) {
    return this.prisma.mediaAsset.create({
      data: {
        workspaceId: user.workspaceId,
        uploaderId: user.id,
        key: dto.key,
        url: this.storage.driver === 'blob' && dto.url ? dto.url : this.storage.publicUrl(dto.key),
        fileName: dto.fileName.slice(0, 200),
        mimeType: dto.mimeType,
        size: dto.size,
        type: dto.mimeType.startsWith('video/') ? 'VIDEO' : 'IMAGE',
      },
    });
  }

  private assertSize(size: number) {
    const max = this.storage.maxBytes();
    if (size > max) {
      const hint = this.storage.driver === 'db' ? ' Configure Vercel Blob or S3 storage for larger files and videos.' : '';
      throw new BadRequestException(`File is larger than ${Math.round(max / 1024 / 1024)} MB.${hint}`);
    }
  }

  /** Keys never contain user input: workspace / month / random token + extension of the real type. */
  private makeKey(workspaceId: string, mimeType: AllowedMediaMime) {
    const month = new Date().toISOString().slice(0, 7);
    return `${workspaceId}/${month}/${randomToken(16)}${extensionFor(mimeType)}`;
  }
}

export function setSafeMediaHeaders(res: Response, mimeType: string) {
  res.setHeader('Content-Type', ALLOWED_MEDIA_RE.test(mimeType) ? mimeType : 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; sandbox");
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  if (!ALLOWED_MEDIA_RE.test(mimeType)) res.setHeader('Content-Disposition', 'attachment');
}

const cleanName = (name: string) => (name || 'upload').replace(/[\u0000-\u001f<>"\\]/g, '').slice(0, 200) || 'upload';

/** Reads the first bytes of a public object; 'mismatch' when they are not a supported media format. */
async function sniffRemote(url: string): Promise<AllowedMediaMime | 'mismatch' | null> {
  if (!/^https:\/\//.test(url)) return null;
  try {
    const res = await fetch(url, { headers: { Range: 'bytes=0-63' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null; // private bucket: rely on the storage's own content type check
    const bytes = new Uint8Array(await res.arrayBuffer()).subarray(0, 64);
    return sniffMediaType(bytes) ?? 'mismatch';
  } catch {
    return null;
  }
}
