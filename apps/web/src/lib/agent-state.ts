import type { PebbleMood } from '@/components/ui/Pebble';
import type { AgentState } from './use-room';

export const AGENT_STATE: Record<AgentState, { label: string; mood: PebbleMood }> = {
  idle: { label: 'Listening', mood: 'idle' },
  listening: { label: 'Listening', mood: 'idle' },
  preparing: { label: 'Thinking', mood: 'thinking' },
  holding: { label: 'Has something to say', mood: 'waiting' },
  speaking: { label: 'Speaking', mood: 'speaking' },
  ducked: { label: 'Speaking softly', mood: 'speaking' },
  paused: { label: 'Paused', mood: 'waiting' },
  muted: { label: 'Muted', mood: 'muted' },
};
