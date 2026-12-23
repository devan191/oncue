const SHORTCUTS: Array<[string, string]> = [
  ['M', 'Mute or unmute'],
  ['Space', 'Hold to talk while muted'],
  ['V', 'Camera on or off'],
  ['E', 'Backgrounds and effects'],
  ['S', 'Share your screen'],
  ['H', 'Raise or lower your hand'],
  ['C', 'Captions'],
  ['T', 'Chat'],
  ['P', 'People'],
  ['?', 'This list'],
];

export function Shortcuts() {
  return (
    <dl className="shortcuts">
      {SHORTCUTS.map(([key, what]) => (
        <div key={key}>
          <dt>{what}</dt>
          <dd>
            <kbd>{key}</kbd>
          </dd>
        </div>
      ))}
    </dl>
  );
}
