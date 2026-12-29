import { PlanInput } from '../shared/records';
import { json, refuse, type Routes } from './ctx';
import { checkFile } from './fake-files';
import type { Files, Part } from './files-types';
import { Refused } from './store/types';

/** The files in R2, one object per key, with the type kept as its content type. */
export function makeFiles(bucket: R2Bucket): Files {
  return {
    async put(key, bytes, type, name = key.split('/').at(-1)!) {
      checkFile(bytes, type);
      await bucket.put(key, bytes, { httpMetadata: { contentType: type } });
      return { name, type, key };
    },
    async size(key) {
      return (await bucket.head(key))?.size ?? null;
    },
    async get(key, part) {
      const object = await bucket.get(key, { range: part });
      return object ? { bytes: object.body, type: object.httpMetadata?.contentType ?? 'application/octet-stream' } : null;
    },
  };
}

/**
 * The part of a file of `size` bytes a Range header asks for: undefined when the header is not one byte range, which
 * is answered with the whole file, and null when the file holds none of it.
 */
function partOf(header: string, size: number): Part | null | undefined {
  const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(header) ?? [];
  if (!first && !last) return undefined;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  if (first && last && Number(last) < start) return undefined;
  return start < size ? { offset: start, length: end - start + 1 } : null;
}

/** A served svg or html may not run script as the site. */
const SANDBOX = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";

/** PUT and GET /api/files/:key. The key arrives encodeURIComponent-encoded in one segment. */
export const filesRoutes: Routes = async (request, ctx) => {
  const match = /^\/api\/files\/([^/]+)$/.exec(new URL(request.url).pathname);
  if (!match) return null;
  const key = decodeURIComponent(match[1]!);
  if (request.method === 'PUT') {
    const type = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    const named = PlanInput.shape.key.safeParse(key);
    if (!named.success) throw new Refused(named.error.issues[0]!.message);
    return json(await ctx.files.put(key, await request.arrayBuffer(), type));
  }
  if (request.method === 'GET') {
    const size = await ctx.files.size(key);
    if (size === null) return refuse(404, 'no such file');
    const part = partOf(request.headers.get('range') ?? '', size);
    if (part === null) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    const file = await ctx.files.get(key, part);
    if (!file) return refuse(404, 'no such file');
    const headers = new Headers({
      'content-type': file.type,
      'content-length': String(part?.length ?? size),
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    if (part) headers.set('content-range', `bytes ${part.offset}-${part.offset + part.length - 1}/${size}`);
    if (file.type === 'image/svg+xml' || file.type === 'text/html') headers.set('content-security-policy', SANDBOX);
    return new Response(file.bytes, { status: part ? 206 : 200, headers });
  }
  return null;
};
