import type { ApiError } from '@interject/contracts';
import type { z } from 'zod';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
  }
  toBody(): ApiError {
    return { error: { code: this.code, message: this.message, ...(this.fields ? { fields: this.fields } : {}) } };
  }
}

export const notFound = (what = 'That page') => new HttpError(404, 'not_found', `${what} does not exist.`);
export const unauthorized = () => new HttpError(401, 'unauthorized', 'Please sign in.');

export function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input ?? {});
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const i of result.error.issues) fields[i.path.join('.') || 'body'] ??= i.message;
  throw new HttpError(400, 'invalid_input', 'Some details need fixing.', fields);
}
