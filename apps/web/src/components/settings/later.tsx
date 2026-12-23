'use client';

import { type ComponentProps, Suspense } from 'react';
import { later } from '@/lib/later';

/** The larger parts of the settings, which are also opened from a call. Downloaded when they are needed. */

const LaterEffects = later(() => import('./Effects').then((m) => m.Effects));
const LaterQuickSettings = later(() => import('./device').then((m) => m.QuickSettings));

const waiting = (
  <p className="later" role="status">
    <span className="spinner" />
    <span className="hidden-label">Loading</span>
  </p>
);

export const Effects = (props: ComponentProps<typeof LaterEffects>) => (
  <Suspense fallback={waiting}>
    <LaterEffects {...props} />
  </Suspense>
);
export const QuickSettings = (props: ComponentProps<typeof LaterQuickSettings>) => (
  <Suspense fallback={waiting}>
    <LaterQuickSettings {...props} />
  </Suspense>
);
export function preloadSettings(): void {
  LaterEffects.preload();
  LaterQuickSettings.preload();
}
