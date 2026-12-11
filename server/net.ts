import { BlockList, isIP, isIPv6 } from 'node:net';

/** Where a reverse proxy may run: loopback and private networks (Docker, LAN). IPv4-mapped IPv6 addresses match too. */
const PROXY_NETS = new BlockList();
for (const [net, prefix] of [
  ['127.0.0.0', 8],
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const) {
  PROXY_NETS.addSubnet(net, prefix, 'ipv4');
}
PROXY_NETS.addAddress('::1', 'ipv6');
PROXY_NETS.addSubnet('fc00::', 7, 'ipv6');

export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  return family !== 0 && PROXY_NETS.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * The client's IP. Behind a trusted proxy that is the rightmost X-Forwarded-For entry: the one the proxy
 * appended itself, so clients can't fake it. Requests from public addresses are never treated as proxied.
 */
export function clientAddress(remote: string | undefined, forwardedFor: string | undefined, trustProxy: boolean): string {
  const peer = remote ?? 'local';
  if (trustProxy && isPrivateAddress(peer)) {
    const last = forwardedFor
      ?.split(',')
      .map((s) => s.trim())
      .findLast(Boolean);
    if (last && isIP(last)) return last;
  }
  return peer;
}

/** The eight hextets of an IPv6 address (zone id dropped, an embedded IPv4 tail converted). */
function hextets(ip: string): string[] {
  const clean = ip.split('%')[0]!.toLowerCase();
  const hex = clean.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) =>
    `${((Number(a) << 8) | Number(b)).toString(16)}:${((Number(c) << 8) | Number(d)).toString(16)}`,
  );
  const [head = '', tail] = hex.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const parts = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return parts.map((p) => (Number.parseInt(p, 16) || 0).toString(16));
}

/**
 * Who a request counts as for rate limits and stream caps: an IPv4 address as is, an IPv6 address by its /64
 * network (one home or phone connection gets a whole /64, so single addresses are free to rotate).
 */
export function addressGroup(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return mapped;
  if (!isIPv6(ip.split('%')[0]!)) return ip;
  return `${hextets(ip).slice(0, 4).join(':')}::/64`;
}
