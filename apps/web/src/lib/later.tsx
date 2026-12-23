import { type ComponentType, use } from 'react';

/**
 * A component that is downloaded when it is first shown, or earlier with `preload`. Unlike React.lazy, one that has
 * arrived is drawn at once, without a moment of its placeholder: nothing here may blink.
 */
export function later<P extends object>(load: () => Promise<ComponentType<P>>) {
  let ready: ComponentType<P> | null = null;
  let loading: Promise<ComponentType<P>> | null = null;
  const fetchIt = () => {
    loading ??= load().then((c) => {
      ready = c;
      return c;
    });
    return loading;
  };
  const preload = () => {
    if (ready) return;
    fetchIt().catch(() => {
      // Perhaps the connection was gone for a moment. Whoever needs it later asks again.
      loading = null;
    });
  };
  // biome-ignore lint/correctness/noComponentHookFactories: only ever called at the top of a file, once per component
  function Later(props: P) {
    const Component = ready ?? use(fetchIt());
    return <Component {...props} />;
  }
  return Object.assign(Later, { preload });
}

/** Runs something once the page has nothing better to do. Returns a way to call it off. */
export function whenIdle(run: () => void): () => void {
  if (typeof requestIdleCallback === 'undefined') {
    const timer = setTimeout(run, 1000);
    return () => clearTimeout(timer);
  }
  const id = requestIdleCallback(run, { timeout: 4000 });
  return () => cancelIdleCallback(id);
}
