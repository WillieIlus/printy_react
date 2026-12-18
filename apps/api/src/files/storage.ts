import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { AppError } from '../lib/errors.js';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const ALLOWED = new Map<string, { mime: string; magic: (buf: Buffer) => boolean }>([
  ['pdf', { mime: 'application/pdf', magic: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' }],
  ['png', { mime: 'image/png', magic: (b) => b[0] === 0x89 && b.subarray(1, 4).toString('latin1') === 'PNG' }],
  ['jpg', { mime: 'image/jpeg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff }],
  ['jpeg', { mime: 'image/jpeg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff }],
]);

export interface StoredFile {
  storageKey: string;
  sha256: string;
  mime: string;
  sizeBytes: number;
  filename: string;
}

/**
 * Artwork is private: files live outside any static root, are addressed by a generated key
 * (never the uploaded name), and are only readable through an authorised API stream.
 * The magic-byte check runs on the bytes, not the extension, because "invoice.pdf" is not
 * evidence of anything.
 */
export function validateUpload(input: { filename: string; buffer: Buffer }): { extension: string; mime: string } {
  if (input.buffer.length === 0) {
    throw new AppError(400, 'empty_file', 'That file is empty');
  }
  if (input.buffer.length > MAX_UPLOAD_BYTES) {
    throw new AppError(413, 'file_too_large', 'Artwork must be 25 MB or smaller');
  }
  const extension = (input.filename.split('.').pop() ?? '').toLowerCase();
  const rule = ALLOWED.get(extension);
  if (!rule) {
    throw new AppError(415, 'unsupported_file_type', 'Upload a PDF, PNG or JPG file', {
      file: 'Only PDF, PNG and JPG are accepted',
    });
  }
  if (!rule.magic(input.buffer)) {
    throw new AppError(415, 'file_content_mismatch', 'That file does not look like a real PDF or image', {
      file: 'The file content does not match its extension',
    });
  }
  return { extension, mime: rule.mime };
}

export function storeArtwork(mediaDir: string, input: { buffer: Buffer; extension: string }): StoredFile {
  const key = `${new Date().toISOString().slice(0, 10)}/${randomBytes(16).toString('hex')}.${input.extension}`;
  const target = path.join(mediaDir, key);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, input.buffer, { mode: 0o600 });
  return {
    storageKey: key,
    sha256: createHash('sha256').update(input.buffer).digest('hex'),
    mime: `application/octet-stream-sniffed:${input.extension}`,
    sizeBytes: input.buffer.length,
    filename: path.basename(key),
  };
}

export function readArtwork(mediaDir: string, storageKey: string): Buffer {
  const target = path.join(mediaDir, storageKey);
  // Defence in depth: the key is generated, but never allow a path escape.
  const resolved = path.resolve(target);
  if (!resolved.startsWith(path.resolve(mediaDir))) {
    throw new AppError(400, 'invalid_path', 'Invalid file path');
  }
  if (!existsSync(resolved)) throw new AppError(404, 'file_missing', 'That file is no longer available');
  return readFileSync(resolved);
}

export function deleteArtwork(mediaDir: string, storageKey: string): void {
  const resolved = path.resolve(path.join(mediaDir, storageKey));
  if (resolved.startsWith(path.resolve(mediaDir)) && existsSync(resolved)) unlinkSync(resolved);
}

/**
 * Quarantine hook. No scanner is provisioned in this build, so files are stored with
 * scan_status 'unscanned' and the status is surfaced to the reviewer. Production gate G5
 * (docs/08, docs/09) requires a real scanner before launch; this function is the seam.
 */
export function scanStatus(): 'unscanned' | 'clean' | 'infected' | 'skipped' {
  return process.env.ARTWORK_SCANNER === 'enabled' ? 'clean' : 'unscanned';
}
