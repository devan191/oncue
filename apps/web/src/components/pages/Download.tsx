'use client';

import type { ExportFormat, MeetingDetail } from '@interject/contracts';
import { FileDoc, FilePdf, FileText } from '@phosphor-icons/react';
import { type FormEvent, useState } from 'react';
import { type ApiFailure, api } from '@/lib/api';
import { Switch } from '../ui/Field';

const FORMATS: Array<{ id: ExportFormat; label: string; hint: string; icon: typeof FilePdf; color: string }> = [
  { id: 'pdf', label: 'PDF', hint: 'To read, print or send', icon: FilePdf, color: '#d93a2f' },
  { id: 'docx', label: 'Word', hint: 'To edit, also in Google Docs', icon: FileDoc, color: '#2b66c9' },
  { id: 'txt', label: 'Plain text', hint: 'To paste anywhere', icon: FileText, color: '#77777e' },
];

export function Download({ meeting: m, onClose }: { meeting: MeetingDetail; onClose: () => void }) {
  const [format, setFormat] = useState<ExportFormat>('pdf');
  const [include, setInclude] = useState({ notes: true, transcript: true, times: true });
  const [state, setState] = useState<'idle' | 'busy' | 'copied'>('idle');
  const [problem, setProblem] = useState('');
  const nothing = !include.transcript && !(include.notes && m.recap);

  const run = async (use: (f: { file: Blob; name: string }) => Promise<void> | void, as: ExportFormat) => {
    setState('busy');
    setProblem('');
    try {
      await use(await api.exportMeeting(m.id, as, include));
      setState('idle');
      return true;
    } catch (e) {
      setProblem((e as ApiFailure).message);
      setState('idle');
      return false;
    }
  };
  async function submit(e: FormEvent) {
    e.preventDefault();
    const ok = await run(({ file, name }) => {
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }, format);
    if (ok) onClose();
  }
  const copy = async () => {
    if (await run(async ({ file }) => navigator.clipboard.writeText(await file.text()), 'txt')) {
      setState('copied');
      setTimeout(() => setState('idle'), 1800);
    }
  };

  return (
    <form onSubmit={submit} style={{ display: 'contents' }}>
      <div className="sheet-body stack">
        <fieldset className="group formats">
          <legend className="hidden-label">File type</legend>
          {FORMATS.map(({ id, label, hint, icon: Icon, color }) => (
            <label key={id}>
              <input type="radio" name="format" checked={format === id} onChange={() => setFormat(id)} />
              <Icon size={34} weight="duotone" color={color} />
              <b>{label}</b>
              <small>{hint}</small>
            </label>
          ))}
        </fieldset>
        <div className="rows">
          {m.recap && (
            <Switch
              label="Notes"
              hint="Summary, decisions, to-dos and open questions."
              checked={include.notes}
              onChange={(e) => setInclude({ ...include, notes: e.target.checked })}
            />
          )}
          <Switch
            label="Transcript"
            checked={include.transcript}
            onChange={(e) => setInclude({ ...include, transcript: e.target.checked })}
          />
          <Switch
            label="Times"
            hint="When each thing was said."
            checked={include.times && include.transcript}
            disabled={!include.transcript}
            onChange={(e) => setInclude({ ...include, times: e.target.checked })}
          />
        </div>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
      </div>
      <footer className="sheet-foot">
        <button type="button" className="btn" style={{ marginRight: 'auto' }} disabled={nothing} onClick={copy}>
          {state === 'copied' ? 'Copied' : 'Copy as text'}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={nothing || state === 'busy'}>
          {state === 'busy' ? 'Preparing…' : 'Download'}
        </button>
      </footer>
    </form>
  );
}
