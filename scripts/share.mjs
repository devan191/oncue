// Gives your local copy a public https link for a real meeting: pnpm share
// Audio goes through LiveKit Cloud; this tunnel only carries the website.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');
const stop = (message) => {
  console.error(`\n${message}\n`);
  process.exit(1);
};
if (!process.env.LIVEKIT_PUBLIC_URL?.startsWith('wss://')) {
  stop(
    'Other people cannot reach a LiveKit server on your computer.\n' +
      'Create a free project at https://cloud.livekit.io and put its wss:// address, key and secret in .env.',
  );
}

const children = [];
let closing = false;
function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  for (const c of children) {
    // On Windows, killing a shell leaves what it started running, so end the whole tree.
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
    else c.kill('SIGTERM');
  }
  setTimeout(() => process.exit(code), 1500);
}
process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());

/** One command line, because pnpm is a .cmd file on Windows and needs a shell. */
const run = (command, env = {}) => spawn(command, { shell: true, stdio: 'inherit', env: { ...process.env, ...env } });

console.log('Building the website…');
const build = run('pnpm --filter @interject/web build');
if ((await new Promise((r) => build.on('close', r))) !== 0) stop('The build failed. See the messages above.');

const tunnel = spawn('cloudflared', ['tunnel', '--url', 'http://127.0.0.1:3000'], {
  stdio: ['ignore', 'pipe', 'pipe'],
});
children.push(tunnel);
const link = await new Promise((resolve) => {
  let output = '';
  const read = (data) => {
    output += data;
    const found = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(output);
    if (found && !found[0].includes('//api.')) resolve(found[0]);
  };
  tunnel.stdout.on('data', read);
  tunnel.stderr.on('data', read);
  tunnel.on('error', () =>
    stop(
      'cloudflared is not installed.\n' +
        'Windows: winget install --id Cloudflare.cloudflared   (then open a new terminal)\n' +
        'macOS:   brew install cloudflared',
    ),
  );
  tunnel.on('close', () => !closing && stop(`The tunnel stopped.\n${output.slice(-800)}`));
  setTimeout(() => stop(`No link after 40 seconds.\n${output.slice(-800)}`), 40_000).unref();
});

// The website checks where requests come from, so it has to know its public address.
const env = { WEB_ORIGIN: link };
for (const command of [
  'pnpm --filter @interject/api exec tsx src/main.ts',
  'pnpm --filter @interject/agent exec tsx src/main.ts',
  'pnpm --filter @interject/web start',
]) {
  const c = run(command, env);
  c.on('close', (code) => {
    if (closing) return;
    console.error(`\nStopped: ${command}`);
    shutdown(code ?? 1);
  });
  children.push(c);
}
setTimeout(() => {
  console.log(
    `\n${'='.repeat(70)}\n  Open this yourself, sign in and create the meeting:\n\n  ${link}\n\n  It works while this window is open. Press Ctrl+C to stop.\n${'='.repeat(70)}\n`,
  );
}, 6000);
