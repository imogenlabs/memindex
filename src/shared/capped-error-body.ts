export const MAX_ERROR_BODY_BYTES = 64 * 1024;

export async function readCappedErrorBody(response: Response, maxBytes: number = MAX_ERROR_BODY_BYTES): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytesRead = 0;
  try {
    while (bytesRead < maxBytes) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      const remainingBytes = maxBytes - bytesRead;
      const chunk = value.byteLength > remainingBytes ? value.subarray(0, remainingBytes) : value;
      bytesRead += chunk.byteLength;
      text += decoder.decode(chunk, { stream: true });
    }
    await reader.cancel();
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}
