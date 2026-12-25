import { useState } from 'react';
type Shot = { title: string; image: string };
export function Capture({ project, append }: { project: string; append: (s: string) => void }) {
  const key = 'connecture-shots-' + project;
  const [shots, set] = useState<Shot[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? '[]');
    } catch {
      return [];
    }
  });
  const [error, fail] = useState('');
  function save(items: Shot[]) {
    try {
      localStorage.setItem(key, JSON.stringify(items));
      set(items);
      fail('');
    } catch {
      fail('Browser storage full. Remove a capture to make room.');
    }
  }
  async function capture(f?: File) {
    if (!f) return;
    try {
      if (f.size > 8000000) throw Error();
      if (['image/png', 'image/jpeg', 'image/webp'].includes(f.type)) {
        const bitmap = await createImageBitmap(f);
        const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width * scale;
        canvas.height = bitmap.height * scale;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw Error();
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        save([{ title: f.name, image: canvas.toDataURL('image/webp', 0.82) }, ...shots]);
      } else if (f.size <= 24000 && /\.(md|txt|json|csv|ts|js)$/i.test(f.name))
        append(f.name + '\n' + (await f.text()));
      else throw Error();
    } catch {
      fail('Choose PNG, JPEG or WebP up to 8 MB, or a supported text file up to 24 KB.');
    }
  }
  return (
    <div
      className="rounded-xl border border-dashed border-cyan-600 p-3"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void capture(e.dataTransfer.files[0]);
      }}
    >
      <p>
        Drop one text file or screenshot. Images stay in this browser as resized references. Only captions can
        be added to a handoff.
      </p>
      <input
        aria-label="Import text or screenshot"
        type="file"
        accept=".md,.txt,.json,.csv,.ts,.js,.png,.jpg,.jpeg,.webp"
        onChange={(e) => {
          void capture(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {error && <p role="alert">{error}</p>}
      {shots.map((s, i) => (
        <details key={i}>
          <summary>{s.title}</summary>
          <img src={s.image} alt={s.title} />
          <button
            className="p-2 text-cyan-200"
            onClick={() => {
              const caption = prompt('Add a description to the handoff');
              if (caption) append(s.title + ' · ' + caption);
            }}
          >
            Add caption
          </button>
          <button onClick={() => save(shots.filter((x) => x !== s))}>Remove local copy</button>
        </details>
      ))}
    </div>
  );
}
