export class RequestBodyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const invalid = () => new RequestBodyError(400, 'Некорректные данные запроса.');
const tooLarge = () => new RequestBodyError(413, 'Слишком большой запрос.');

export async function readJSON(req, maxBytes) {
  const body = req.body;
  if (!body) throw invalid();
  const length = req.headers.get('content-length');
  if (length !== null && Number(length) > maxBytes) {
    await body.cancel().catch(() => {});
    throw tooLarge();
  }
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(value);
    }
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalid();
    return data;
  } catch (error) {
    if (error instanceof RequestBodyError) throw error;
    throw invalid();
  } finally {
    reader.releaseLock();
  }
}
