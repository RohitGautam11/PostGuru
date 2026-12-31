import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sameMediaFamily, sniffMediaType } from '../src/common/file-type';

const bytes = (...b: number[]) => Uint8Array.from([...b, ...new Array(32).fill(0)]);
const ascii = (s: string) => [...Buffer.from(s)];

describe('sniffMediaType', () => {
  it('recognises real image and video signatures', () => {
    assert.equal(sniffMediaType(bytes(0xff, 0xd8, 0xff, 0xe0)), 'image/jpeg');
    assert.equal(sniffMediaType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), 'image/png');
    assert.equal(sniffMediaType(bytes(...ascii('GIF89a'))), 'image/gif');
    assert.equal(sniffMediaType(bytes(...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP'))), 'image/webp');
    assert.equal(sniffMediaType(bytes(0x1a, 0x45, 0xdf, 0xa3)), 'video/webm');
    assert.equal(sniffMediaType(bytes(0, 0, 0, 0x18, ...ascii('ftypisom'))), 'video/mp4');
    assert.equal(sniffMediaType(bytes(0, 0, 0, 0x14, ...ascii('ftypqt  '))), 'video/quicktime');
  });
  it('rejects HTML, SVG, HEIC and empty input', () => {
    assert.equal(sniffMediaType(bytes(...ascii('<!doctype html><script>'))), null);
    assert.equal(sniffMediaType(bytes(...ascii('<svg xmlns='))), null);
    assert.equal(sniffMediaType(bytes(0, 0, 0, 0x18, ...ascii('ftypheic'))), null);
    assert.equal(sniffMediaType(new Uint8Array()), null);
  });
});

describe('sameMediaFamily', () => {
  it('allows image/image and video/video only', () => {
    assert.ok(sameMediaFamily('image/png', 'image/jpeg'));
    assert.ok(sameMediaFamily('video/mp4', 'video/quicktime'));
    assert.equal(sameMediaFamily('image/png', 'video/mp4'), false);
  });
});
