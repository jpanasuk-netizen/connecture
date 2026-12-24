export function reviewTargets(targets: string[], text: string, context: string) {
  const remote = targets.filter((x) => !x.startsWith('local:'));
  if (!remote.length) return true;
  const estimate = Math.ceil(text.length / 4);
  return window.confirm(
    [
      'Review remote delivery',
      targets
        .map(
          (x, i) =>
            i +
            1 +
            '. ' +
            x +
            (x.startsWith('local:')
              ? ' · local'
              : x.startsWith('api:')
                ? ' · provider API'
                : ' · shared bus'),
        )
        .join('\n'),
      remote.length + ' remote attempts. Provider charges may apply.',
      estimate > 700 ? 'Large input. Check before sending.' : '',
      'Rough base input per recipient · ' +
        estimate +
        ' tokens plus instructions and forwarded drafts. Output usage varies.',
      context,
      text,
    ]
      .filter(Boolean)
      .join('\n\n'),
  );
}
