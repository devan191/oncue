'use client';

import { Plus, Prohibit, Trash } from '@phosphor-icons/react';
import type { LocalVideoTrack } from 'livekit-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  addBackdrop,
  BACKDROPS,
  backdropAddress,
  MAX_OWN,
  type OwnBackdrop,
  ownBackdrops,
  removeBackdrop,
} from '@/lib/effects/backdrops';
import { EffectsEngine } from '@/lib/effects/engine';
import { warmUp } from '@/lib/effects/finder';
import { DEFAULT_LOOK, FILTERS, type FilterId, isPlain, type Look } from '@/lib/effects/look';
import { snapshot } from '@/lib/effects/processor';
import { changeLook, changeSettings, useSettings } from '@/lib/settings';
import { Switch } from '../ui/Field';
import { Segments } from '../ui/Segments';
import { Slider } from '../ui/Slider';

type Tab = 'background' | 'appearance' | 'filters';

/** Everything that changes how you look. The same panel before a call, during it and in the settings. */
export function Effects({ track }: { track: LocalVideoTrack | null }) {
  const [tab, setTab] = useState<Tab>('background');
  const { look } = useSettings();
  // Whoever opens this is about to choose a background. Then it is there at the first click.
  useEffect(() => void warmUp().catch(() => {}), []);
  return (
    <div className="effects">
      <Segments
        label="Effects"
        value={tab}
        options={[
          { id: 'background', label: 'Background' },
          { id: 'appearance', label: 'Appearance' },
          { id: 'filters', label: 'Filters' },
        ]}
        onChange={setTab}
      />
      {tab === 'background' && <Backgrounds look={look} />}
      {tab === 'appearance' && <Appearance look={look} />}
      {tab === 'filters' && <Filters look={look} track={track} />}
      <button
        type="button"
        className="link"
        disabled={isPlain(look)}
        onClick={() => changeSettings({ look: DEFAULT_LOOK })}
      >
        Remove all effects
      </button>
    </div>
  );
}

function Backgrounds({ look }: { look: Look }) {
  const [own, setOwn] = useState<Array<OwnBackdrop & { url: string }>>([]);
  const [problem, setProblem] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const read = useCallback(async () => {
    const all = await ownBackdrops();
    setOwn(all.map((b) => ({ ...b, url: URL.createObjectURL(b.picture) })));
  }, []);
  useEffect(() => void read(), [read]);
  useEffect(() => () => own.forEach((b) => void URL.revokeObjectURL(b.url)), [own]);

  const add = async (file: File | undefined) => {
    if (!file) return;
    setProblem('');
    try {
      const { id } = await addBackdrop(file);
      await read();
      changeLook({ background: `image:${id}` });
    } catch {
      setProblem('That file could not be used. Try a JPEG or PNG picture.');
    }
  };
  const remove = async (id: string) => {
    if (look.background === `image:${id}`) changeLook({ background: 'none' });
    await removeBackdrop(id);
    await read();
  };
  const tile = (background: Look['background'], label: string, inside: React.ReactNode) => (
    <button
      key={background}
      type="button"
      className="look"
      aria-pressed={look.background === background}
      onClick={() => changeLook({ background })}
    >
      <span className="look-picture">{inside}</span>
      {label}
    </button>
  );

  return (
    <div className="stack">
      <div className="looks">
        {tile('none', 'None', <Prohibit size={24} />)}
        {tile('blur', 'Blur', <span className="look-blur" />)}
        {/* biome-ignore-start lint/performance/noImgElement: small local files, and blobs */}
        {BACKDROPS.map((b) =>
          tile(
            `image:${b.id}`,
            b.label,
            <img
              src={backdropAddress(b.id, 320)}
              srcSet={`${backdropAddress(b.id, 160)} 160w, ${backdropAddress(b.id, 320)} 320w`}
              sizes="8rem"
              width={160}
              height={90}
              alt=""
              loading="lazy"
              decoding="async"
            />,
          ),
        )}
        {own.map((b, i) => (
          <span key={b.id} className="look-own">
            {tile(`image:${b.id}`, `Yours ${i + 1}`, <img src={b.url} alt="" />)}
            <button
              type="button"
              className="look-remove"
              aria-label={`Delete your background ${i + 1}`}
              onClick={() => remove(b.id)}
            >
              <Trash size={14} weight="bold" />
            </button>
          </span>
        ))}
        {/* biome-ignore-end lint/performance/noImgElement: see above */}
        {own.length < MAX_OWN && (
          <button type="button" className="look" onClick={() => input.current?.click()}>
            <span className="look-picture add">
              <Plus size={22} weight="bold" />
            </span>
            Add yours
          </button>
        )}
        <input
          ref={input}
          type="file"
          accept="image/*"
          hidden
          aria-label="Your own background"
          onChange={(e) => {
            void add(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      {look.background === 'blur' && (
        <Slider label="Blur strength" value={look.blur} min={10} onChange={(blur) => changeLook({ blur })} />
      )}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <p className="hint">Your own pictures stay in this browser.</p>
    </div>
  );
}

function Appearance({ look }: { look: Look }) {
  return (
    <div className="rows">
      <Slider label="Touch up my appearance" value={look.touchUp} onChange={(touchUp) => changeLook({ touchUp })} />
      <Slider
        label="Portrait light"
        value={look.portraitLight}
        onChange={(portraitLight) => changeLook({ portraitLight })}
      />
      <Slider
        label="Brightness"
        value={look.brightness}
        min={-50}
        max={50}
        show={`${look.brightness > 0 ? '+' : ''}${look.brightness}`}
        onChange={(brightness) => changeLook({ brightness })}
      />
      <Switch
        label="Adjust for low light"
        hint="Brightens your picture when the room is dark."
        checked={look.lowLight}
        onChange={(e) => changeLook({ lowLight: e.target.checked })}
      />
      <Switch
        label="Keep me in the middle"
        hint="Follows you and zooms in gently when you move."
        checked={look.framing}
        onChange={(e) => changeLook({ framing: e.target.checked })}
      />
    </div>
  );
}

const PREVIEW = { w: 192, h: 120 };

/** For people without a camera. */
async function stockPicture(): Promise<OffscreenCanvas> {
  const image = await createImageBitmap(await (await fetch(backdropAddress('studio', 320))).blob());
  const canvas = new OffscreenCanvas(PREVIEW.w, PREVIEW.h);
  canvas.getContext('2d')?.drawImage(image, 0, 0, PREVIEW.w, PREVIEW.h);
  image.close();
  return canvas;
}

function Filters({ look, track }: { look: Look; track: LocalVideoTrack | null }) {
  const canvases = useRef(new Map<FilterId, HTMLCanvasElement>());
  const { mirror } = useSettings();

  // Your own face shows what a filter does better than any stock picture.
  useEffect(() => {
    let gone = false;
    let engine: EffectsEngine | null = null;
    const surface = new OffscreenCanvas(PREVIEW.w, PREVIEW.h);
    const draw = async () => {
      const picture = (track && (await snapshot(track, PREVIEW.w, PREVIEW.h))) ?? (await stockPicture());
      if (gone) return;
      engine ??= new EffectsEngine(surface, DEFAULT_LOOK);
      for (const [id, canvas] of canvases.current) {
        await engine.setLook({ ...DEFAULT_LOOK, filter: id });
        engine.draw(picture, PREVIEW.w, PREVIEW.h);
        canvas.getContext('2d')?.drawImage(surface, 0, 0);
      }
    };
    draw().catch(() => {});
    const timer = setInterval(() => draw().catch(() => {}), 4000);
    return () => {
      gone = true;
      clearInterval(timer);
      engine?.destroy();
    };
  }, [track]);

  return (
    <div className="looks">
      {(Object.keys(FILTERS) as FilterId[]).map((id) => (
        <button
          key={id}
          type="button"
          className="look"
          aria-pressed={look.filter === id}
          onClick={() => changeLook({ filter: id })}
        >
          <span className="look-picture">
            <canvas
              width={PREVIEW.w}
              height={PREVIEW.h}
              className={track && mirror ? 'mirror' : ''}
              ref={(el) => {
                if (el) canvases.current.set(id, el);
                return () => void canvases.current.delete(id);
              }}
            />
          </span>
          {FILTERS[id].label}
        </button>
      ))}
    </div>
  );
}
