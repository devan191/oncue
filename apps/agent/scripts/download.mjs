// Downloads that survive a bad connection. Shared by the setup scripts.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const mb = (n) => (n / 1e6).toFixed(0);

export async function checksum(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

function timeLeft(bytes, perSecond) {
  const s = bytes / perSecond;
  if (!Number.isFinite(s)) return '';
  return s < 90 ? `, ${Math.ceil(s)} s left` : `, ${Math.round(s / 60)} min left`;
}

/** Carries on where it stopped, also after the program was closed. Nothing half done gets the final name. */
export async function download({ what, url, to, sha256 }, folder, { attempts = 8, pauseMs = 1000 } = {}) {
  const target = path.join(folder, to);
  if (existsSync(target) && (await checksum(target)) === sha256) return console.log(`  Have ${what} already`);
  const part = `${target}.part`;
  let damaged = 0;
  let tries = 0;
  for (;;) {
    const had = existsSync(part) ? statSync(part).size : 0;
    try {
      const res = await fetch(url, { headers: had ? { range: `bytes=${had}-` } : {} });
      // 416: everything is here already.
      if (res.status !== 416) {
        if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`);
        const more = res.status === 206;
        const from = more ? had : 0;
        let done = from;
        const total = done + Number(res.headers.get('content-length') ?? 0);
        const started = Date.now();
        let shown = 0;
        const progress = new Transform({
          transform(chunk, _encoding, next) {
            done += chunk.length;
            if (Date.now() - shown > 500 || done === total) {
              shown = Date.now();
              const left = timeLeft(total - done, ((done - from) * 1000) / (Date.now() - started));
              process.stdout.write(`\r  Downloading ${what}: ${mb(done)} of ${mb(total)} MB${left}          `);
            }
            next(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(res.body), progress, createWriteStream(part, { flags: more ? 'a' : 'w' }));
        process.stdout.write('\n');
      }
      if ((await checksum(part)) !== sha256) {
        rmSync(part);
        // Once can be bad luck. Twice is a different file, and no reason to fetch gigabytes again and again.
        if (++damaged === 2)
          throw Object.assign(new Error('the file is not the one that was expected'), { stop: true });
        throw Object.assign(new Error('the file arrived damaged'), { again: true });
      }
      return renameSync(part, target);
    } catch (e) {
      // Only attempts that got nowhere count: a large file over a poor line may need many.
      const have = existsSync(part) ? statSync(part).size : 0;
      tries = have > had || e.again ? 1 : tries + 1;
      if (e.stop || tries === attempts) throw e;
      console.log(`\n  Interrupted: ${e.cause?.code ?? e.message}. Trying again…`);
      await new Promise((r) => setTimeout(r, Math.min(15_000, pauseMs * 2 ** tries)));
    }
  }
}
