import { describe, expect, it } from 'vitest';
import { readBlobBytesLimited } from './fileRead';

function streamBlob(bytes: number[]): Blob {
  return {
    size: bytes.length,
    stream: () => new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(bytes));
        controller.close();
      },
    }),
  } as unknown as Blob;
}

describe('readBlobBytesLimited', () => {
  it('rejects an oversized blob before reading it', async () => {
    const blob = new Blob([new Uint8Array(8)]);
    await expect(readBlobBytesLimited(blob, 4)).rejects.toThrow(/лимита/);
  });

  it('reads within the limit and reports progress', async () => {
    const progress: number[] = [];
    const bytes = await readBlobBytesLimited(streamBlob([1, 2, 3, 4]), 4, {
      onProgress: (loaded) => progress.push(loaded),
    });
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4]);
    expect(progress[progress.length - 1]).toBe(4);
  });

  it('honours an already aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(readBlobBytesLimited(streamBlob([1, 2]), 100, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
