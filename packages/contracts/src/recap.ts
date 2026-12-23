import { z } from 'zod';

/** Lenient on purpose: this parses model output, so missing lists become empty ones. */
export const Recap = z.object({
  summary: z.string().min(1),
  decisions: z.array(z.string()).catch([]).default([]),
  actionItems: z
    .array(
      z.object({
        owner: z.string().catch('Unassigned').default('Unassigned'),
        task: z.string().min(1),
        due: z.string().nullable().catch(null).default(null),
      }),
    )
    .catch([])
    .default([]),
  /** Questions the agent could not answer for the person it represents. */
  openQuestions: z.array(z.string()).catch([]).default([]),
});
export type Recap = z.infer<typeof Recap>;
