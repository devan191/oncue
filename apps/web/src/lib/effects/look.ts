/** An outline this quick can wait for its own picture at 30 a second. */
export const PROMPT_MS = 34;

/** How somebody wants to look on camera. Everything is applied in their own browser, before anything is sent. */
export interface Look {
  background: 'none' | 'blur' | `image:${string}`;
  /** 0 to 100. */
  blur: number;
  /** Softer skin. 0 to 100. */
  touchUp: number;
  /** Brightens a dark picture by itself. */
  lowLight: boolean;
  /** -50 to 50. */
  brightness: number;
  /** Lights the face and dims the room. 0 to 100. */
  portraitLight: number;
  /** Keeps the person in the middle. */
  framing: boolean;
  filter: FilterId;
}

export const DEFAULT_LOOK: Look = {
  background: 'none',
  blur: 60,
  touchUp: 0,
  lowLight: false,
  brightness: 0,
  portraitLight: 0,
  framing: false,
  filter: 'none',
};

export type FilterId = 'none' | 'fresh' | 'golden' | 'cool' | 'film' | 'rose' | 'mono' | 'noir';

/** One colour recipe per filter, so a new one is a line here and not a new shader. */
export interface Grade {
  label: string;
  /** Multiplied with red, green and blue. */
  tint: [number, number, number];
  /** 1 is unchanged. */
  saturation: number;
  contrast: number;
  /** Raises the blacks, for a printed look. */
  lift: number;
  /** Darkens the corners. */
  vignette: number;
}
const plain = { tint: [1, 1, 1], saturation: 1, contrast: 1, lift: 0, vignette: 0 } satisfies Omit<Grade, 'label'>;
export const FILTERS: Record<FilterId, Grade> = {
  none: { label: 'None', ...plain },
  fresh: { label: 'Fresh', ...plain, tint: [1.02, 1.03, 1.02], saturation: 1.18, contrast: 1.06 },
  golden: { label: 'Golden', ...plain, tint: [1.09, 1.01, 0.88], saturation: 1.08 },
  cool: { label: 'Cool', ...plain, tint: [0.94, 1, 1.1], saturation: 0.95 },
  film: { label: 'Film', tint: [1.04, 1, 0.94], saturation: 0.82, contrast: 1.05, lift: 0.06, vignette: 0.25 },
  rose: { label: 'Rose', ...plain, tint: [1.08, 0.97, 1.01], saturation: 0.95, lift: 0.03 },
  mono: { label: 'Mono', ...plain, saturation: 0, contrast: 1.05 },
  noir: { label: 'Noir', tint: [1, 1, 1], saturation: 0, contrast: 1.32, lift: 0, vignette: 0.5 },
};

/** Whether the picture has to be worked on at all. Untouched video costs nothing. */
export const isPlain = (l: Look): boolean =>
  !needsPerson(l) && l.touchUp === 0 && !l.lowLight && l.brightness === 0 && l.filter === 'none';

/** These need to know which part of the picture is the person. */
export const needsPerson = (l: Look): boolean => l.background !== 'none' || l.portraitLight > 0 || l.framing;

/** What the room behind somebody is hidden by. If this cannot start, the camera must stay off. */
export const hidesRoom = (l: Look): boolean => l.background !== 'none';
