/**
 * The address of a file in `public`, with the version of its contents in it. Such files are kept by the browser for
 * a year (next.config.ts), so a new version needs a new address.
 */
export const asset = (path: string): string => `${path}?v=${process.env.ASSETS_VERSION}`;
