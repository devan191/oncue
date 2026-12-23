export interface Download {
  /** As in "Downloading the voice model". */
  what: string;
  url: string;
  to: string;
  sha256: string;
}
export function checksum(file: string): Promise<string>;
export function download(
  file: Download,
  folder: string,
  options?: { attempts?: number; pauseMs?: number },
): Promise<void>;
