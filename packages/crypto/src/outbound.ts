/**
 * Calls to addresses that a user typed in (SEC-API-7, against server-side request forgery): the
 * name is looked up once, every address it has is checked, the connection goes to a checked
 * address, no redirect is followed and the wait is short.
 */
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

export type AddressClass = 'public' | 'private' | 'blocked';

function list(entries: readonly (readonly [string, number])[]): BlockList {
  const block = new BlockList();
  for (const [address, prefix] of entries) {
    block.addSubnet(address, prefix, isIP(address) === 6 ? 'ipv6' : 'ipv4');
  }
  return block;
}

/** A client's own network. */
const PRIVATE = list([
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['fc00::', 7],
]);

/** Never called: this machine, link-local (cloud metadata), carrier NAT and special ranges. */
const BLOCKED_V4 = list([
  ['0.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]);
/** IPv6 that is not an ordinary public address, including forms that carry an IPv4 one. */
const BLOCKED_V6 = list([
  ['::', 96],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
]);

export function addressClass(address: string): AddressClass {
  const family = isIP(address);
  if (family === 4) {
    if (BLOCKED_V4.check(address, 'ipv4')) return 'blocked';
    return PRIVATE.check(address, 'ipv4') ? 'private' : 'public';
  }
  if (family === 6) {
    // "::ffff:1.2.3.4" is the IPv4 address it carries (BlockList reads it that way).
    if (address.toLowerCase().startsWith('::ffff:')) {
      const v4 = address.slice(7);
      return isIP(v4) === 4 ? addressClass(v4) : 'blocked';
    }
    if (BLOCKED_V6.check(address, 'ipv6')) return 'blocked';
    return PRIVATE.check(address, 'ipv6') ? 'private' : 'public';
  }
  return 'blocked';
}

export interface OutboundPolicy {
  /** Whether a call to this address over this protocol may be made. */
  allows(address: string, protocol: 'http:' | 'https:'): boolean;
  /** Set when http:// may be used at all: for the client's own network. */
  plainHttp?: boolean;
}

/**
 * Public addresses over HTTPS only. A client that runs EIRS on its own server may also allow its
 * own network, where plain HTTP is accepted.
 */
export function outboundPolicy(privateNetworkAllowed: boolean): OutboundPolicy {
  return {
    plainHttp: privateNetworkAllowed,
    allows(address, protocol) {
      const kind = addressClass(address);
      if (kind === 'public') return protocol === 'https:';
      return kind === 'private' && privateNetworkAllowed;
    },
  };
}

export class OutboundRefused extends Error {}

/** Parses the address a user typed; throws OutboundRefused for one that could never be called. */
export function outboundUrl(value: string, policy: OutboundPolicy): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OutboundRefused('Enter a full address, such as https://pos.example.ph/eirs');
  }
  const protocol = url.protocol;
  if (protocol !== 'https:' && protocol !== 'http:') {
    throw new OutboundRefused('The address must start with https://');
  }
  if (url.username || url.password) {
    throw new OutboundRefused('Leave user names and passwords out of the address');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (!policy.allows(host, protocol)) throw new OutboundRefused('This address is not allowed');
  } else if (host === 'localhost' || host.endsWith('.localhost')) {
    throw new OutboundRefused('This address is not allowed');
  } else if (protocol === 'http:' && !policy.plainHttp) {
    throw new OutboundRefused('The address must start with https://');
  }
  return url;
}

export interface Address {
  address: string;
  family: number;
}

const resolveAll = (host: string): Promise<Address[]> => lookup(host, { all: true });

/** POSTs the body and returns the response status. The response itself is thrown away. */
export async function safePost(
  value: string,
  body: string,
  headers: Record<string, string>,
  policy: OutboundPolicy,
  opts: { timeoutMs?: number; resolve?: (host: string) => Promise<Address[]> } = {},
): Promise<number> {
  const url = outboundUrl(value, policy);
  const protocol = url.protocol as 'http:' | 'https:';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 5000);
  const literal = isIP(host);
  const found = literal
    ? [{ address: host, family: literal }]
    : await (opts.resolve ?? resolveAll)(host);
  // One bad address refuses the name, so it cannot be swapped between the check and the call.
  const first = found[0];
  if (!first || !found.every((a) => policy.allows(a.address, protocol))) {
    throw new OutboundRefused('This address is not allowed');
  }
  const pinned: LookupFunction = (_host, options, callback) => {
    if (options.all) callback(null, [first]);
    else callback(null, first.address, first.family);
  };
  const send = protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(
      url,
      {
        method: 'POST',
        headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
        lookup: pinned,
        agent: false,
        signal,
      },
      (res) => {
        resolve(res.statusCode ?? 0);
        res.destroy();
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}
