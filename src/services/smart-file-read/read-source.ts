import { open } from 'node:fs/promises';

export const MAX_SOURCE_BYTES = 512 * 1024;

export async function readSourceFile(filePath: string): Promise<string> {
  const file = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(MAX_SOURCE_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > MAX_SOURCE_BYTES) throw new Error('Source file exceeds 512 KiB; read it directly instead.');
    return buffer.subarray(0, size).toString('utf-8');
  } finally {
    await file.close();
  }
}
