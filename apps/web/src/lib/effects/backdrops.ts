import { asset } from '../assets';

/** Pictures to sit in front of. The built-in ones were made for this app; the rest stay in this browser. */
export const BACKDROPS = [
  { id: 'studio', label: 'Studio' },
  { id: 'office', label: 'Office' },
  { id: 'library', label: 'Library' },
  { id: 'evening', label: 'Evening' },
  { id: 'ribbons', label: 'Ribbons' },
  { id: 'tide', label: 'Tide' },
] as const;

export interface OwnBackdrop {
  id: string;
  picture: Blob;
}
export const MAX_OWN = 6;

/** Pictures are too big for localStorage. */
function store<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('interject', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('backdrops', { keyPath: 'id' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = f(db.transaction('backdrops', mode).objectStore('backdrops'));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.transaction?.addEventListener('complete', () => db.close());
    };
  });
}

/** Private windows may have no storage. Then there are simply none. */
export const ownBackdrops = (): Promise<OwnBackdrop[]> =>
  store<OwnBackdrop[]>('readonly', (s) => s.getAll()).catch(() => []);
export const removeBackdrop = (id: string): Promise<unknown> => store('readwrite', (s) => s.delete(id));

export async function addBackdrop(file: Blob): Promise<OwnBackdrop> {
  const picture = await shrink(file, 1280, 720);
  const own = { id: `own-${Date.now()}`, picture };
  await store('readwrite', (s) => s.put(own));
  return own;
}

/** Cuts a picture to fill the size and makes it a small file. Also drops where it was taken. */
export async function shrink(file: Blob, width: number, height: number): Promise<Blob> {
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const canvas = new OffscreenCanvas(width, height);
  const scale = Math.max(width / image.width, height / image.height);
  const g = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
  g.imageSmoothingQuality = 'high';
  g.drawImage(
    image,
    (width - image.width * scale) / 2,
    (height - image.height * scale) / 2,
    image.width * scale,
    image.height * scale,
  );
  image.close();
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.86 });
}

/** Every built-in picture comes in these widths. scripts/backdrops.mjs makes them. */
export type BackdropWidth = 160 | 320 | 640 | 1280;
export const backdropAddress = (id: string, width: BackdropWidth): string => asset(`/backdrops/${id}-${width}.avif`);

/** `width` is that of the camera picture. A small one gets a small background. */
export async function backdropImage(id: string, width: number): Promise<ImageBitmap> {
  if (id.startsWith('own-')) {
    const own = await store<OwnBackdrop | undefined>('readonly', (s) => s.get(id));
    if (!own) throw new Error('That background is no longer in this browser');
    return createImageBitmap(own.picture);
  }
  const res = await fetch(backdropAddress(id, width <= 640 ? 640 : 1280));
  if (!res.ok) throw new Error('That background could not be loaded');
  return createImageBitmap(await res.blob());
}
