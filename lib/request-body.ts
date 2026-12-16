export class RequestError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}
// Enforce the limit during reading, including requests without Content-Length.
export async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const declaredLength = request.headers.get('content-length');
  if (declaredLength && /^\d+$/.test(declaredLength) && Number(declaredLength) > maxBytes) {
    throw new RequestError('This upload is too large.', 413);
  }
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  let bytes = new Uint8Array(0);
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const nextLength = length + value.byteLength;
      if (nextLength > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new RequestError('This upload is too large.', 413);
      }
      if (nextLength > bytes.byteLength) {
        // Keep allocation proportional to the bytes received even when a
        // stream delivers many tiny chunks.
        const grown = new Uint8Array(Math.min(maxBytes, Math.max(nextLength, 4096, bytes.byteLength * 2)));
        grown.set(bytes.subarray(0, length));
        bytes = grown;
      }
      bytes.set(value, length);
      length = nextLength;
    }
  } finally {
    reader.releaseLock();
  }

  return bytes.subarray(0, length);
}

export function decodeJsonBody(bytes: Uint8Array, message = 'Send valid JSON.', fatal = false): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal }).decode(bytes));
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
    throw new RequestError(message);
  }
}

export function jsonObject(value: unknown, message = 'Send a JSON object.'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RequestError(message);
  return value as Record<string, unknown>;
}
