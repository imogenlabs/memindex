import * as zlib from 'node:zlib';
import { closeSync, openSync, readSync } from 'node:fs';
import { logger } from '../../utils/logger.js';

type ZstdDecompressSync = (data: Uint8Array, options?: { maxOutputLength?: number }) => Buffer;

function zstdDecompressor(): ZstdDecompressSync | undefined {
  const candidate = (zlib as unknown as { zstdDecompressSync?: unknown }).zstdDecompressSync;
  return typeof candidate === 'function' ? (candidate as ZstdDecompressSync) : undefined;
}

export function isZstdSupported(): boolean {
  return zstdDecompressor() !== undefined;
}

const ZSTD_MAGIC = 0xfd2fb528;

export interface ZstdFrameRange {
  start: number;
  end: number;
  /**
   * The `Frame_Content_Size` the frame header declares, when the writer set it.
   * A frame that streamed without knowing its size carries none, and only a
   * decoder can say how large it is.
   */
  contentSize?: number;
}

export interface ZstdScanResult {
  frames: ZstdFrameRange[];
  tornStart: number | null;
}

const HEADER_WINDOW_BYTES = 64 * 1024;

/**
 * How much one frame may decode to. A compressed frame is a few KiB either
 * way, so its compressed size says nothing about the bytes it asks the worker
 * to allocate: a crafted frame of RLE blocks expands to gigabytes from a tiny
 * window. This is the same bound the JSONL path applies to one record
 * (`MAX_RECORD_BYTES` in watcher.ts), and it is far above any real transcript
 * chunk.
 */
export const MAX_DECOMPRESSED_FRAME_BYTES = 64 * 1024 * 1024;

/** A frame that would decode past {@link MAX_DECOMPRESSED_FRAME_BYTES}. */
export class ZstdFrameTooLargeError extends Error {
  constructor(
    readonly limitBytes: number,
    /** The size in the frame header; absent when the writer did not set one. */
    readonly declaredBytes?: number,
  ) {
    super(`the zstd frame decodes past the ${limitBytes}-byte cap`
      + (declaredBytes === undefined ? '' : ` (its header declares ${declaredBytes} bytes)`));
    this.name = 'ZstdFrameTooLargeError';
  }
}

/**
 * Frame_Content_Size, the last field of the frame header (RFC 8878):
 * [window descriptor][dictionary id][frame content size]. The decoder reads it
 * raw except for the 2-byte form, which names size - 256.
 */
function readContentSize(field: Buffer, bytes: number): number {
  if (bytes === 1) return field.readUInt8(0);
  if (bytes === 2) return field.readUInt16LE(0) + 256;
  if (bytes === 4) return field.readUInt32LE(0);
  const value = field.readBigUInt64LE(0);
  return value > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(value);
}

export function scanZstdFramesInFile(
  filePath: string,
  start: number,
  end: number,
  maxBytes = Number.POSITIVE_INFINITY,
): ZstdScanResult {
  const fd = openSync(filePath, 'r');
  try {
    let window = Buffer.alloc(0);
    let windowStart = 0;
    const bytesAt = (position: number, length: number): Buffer | null => {
      if (position + length > end) return null;
      if (position < windowStart || position + length > windowStart + window.length) {
        const size = Math.min(Math.max(length, HEADER_WINDOW_BYTES), end - position);
        const buffer = Buffer.alloc(size);
        window = buffer.subarray(0, readSync(fd, buffer, 0, size, position));
        windowStart = position;
        if (window.length < length) return null;
      }
      return window.subarray(position - windowStart, position - windowStart + length);
    };

    const frames: ZstdFrameRange[] = [];
    let offset = start;
    while (offset < end && (frames.length === 0 || offset - start < maxBytes)) {
      const frameStart = offset;
      const magic = bytesAt(offset, 4);
      if (!magic) return { frames, tornStart: frameStart };
      if (magic.readUInt32LE(0) !== ZSTD_MAGIC) {
        throw new Error(`invalid Zstandard frame magic at byte ${offset}`);
      }
      offset += 4;

      const descriptorByte = bytesAt(offset, 1);
      if (!descriptorByte) return { frames, tornStart: frameStart };
      const descriptor = descriptorByte.readUInt8(0);
      offset += 1;
      if ((descriptor & 8) !== 0) {
        throw new Error(`reserved Zstandard frame-header bit at byte ${offset - 1}`);
      }

      const contentSizeFlag = descriptor >>> 6;
      const singleSegment = (descriptor & 32) !== 0;
      const checksum = (descriptor & 4) !== 0;
      const dictionaryFlag = descriptor & 3;
      const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
      const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
      const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
      if (offset + remainingHeaderBytes > end) return { frames, tornStart: frameStart };
      let contentSize: number | undefined;
      if (contentSizeBytes > 0) {
        const field = bytesAt(offset + (singleSegment ? 0 : 1) + dictionaryBytes, contentSizeBytes);
        if (field) contentSize = readContentSize(field, contentSizeBytes);
      }
      offset += remainingHeaderBytes;

      for (;;) {
        const blockHeaderBytes = bytesAt(offset, 3);
        if (!blockHeaderBytes) return { frames, tornStart: frameStart };
        const blockHeader = blockHeaderBytes.readUIntLE(0, 3);
        offset += 3;
        const lastBlock = (blockHeader & 1) !== 0;
        const blockType = (blockHeader >>> 1) & 3;
        const blockSize = blockHeader >>> 3;
        if (blockType === 3) {
          throw new Error(`reserved Zstandard block type at byte ${offset - 3}`);
        }
        const payloadBytes = blockType === 1 ? 1 : blockSize;
        if (offset + payloadBytes > end) return { frames, tornStart: frameStart };
        offset += payloadBytes;
        if (lastBlock) break;
      }

      if (checksum) {
        if (offset + 4 > end) return { frames, tornStart: frameStart };
        offset += 4;
      }
      frames.push(contentSize === undefined ? { start: frameStart, end: offset } : { start: frameStart, end: offset, contentSize });
    }

    return { frames, tornStart: null };
  } finally {
    closeSync(fd);
  }
}

export function decompressZstdFrameBytes(
  buffer: Buffer,
  frame: ZstdFrameRange,
  maxOutputBytes = MAX_DECOMPRESSED_FRAME_BYTES,
): Buffer {
  if (frame.contentSize !== undefined && frame.contentSize > maxOutputBytes) {
    throw new ZstdFrameTooLargeError(maxOutputBytes, frame.contentSize);
  }
  try {
    const decompress = zstdDecompressor();
    if (!decompress) throw new Error('this runtime cannot decode Zstandard (zlib.zstdDecompressSync is missing)');
    const decoded = decompress(buffer.subarray(frame.start, frame.end), { maxOutputLength: maxOutputBytes });
    return decoded;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
      throw new ZstdFrameTooLargeError(maxOutputBytes, frame.contentSize);
    }
    logger.warn('TRANSCRIPT', 'Failed to decompress Zstandard frame', {
      start: frame.start,
      end: frame.end,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export function decompressZstdFrame(buffer: Buffer, frame: ZstdFrameRange): string {
  return decompressZstdFrameBytes(buffer, frame).toString('utf8');
}
