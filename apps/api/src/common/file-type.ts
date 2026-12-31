/**
 * Content-based file type detection for uploads (audit PG-02). The browser-supplied MIME type and file name
 * are only hints: the stored type always comes from the file's own bytes, and anything that is not one of
 * the supported image/video formats is rejected, so an HTML or script file can never be stored or served
 * under an image name.
 */
export const ALLOWED_MEDIA_MIME = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/quicktime', 'video/webm'] as const;
export type AllowedMediaMime = (typeof ALLOWED_MEDIA_MIME)[number];

export const ALLOWED_MEDIA_RE = /^(image\/(jpeg|png|gif|webp)|video\/(mp4|quicktime|webm))$/;

const EXT: Record<AllowedMediaMime, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
};

export const extensionFor = (mime: AllowedMediaMime) => EXT[mime];

const ascii = (b: Uint8Array, start: number, end: number) => String.fromCharCode(...b.subarray(start, end));

/** Detects the real media type from the first bytes of a file, or null if it is not a supported format. */
export function sniffMediaType(bytes: Uint8Array): AllowedMediaMime | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && ascii(bytes, 1, 4) === 'PNG' && bytes[4] === 0x0d && bytes[5] === 0x0a) return 'image/png';
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'video/webm';
  if (ascii(bytes, 4, 8) === 'ftyp') {
    const brand = ascii(bytes, 8, 12);
    if (brand === 'qt  ') return 'video/quicktime';
    // HEIC/AVIF still images use the same container; they are not supported by the social platforms.
    if (/^(heic|heix|hevc|mif1|msf1|avif)$/.test(brand)) return null;
    return 'video/mp4';
  }
  return null;
}

/**
 * True when the browser's declared type and the sniffed type are both images or both videos. A photo saved with the
 * wrong extension (e.g. a WebP named .jpg) is accepted and stored under its real type; an image posing as a
 * video (or the reverse) is rejected.
 */
export function sameMediaFamily(declared: string, actual: AllowedMediaMime) {
  if (declared === actual) return true;
  return declared.split('/')[0] === actual.split('/')[0];
}
