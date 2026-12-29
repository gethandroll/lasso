import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { Ctx } from '../src/worker/ctx';
import { FakeStore } from '../src/worker/fake-store';
import { makeFiles } from '../src/worker/files';
import { route } from '../src/worker/router';

const ctx: Ctx = {
  caller: { kind: 'agent', name: 'builder' },
  store: new FakeStore(),
  files: makeFiles(env.FILES),
  announce: () => {
    throw new Error('a file put announces nothing');
  },
  env: {} as Env,
  now: () => '2026-12-01T00:00:00.000Z',
};
const enc = encodeURIComponent;
const put = (key: string, body: BodyInit, type: string) =>
  route(new Request(`https://lasso.test/api/files/${enc(key)}`, { method: 'PUT', headers: { 'content-type': type }, body }), ctx);
const get = (key: string, headers: Record<string, string> = {}) => route(new Request(`https://lasso.test/api/files/${enc(key)}`, { headers }), ctx);

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 255]);
const policy = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";

describe('attachments', () => {
  it('reads a png back with the same bytes and type', async () => {
    const response = await put('acme/app/a.png', png, 'image/png');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: 'a.png', type: 'image/png', key: 'acme/app/a.png' });
    const read = await get('acme/app/a.png');
    expect(read.status).toBe(200);
    expect(read.headers.get('content-type')).toBe('image/png');
    expect(read.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(read.headers.get('x-content-type-options')).toBe('nosniff');
    expect(read.headers.get('content-security-policy')).toBeNull();
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(png);
  });
  it('refuses 10 MB plus one byte and keeps 10 MB', async () => {
    expect((await put('big.png', new Uint8Array(10 * 1024 * 1024 + 1), 'image/png')).status).toBe(400);
    expect((await get('big.png')).status).toBe(404);
    expect((await put('max.png', new Uint8Array(10 * 1024 * 1024), 'image/png')).status).toBe(200);
  });
  it('refuses a type that is not kept', async () => {
    expect((await put('a.zip', png, 'application/zip')).status).toBe(400);
    expect((await get('a.zip')).status).toBe(404);
  });
  it('refuses a key no attachment can name', async () => {
    for (const key of ['acme/app/my film.mp4', 'acme//film.mp4', 'a'.repeat(201)]) {
      expect((await put(key, png, 'video/mp4')).status).toBe(400);
      expect((await get(key)).status).toBe(404);
    }
  });
  it('serves an svg and an html sandboxed', async () => {
    await put('s.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml');
    await put('h.html', '<p>hi</p>', 'text/html');
    for (const key of ['s.svg', 'h.html']) {
      expect((await get(key)).headers.get('content-security-policy')).toBe(policy);
    }
    expect((await get('h.html')).headers.get('content-type')).toBe('text/html');
  });
  it('answers 404 for a missing key', async () => {
    expect((await get('nothing/here.png')).status).toBe(404);
  });
  it('round-trips a key with slashes', async () => {
    await put('acme/app/alpha/shots/one.png', png, 'image/png');
    expect(new Uint8Array(await (await get('acme/app/alpha/shots/one.png')).arrayBuffer())).toEqual(png);
  });
  it.each(['video/mp4', 'video/webm'])('keeps a film of type %s and serves it as that type and no other', async (type) => {
    expect((await put('acme/app/film', png, type)).status).toBe(200);
    const read = await get('acme/app/film');
    expect(read.status).toBe(200);
    expect(read.headers.get('content-type')).toBe(type);
    expect(read.headers.get('x-content-type-options')).toBe('nosniff');
    expect(read.headers.get('accept-ranges')).toBe('bytes');
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(png);
  });
});

// Safari plays no film from a server that does not answer a byte range with that range.
describe('a byte range of a file', () => {
  const range = async (header: string) => {
    await put('film.mp4', png, 'video/mp4');
    const read = await get('film.mp4', { range: header });
    return {
      status: read.status,
      range: read.headers.get('content-range'),
      length: read.headers.get('content-length'),
      type: read.headers.get('content-type'),
      bytes: [...new Uint8Array(await read.arrayBuffer())],
    };
  };
  const part = (from: number, to: number) => ({
    status: 206,
    range: `bytes ${from}-${to}/12`,
    length: String(to - from + 1),
    type: 'video/mp4',
    bytes: Array.from(png.slice(from, to + 1)),
  });
  it.each([
    ['its first two bytes, which Safari asks for first', 'bytes=0-1', 0, 1],
    ['from a byte to the end', 'bytes=4-', 4, 11],
    ['the last bytes', 'bytes=-3', 9, 11],
    ['more last bytes than there are', 'bytes=-99', 0, 11],
    ['past the end, cut to the end', 'bytes=10-99', 10, 11],
  ])('answers %s', async (_name, header, from, to) => {
    expect(await range(header)).toEqual(part(from, to));
  });
  it.each(['bytes=12-', 'bytes=40-50', 'bytes=-0'])('refuses %s, which holds none of it', async (header) => {
    expect(await range(header)).toMatchObject({ status: 416, range: 'bytes */12', bytes: [] });
  });
  it.each(['bytes=5-2', 'bytes=-', 'bytes=0-1,4-5', 'lines=0-1'])('answers the whole file to %s', async (header) => {
    expect(await range(header)).toMatchObject({ status: 200, range: null, bytes: [...png] });
  });
  it('keeps an svg sandboxed', async () => {
    await put('s.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml');
    const read = await get('s.svg', { range: 'bytes=0-3' });
    expect(read.status).toBe(206);
    expect(read.headers.get('content-security-policy')).toBe(policy);
    await read.arrayBuffer();
  });
  it('answers 404 for a missing key', async () => {
    expect((await get('nothing/here.mp4', { range: 'bytes=0-1' })).status).toBe(404);
  });
});
