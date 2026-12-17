/**
 * Clock check (S6.8; security-baseline LG-3). BIR refuses a request whose time is more than 10
 * minutes off (E05), so the sender stops before that, with a margin. Plain SNTP (RFC 4330) over
 * UDP, one packet each way; the server is named in the settings and is one of the few outside
 * addresses the worker may call (INF-6).
 */
import { createSocket } from 'node:dgram';

const NTP_EPOCH_OFFSET_S = 2_208_988_800; // 1900-01-01 to 1970-01-01

function readTimestampMs(buf: Buffer, at: number): number {
  const sec = buf.readUInt32BE(at);
  const frac = buf.readUInt32BE(at + 4);
  return (sec - NTP_EPOCH_OFFSET_S) * 1000 + (frac / 2 ** 32) * 1000;
}

/** How far this machine's clock is behind the server's, in ms (negative: ahead). */
export function sntpOffsetMs(host: string, port = 123, timeoutMs = 3000): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = createSocket('udp4');
    const request = Buffer.alloc(48);
    request[0] = 0x23; // leap 0, version 4, mode 3 (client)
    const t1 = Date.now();
    const finish = (fn: () => void) => {
      clearTimeout(timer);
      socket.close();
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error('The time server did not answer'))),
      timeoutMs,
    );
    socket.once('error', (e) => finish(() => reject(e)));
    socket.once('message', (msg) => {
      const t4 = Date.now();
      if (msg.length < 48) return finish(() => reject(new Error('Short answer from time server')));
      const mode = msg[0]! & 0x07;
      const stratum = msg[1]!;
      if (mode !== 4 || stratum === 0 || stratum > 15) {
        return finish(() => reject(new Error('The time server is not in sync')));
      }
      const t2 = readTimestampMs(msg, 32);
      const t3 = readTimestampMs(msg, 40);
      finish(() => resolve(Math.round((t2 - t1 + (t3 - t4)) / 2)));
    });
    socket.send(request, port, host, (e) => {
      if (e) finish(() => reject(e));
    });
  });
}
