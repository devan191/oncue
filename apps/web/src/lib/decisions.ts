/** What the engine's decisions mean, in words for people. */
export const KIND: Record<string, string> = {
  respond: 'Will answer',
  stay_silent: 'Stays quiet',
  wait: 'Waits',
  hold: 'Raises its hand',
  take_floor: 'Speaks',
  interrupt: 'Cuts in',
  duck: 'Lowers its voice',
  ignore_overlap: 'Carries on',
  yield: 'Gives way',
  resume: 'Picks up again',
  discard: 'Drops its answer',
};
