import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addressClass,
  outboundPolicy,
  outboundUrl,
  safePost,
  type OutboundPolicy,
} from './outbound.js';
import { webhookSignature } from './webhook.js';
import { hmacSha256 } from './hashing.js';

describe('address checks (SEC-API-7)', () => {
  it('tells public, private and never-allowed addresses apart', () => {
    for (const a of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      expect(`${a} ${addressClass(a)}`).toBe(`${a} public`);
    }
    for (const a of ['10.1.2.3', '172.16.0.1', '192.168.1.1', 'fd00::1', '::ffff:10.0.0.1']) {
      expect(`${a} ${addressClass(a)}`).toBe(`${a} private`);
    }
    for (const a of [
      '127.0.0.1',
      '0.0.0.0',
      '169.254.169.254',
      '100.64.0.1',
      '224.0.0.1',
      '255.255.255.255',
      '::1',
      '::',
      'fe80::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '64:ff9b::a9fe:a9fe',
      '2002:a9fe:a9fe::1',
      'not-an-address',
    ]) {
      expect(`${a} ${addressClass(a)}`).toBe(`${a} blocked`);
    }
  });

  it('allows the private network only when turned on, and plain HTTP only there', () => {
    const cloud = outboundPolicy(false);
    const own = outboundPolicy(true);
    expect(cloud.allows('8.8.8.8', 'https:')).toBe(true);
    expect(cloud.allows('8.8.8.8', 'http:')).toBe(false);
    expect(cloud.allows('192.168.1.5', 'https:')).toBe(false);
    expect(own.allows('192.168.1.5', 'http:')).toBe(true);
    expect(own.allows('127.0.0.1', 'https:')).toBe(false);
    expect(own.allows('169.254.169.254', 'http:')).toBe(false);
  });

  it('refuses addresses that could never be called', () => {
    const cloud = outboundPolicy(false);
    for (const url of [
      'ftp://example.ph/',
      'file:///etc/passwd',
      'https://user:pass@example.ph/',
      'https://localhost/x',
      'https://127.0.0.1/x',
      'https://2130706433/x',
      'https://[::1]/x',
      'http://8.8.8.8/x',
      'http://pos.example.ph/x',
      'nonsense',
    ]) {
      expect(() => outboundUrl(url, cloud), url).toThrow();
    }
    expect(outboundUrl('https://pos.example.ph/hook', cloud).hostname).toBe('pos.example.ph');
  });
});

describe('safePost', () => {
  const hits: { url: string; body: string; host: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      hits.push({ url: req.url ?? '', body, host: req.headers.host ?? '' });
      if (req.url === '/slow') return;
      if (req.url === '/moved') res.writeHead(302, { location: '/elsewhere' });
      res.end('ok');
    });
  });
  let port: number;
  /** Lets the tests reach the server on this machine; the real policy never would. */
  const local: OutboundPolicy = { plainHttp: true, allows: (a) => a === '127.0.0.1' };
  const resolve = () => Promise.resolve([{ address: '127.0.0.1', family: 4 }]);

  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('connects to the address it checked, keeping the name in the request', async () => {
    const url = `http://pos.invalid:${port}/hook`;
    expect(await safePost(url, '{"a":1}', {}, local, { resolve })).toBe(200);
    expect(hits.at(-1)).toEqual({ url: '/hook', body: '{"a":1}', host: `pos.invalid:${port}` });
  });

  it('refuses a name with any address that is not allowed', async () => {
    const before = hits.length;
    const mixed = () =>
      Promise.resolve([
        { address: '127.0.0.1', family: 4 },
        { address: '10.0.0.1', family: 4 },
      ]);
    await expect(
      safePost(`http://pos.invalid:${port}/x`, '', {}, local, { resolve: mixed }),
    ).rejects.toThrow('not allowed');
    await expect(
      safePost(`http://127.0.0.1:${port}/x`, '', {}, outboundPolicy(true)),
    ).rejects.toThrow('not allowed');
    expect(hits).toHaveLength(before);
  });

  it('follows no redirect and does not wait long', async () => {
    const before = hits.length;
    expect(await safePost(`http://127.0.0.1:${port}/moved`, '', {}, local)).toBe(302);
    expect(hits).toHaveLength(before + 1);
    await expect(
      safePost(`http://127.0.0.1:${port}/slow`, '', {}, local, { timeoutMs: 200 }),
    ).rejects.toThrow();
  });
});

describe('webhook signature', () => {
  it('covers the time and the body', () => {
    const at = new Date('2026-12-16T00:00:00Z');
    const t = at.getTime() / 1000;
    const expected = hmacSha256(Buffer.from('s'), `${t}.{}`).toString('hex');
    expect(webhookSignature('s', '{}', at)).toBe(`t=${t},v1=${expected}`);
  });
});
