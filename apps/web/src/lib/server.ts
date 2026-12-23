import 'server-only';
import { cookies } from 'next/headers';

/**
 * Asks the API while the page is being prepared, so that it arrives with its content instead of filling in
 * afterwards. Null if anything goes wrong: the browser then asks again and explains the problem.
 */
export async function fromApi<T>(path: string): Promise<T | null> {
  try {
    const cookie = (await cookies()).toString();
    if (!cookie) return null;
    const res = await fetch(new URL(`/v1${path}`, process.env.API_URL ?? 'http://localhost:4000'), {
      headers: { cookie },
      cache: 'no-store',
      signal: AbortSignal.timeout(2000),
    });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}
