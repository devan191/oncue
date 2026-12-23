export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const WIDEST = 16 / 9;
const NARROWEST = 4 / 5;

/** The grid that gives every tile the most room. Tiles may get squarer to fill the space. */
export function grid(count: number, width: number, height: number, gap: number): Rect[] {
  if (count === 0 || width <= 0 || height <= 0) return [];
  let best = { columns: 1, w: 0, h: 0 };
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const cellW = (width - gap * (columns - 1)) / columns;
    const cellH = (height - gap * (rows - 1)) / rows;
    if (cellW <= 0 || cellH <= 0) continue;
    const w = Math.min(cellW, cellH * WIDEST);
    const h = Math.min(cellH, w / NARROWEST);
    if (w * h > best.w * best.h) best = { columns, w, h };
  }
  const { columns, w, h } = best;
  const rows = Math.ceil(count / columns);
  const top = (height - rows * h - (rows - 1) * gap) / 2;
  return Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / columns);
    // The last row may be short: centre it.
    const inRow = row === rows - 1 ? count - row * columns : columns;
    const left = (width - inRow * w - (inRow - 1) * gap) / 2;
    return { x: left + (i % columns) * (w + gap), y: top + row * (h + gap), w, h };
  });
}

/** One big tile with everybody else in a strip beside it, or below it when the space is tall. */
export function focus(others: number, width: number, height: number, gap: number): { main: Rect; strip: Rect[] } {
  if (others === 0) return { main: { x: 0, y: 0, w: width, h: height }, strip: [] };
  if (width > height * 1.15) {
    const stripW = Math.min(232, Math.max(120, width * 0.2));
    const each = Math.min(stripW / WIDEST, (height - gap * (others - 1)) / others);
    const top = (height - others * each - (others - 1) * gap) / 2;
    return {
      main: { x: 0, y: 0, w: width - stripW - gap, h: height },
      strip: Array.from({ length: others }, (_, i) => ({
        x: width - stripW,
        y: top + i * (each + gap),
        w: stripW,
        h: each,
      })),
    };
  }
  const stripH = Math.min(132, height * 0.22);
  const each = Math.min(stripH * 1.4, (width - gap * (others - 1)) / others);
  const left = (width - others * each - (others - 1) * gap) / 2;
  return {
    main: { x: 0, y: 0, w: width, h: height - stripH - gap },
    strip: Array.from({ length: others }, (_, i) => ({
      x: left + i * (each + gap),
      y: height - stripH,
      w: each,
      h: stripH,
    })),
  };
}
