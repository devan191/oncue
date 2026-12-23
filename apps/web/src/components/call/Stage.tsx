'use client';

import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
import { focus, grid, type Rect } from '@/lib/layout';
import type { Person } from '@/lib/use-room';
import { AgentTile, PersonTile, ScreenTile, type TileActions } from './Tiles';

interface Props extends TileActions {
  people: Person[];
  hideSelf: boolean;
  pinned: string | null;
  agentTile: Omit<Parameters<typeof AgentTile>[0], 'person' | 'pinned' | 'onPin'>;
}

const GAP = 12;
const box = (r: Rect): CSSProperties => ({
  width: r.w,
  height: r.h,
  transform: `translate(${r.x}px, ${r.y}px)`,
});

/**
 * Places every tile itself, so that tiles glide to their new place when somebody joins, leaves,
 * shares or is pinned, instead of jumping.
 */
export function Stage({ people: everyone, hideSelf, pinned, agentTile, ...actions }: Props) {
  // Alone in the call there is nobody else to look at.
  const people = useMemo(
    () => (hideSelf && everyone.length > 1 ? everyone.filter((p) => !p.isMe) : everyone),
    [everyone, hideSelf],
  );
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const observer = new ResizeObserver(([e]) => e && setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Your own screen is not shown to you: it would be a picture of a picture of a picture.
  const sharing = people.filter((p) => p.screen && !p.isMe);
  const screens = useMemo(() => people.filter((p) => p.screen && !p.isMe).map((p) => `screen:${p.id}`), [people]);
  const mainKey = pinned && (screens.includes(pinned) || people.some((p) => p.id === pinned)) ? pinned : screens[0];

  const placed = useMemo(() => {
    const out = new Map<string, { rect: Rect; floating?: boolean; main?: boolean }>();
    const { w, h } = size;
    const keys = [...screens, ...people.map((p) => p.id)];
    if (mainKey) {
      const rest = keys.filter((k) => k !== mainKey);
      const { main, strip } = focus(rest.length, w, h, GAP);
      out.set(mainKey, { rect: main, main: true });
      rest.forEach((k, i) => {
        out.set(k, { rect: strip[i] as Rect });
      });
      return out;
    }
    const self = people.find((p) => p.isMe);
    if (self && people.length === 2) {
      // Two of you: the other one fills the stage and you float in the corner.
      const other = people.find((p) => !p.isMe) as Person;
      const fw = Math.min(248, w * 0.32);
      const fh = w < h ? fw * 1.3 : (fw * 9) / 16;
      out.set(other.id, { rect: { x: 0, y: 0, w, h }, main: true });
      out.set(self.id, { rect: { x: w - fw - 16, y: h - fh - 16, w: fw, h: fh }, floating: true });
      return out;
    }
    grid(keys.length, w, h, GAP).forEach((rect, i) => {
      out.set(keys[i] as string, { rect });
    });
    return out;
  }, [size, people, screens, mainKey]);

  return (
    <div className="stage" ref={root}>
      {size.w > 0 && (
        <>
          {sharing.map((p) => {
            const at = placed.get(`screen:${p.id}`);
            return (
              at && (
                <div key={`screen:${p.id}`} className="slot" style={box(at.rect)}>
                  <ScreenTile person={p} pinned={pinned === `screen:${p.id}`} onPin={actions.onPin} />
                </div>
              )
            );
          })}
          {people.map((p) => {
            const at = placed.get(p.id);
            if (!at) return null;
            const small = at.rect.w < 260 || at.rect.h < 150;
            return (
              <div
                key={p.id}
                className={`slot${at.floating ? ' floating' : ''}${small ? ' small' : ''}`}
                style={{ ...box(at.rect), '--tile': `${Math.min(at.rect.w, at.rect.h)}px` } as CSSProperties}
              >
                {p.isAgent ? (
                  <AgentTile
                    {...agentTile}
                    person={p}
                    pinned={pinned === p.id}
                    onPin={actions.onPin}
                    size={Math.min(at.rect.w, at.rect.h)}
                  />
                ) : (
                  <PersonTile {...actions} person={p} pinned={pinned === p.id} />
                )}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
