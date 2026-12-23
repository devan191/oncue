'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ApiFailure } from './api';

/** The last answer to every question, so a page seen before is there at once and refreshes quietly. */
const answers = new Map<string, unknown>();

interface Options<T> {
  key: string;
  /** What the server already found out while preparing the page. */
  initial?: T | null;
  poll?: (data: T) => number | null;
}

/** Loads on mount, optionally keeps polling, and sends signed-out visitors to sign in. */
export function useLoad<T>(load: () => Promise<T>, { key, initial, poll }: Options<T>) {
  const [data, setData] = useState<T | null>(() => initial ?? (answers.get(key) as T | undefined) ?? null);
  const [error, setError] = useState<ApiFailure | null>(null);

  const reload = useCallback(async () => {
    try {
      const fresh = await load();
      answers.set(key, fresh);
      setData(fresh);
      setError(null);
    } catch (e) {
      if (e instanceof ApiFailure && e.status === 401) {
        leave(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
        return;
      }
      setError(e instanceof ApiFailure ? e : new ApiFailure(0, 'unknown', 'Something went wrong. Reload the page.'));
    }
  }, [load, key]);

  useEffect(() => void reload(), [reload]);
  const every = data && poll ? poll(data) : null;
  useEffect(() => {
    if (!every) return;
    const timer = setInterval(() => void reload(), every);
    return () => clearInterval(timer);
  }, [every, reload]);
  /** Shows a change at once, before the server has confirmed it. The next reload has the last word. */
  const show = useCallback(
    (next: T) => {
      answers.set(key, next);
      setData(next);
    },
    [key],
  );
  return { data, error, reload, show };
}

/** A full page load, so nothing of the person who signs out stays in memory for the next one. */
export const leave = (to: string) => location.replace(to);

const never = () => () => {};
/** False only while the page from the server comes to life: it knows neither the time zone nor the devices. */
export const useInBrowser = () =>
  useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
