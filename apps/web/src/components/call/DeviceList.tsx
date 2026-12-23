'use client';

import { Check } from '@phosphor-icons/react';
import { deviceLabel, useDevices } from '@/lib/devices';
import { changeSettings, useSettings } from '@/lib/settings';

const KIND = {
  audioinput: { title: 'Microphone', key: 'micId' },
  audiooutput: { title: 'Speaker', key: 'speakerId' },
  videoinput: { title: 'Camera', key: 'cameraId' },
} as const;

/** Menu items for one kind of device. Nothing is shown for speakers where browsers hide them. */
export function DeviceList({ kind }: { kind: MediaDeviceKind }) {
  const { title, key } = KIND[kind];
  const devices = useDevices(kind);
  const settings = useSettings();
  if (devices.length === 0)
    return kind === 'audiooutput' ? null : <p className="menu-title">No {title.toLowerCase()} found</p>;
  const chosen = devices.find((d) => d.deviceId === settings[key]) ?? devices[0];
  return (
    <>
      <p className="menu-title">{title}</p>
      {devices.map((d) => (
        <button key={d.deviceId} type="button" onClick={() => changeSettings({ [key]: d.deviceId })}>
          <span className="tick">{d === chosen && <Check size={14} weight="bold" />}</span>
          {deviceLabel(d, title)}
        </button>
      ))}
    </>
  );
}
