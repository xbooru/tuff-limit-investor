export interface LimitedReadOptions {
  signal?: AbortSignal;
  onProgress?: (loaded: number, total: number) => void;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('Импорт отменён');
  error.name = 'AbortError';
  throw error;
}

/**
 * Read a File/Blob into one bounded byte array. The size is checked before any
 * bytes are requested; streamed reads report progress, stop at maxBytes and
 * can be cancelled with AbortSignal. The bounded buffer is still needed for
 * the central-directory ZIP parser, but the caller can never load a larger
 * file than the limit into memory.
 */
export async function readBlobBytesLimited(
  blob: Blob,
  maxBytes: number,
  options: LimitedReadOptions = {},
): Promise<Uint8Array> {
  if (blob.size > maxBytes) {
    throw new Error(`Файл больше лимита ${Math.round(maxBytes / (1024 * 1024))} МБ — импорт отклонён`);
  }
  throwIfAborted(options.signal);
  const total = blob.size;
  options.onProgress?.(0, total);

  if (typeof blob.stream === 'function') {
    const reader = blob.stream().getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    try {
      for (;;) {
        throwIfAborted(options.signal);
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        loaded += value.byteLength;
        if (loaded > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // The rejection below is authoritative even if cancellation fails.
          }
          throw new Error(`Файл больше лимита ${Math.round(maxBytes / (1024 * 1024))} МБ — импорт отклонён`);
        }
        chunks.push(value);
        options.onProgress?.(loaded, total);
      }
    } catch (error) {
      try {
        await reader.cancel();
      } catch {
        // Already closed/cancelled.
      }
      throw error;
    }
    const bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }

  const buffer = new Uint8Array(await blob.arrayBuffer());
  if (buffer.byteLength > maxBytes) {
    throw new Error(`Файл больше лимита ${Math.round(maxBytes / (1024 * 1024))} МБ — импорт отклонён`);
  }
  throwIfAborted(options.signal);
  options.onProgress?.(buffer.byteLength, total);
  return buffer;
}
