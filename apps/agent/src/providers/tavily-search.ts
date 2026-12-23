import { z } from 'zod';
import { ProviderError, type SearchResult, type WebSearch } from './types.ts';

const Answer = z.object({
  results: z.array(z.object({ title: z.string().nullish(), url: z.string(), content: z.string().nullish() })),
});

/** Searches the web and returns passages instead of pages: https://docs.tavily.com */
export class TavilySearch implements WebSearch {
  readonly name = 'tavily';
  constructor(private readonly options: { apiKey: string; baseUrl?: string; timeoutMs?: number }) {}

  async search(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
    const limit = AbortSignal.timeout(this.options.timeoutMs ?? 6000);
    const res = await fetch(`${this.options.baseUrl ?? 'https://api.tavily.com'}/search`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.options.apiKey}`, 'content-type': 'application/json' },
      // Somebody is waiting on the line. `fast` costs one credit, like `basic`.
      body: JSON.stringify({ query, search_depth: 'fast', chunks_per_source: 2, max_results: 4 }),
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    if (!res.ok) throw new ProviderError('search', (await res.text()).slice(0, 200), res.status);
    const parsed = Answer.safeParse(await res.json());
    if (!parsed.success) throw new ProviderError('search', 'answered with something unexpected');
    return parsed.data.results
      .filter((r) => /^https?:\/\//.test(r.url) && r.content)
      .map((r) => ({ title: r.title?.trim() || new URL(r.url).hostname, url: r.url, text: r.content ?? '' }));
  }
}
