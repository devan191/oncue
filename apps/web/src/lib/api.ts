import type {
  ApiError,
  CreateMeetingInput,
  ExportFormat,
  JoinResponse,
  MeetingDetail,
  MeetingLobby,
  MeetingSummary,
  SessionView,
  UpdateAccountInput,
  UpdateMeetingInput,
  UpdateVoiceInput,
  UserView,
  VoiceResponse,
  WaitingGuest,
} from '@interject/contracts';

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await request(method, path, body);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

/** Resolves with a good answer or rejects with an ApiFailure whose message can be shown as it is. */
async function request(method: string, path: string, body?: unknown): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      ...(body === undefined
        ? {}
        : body instanceof Blob
          ? { headers: { 'content-type': body.type }, body }
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiFailure(0, 'offline', 'Can’t reach the server. Check your connection and try again.');
  }
  if (res.ok) return res;
  const data = await res.json().catch(() => null);
  const error = (data as ApiError | null)?.error;
  throw new ApiFailure(
    res.status,
    error?.code ?? 'unavailable',
    error?.message ?? 'The server isn’t responding. Try again in a moment.',
    error?.fields,
  );
}

const person = (id: string, identity: string) => `/meetings/${id}/people/${encodeURIComponent(identity)}`;

export const api = {
  me: () => call<{ user: UserView | null }>('GET', '/auth/me').then((r) => r.user),
  signup: (b: { email: string; name: string; password: string; code: string }) =>
    call<{ user: UserView }>('POST', '/auth/signup', b),
  login: (b: { email: string; password: string }) => call<{ user: UserView }>('POST', '/auth/login', b),
  logout: () => call('POST', '/auth/logout'),
  meetings: () => call<{ meetings: MeetingSummary[] }>('GET', '/meetings').then((r) => r.meetings),
  meeting: (id: string) => call<{ meeting: MeetingDetail }>('GET', `/meetings/${id}`).then((r) => r.meeting),
  options: () => call<{ signupCode: boolean }>('GET', '/auth/options'),
  updateMe: (b: UpdateAccountInput) => call<{ user: UserView }>('PATCH', '/auth/me', b).then((r) => r.user),
  setPhoto: (picture: Blob) => call<{ user: UserView }>('PUT', '/auth/me/photo', picture),
  removePhoto: () => call('DELETE', '/auth/me/photo'),
  changeEmail: (b: { email: string; password: string }) => call('POST', '/auth/me/email', b),
  changePassword: (b: { current: string; next: string }) => call('POST', '/auth/me/password', b),
  deleteAccount: (password: string) => call('POST', '/auth/me/delete', { password }),
  sessions: () => call<{ sessions: SessionView[] }>('GET', '/auth/me/sessions').then((r) => r.sessions),
  signOutOthers: () => call('POST', '/auth/me/sign-out-others'),
  createMeeting: (b: CreateMeetingInput) =>
    call<{ meeting: MeetingSummary }>('POST', '/meetings', b).then((r) => r.meeting),
  updateMeeting: (id: string, b: UpdateMeetingInput) =>
    call<{ meeting: MeetingSummary }>('PATCH', `/meetings/${id}`, b).then((r) => r.meeting),
  deleteMeeting: (id: string) => call('DELETE', `/meetings/${id}`),
  exportMeeting: async (
    id: string,
    format: ExportFormat,
    include: Record<'notes' | 'transcript' | 'times', boolean>,
  ) => {
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    const flags = Object.entries(include).map(([k, on]) => [k, on ? '1' : '0']);
    const query = new URLSearchParams([['format', format], ['timeZone', timeZone], ...flags]);
    const res = await request('GET', `/meetings/${id}/export?${query}`);
    const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get('content-disposition') ?? '')?.[1];
    return { file: await res.blob(), name: name ? decodeURIComponent(name) : `Meeting.${format}` };
  },
  endMeeting: (id: string) => call('POST', `/meetings/${id}/end`),
  retryRecap: (id: string) => call('POST', `/meetings/${id}/recap`),
  inviteAgent: (id: string) => call('POST', `/meetings/${id}/agent/invite`),
  dismissAgent: (id: string) => call('POST', `/meetings/${id}/agent/dismiss`),
  lobby: (code: string) => call<MeetingLobby>('GET', `/meetings/join/${encodeURIComponent(code)}`),
  join: (code: string, who: { name: string; admissionId?: string }) =>
    call<JoinResponse>('POST', `/meetings/join/${encodeURIComponent(code)}`, who),
  waiting: (id: string) => call<{ waiting: WaitingGuest[] }>('GET', `/meetings/${id}/waiting`).then((r) => r.waiting),
  admit: (id: string, admissionId: string, admit: boolean) =>
    call('POST', `/meetings/${id}/waiting/${admissionId}`, { admit }),
  voice: () => call<VoiceResponse>('GET', '/voice'),
  agreeToVoice: (online = false) => call('PUT', '/voice', { agree: true, ...(online ? { online } : {}) }),
  updateVoice: (b: UpdateVoiceInput) => call('PATCH', '/voice', b),
  addVoiceLine: (line: number, recording: Blob) => call('POST', `/voice/clips?line=${line}`, recording),
  removeVoiceClip: (id: string) => call('DELETE', `/voice/clips/${id}`),
  buildVoice: () => call('POST', '/voice/build'),
  deleteVoice: () => call('DELETE', '/voice'),
  mutePerson: (id: string, identity: string) => call('POST', `${person(id, identity)}/mute`),
  removePerson: (id: string, identity: string) => call('POST', `${person(id, identity)}/remove`),
};
