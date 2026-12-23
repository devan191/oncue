import { execFile } from 'node:child_process';

/**
 * Windows 11 runs programs without a window of their own on less power. Measured on an i7-12650H, the voice
 * then makes 0.9 seconds of speech in a second, which is heard as one small gap after another. Without the
 * limit it makes 2. A higher priority changes nothing about it; only this setting does.
 *
 * It is a call into Windows that Node does not offer, so PowerShell makes it. It needs no special rights,
 * concerns this one process and ends with it.
 */
const SCRIPT = (pid: number) => `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Power {
  [StructLayout(LayoutKind.Sequential)] public struct State { public uint Version, Control, Value; }
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
  [DllImport("kernel32.dll")] static extern bool SetProcessInformation(IntPtr process, int kind, ref State s, int size);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  public static bool Full(int id) {
    IntPtr process = OpenProcess(0x0200, false, id);
    if (process == IntPtr.Zero) return false;
    // Kind 4 is power throttling. Taking control of it (1) and leaving it off (0) means: never slow down.
    State s = new State { Version = 1, Control = 1, Value = 0 };
    bool done = SetProcessInformation(process, 4, ref s, Marshal.SizeOf(s));
    CloseHandle(process);
    return done;
  }
}
'@
if (-not [Power]::Full(${pid})) { exit 1 }
`;

/** Resolves false if it was refused. The voice works without it, only slower. */
export function fullSpeed(pid: number | undefined): Promise<boolean> {
  if (process.platform !== 'win32' || !pid) return Promise.resolve(false);
  const command = Buffer.from(SCRIPT(pid), 'utf16le').toString('base64');
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', command],
      { windowsHide: true, timeout: 20_000 },
      (error) => resolve(!error),
    );
  });
}
