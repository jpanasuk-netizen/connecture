import { oracleRoot, LOYAL } from './oracle.js';
import { resolveInVault, readNoteFile } from './vault.js';
import { seatKey } from './seats.js';
import { requireInput } from './missions.js';

const rootPath = '00-Shared/BRAIN/';
export type Role = {
  status: string;
  seat: string;
  owns: string;
  never: string;
  specialty: string;
  limits: string;
  source: string;
  page: string;
  brief: string;
  available: boolean;
};
function rows(text: string) {
  return text.split(/\r?\n/).flatMap((line, i) => {
    if (!line.trim().startsWith('|')) return [];
    const cells = line
      .trim()
      .slice(1)
      .replace(/\|$/, '')
      .split(/(?<!\\)\|/)
      .map((x) => x.trim().replace(/\\\|/g, '|'));
    const seat = cells[0].match(/^\*\*([^*]+)\*\*/)?.[1];
    return seat ? [{ seat, id: seatKey(seat), cells, line: i + 1 }] : [];
  });
}
export function brainRoles(root = oracleRoot()) {
  const roles = new Map<string, Role>();
  function read(name: string) {
    try {
      return readNoteFile(root, resolveInVault(root, rootPath + name + '.md')).content;
    } catch {
      return '';
    }
  }
  if (!read('BRAIN')) return roles;
  const specialists = rows(read('SPECIALISTS'));
  const duplicated = new Set<string>();
  const fleet = read('FLEET').split(/^## Non-seat/im)[0];
  for (const { seat, id, cells, line } of rows(fleet)) {
    if (cells.length !== 4 || !cells[2] || !cells[3] || id === 'jeremy') continue;
    if (roles.has(id) || duplicated.has(id)) {
      roles.delete(id);
      duplicated.add(id);
      continue;
    }
    const spec = specialists.find((r) => r.id === id && r.cells.length === 3);
    const stem = cells[1].match(/^`([a-z0-9_-]+)\.md`/i)?.[1] ?? (id === 'cynthia-res' ? 'cynthia' : id);
    const page = /^[a-z0-9_-]+$/i.test(stem) ? read('bots/' + stem) : '';
    const limits =
      page
        .split(/^## Never\s*$/im)[1]
        ?.split(/^## /m)[0]
        .trim() ?? '';
    const status =
      page
        .match(/^[-*] +\*\*Status:\*\* *(.+)$/im)?.[1]
        .replaceAll('**', '')
        .trim() ?? 'Unverified';
    roles.set(id, {
      status,
      seat,
      owns: cells[2],
      never: cells[3],
      specialty: spec?.cells[2] ?? '',
      limits,
      source: 'FLEET.md:' + line,
      page: page ? 'bots/' + stem + '.md' : '',
      brief: spec ? 'SPECIALISTS.md:' + spec.line : '',
      available:
        !/(parked|standby|inactive|not currently running|retired|paused|stale|not yet on the bus|active when)/i.test(
          status,
        ) &&
        !/^none\b/i.test(cells[1]) &&
        !/standby|spare seat/i.test(cells[2]),
    });
  }
  return roles;
}
export function forAgent(roles: Map<string, Role>, id: string) {
  if (id !== 'local:' + LOYAL) return roles.get(id);
  const current = roles.get('loyal');
  return {
    seat: 'Loyal',
    status: 'Assigned by Jeremy',
    available: true,
    source: 'Connecture priority review',
    page: '',
    brief: '',
    limits: '',
    ...current,
    owns:
      'Priority review for Leo and Jeremy. Identify blockers, missing evidence and decisions needing human approval. ' +
      (current?.owns ?? ''),
    never: 'No dispatch, approvals, external actions or changes to the vault. ' + (current?.never ?? ''),
    specialty: 'Prioritize active work and verify claims against evidence.',
  };
}
export function checkRoles(ids: string[], preview: unknown, roles: Map<string, Role>) {
  if (preview === undefined) return undefined;
  requireInput(Array.isArray(preview) && preview.length === ids.length, 'Review the selected roles');
  return ids.map((id, i) => {
    const role = forAgent(roles, id);
    requireInput(
      role?.available && JSON.stringify(role) === JSON.stringify(preview[i]),
      'Missing, inactive or changed Brain role. Refresh and review the team.',
    );
    const text = JSON.stringify({
      seat: role.seat,
      owns: role.owns,
      never: role.never,
      specialty: role.specialty,
      limits: role.limits,
    });
    requireInput(text.length <= 2000, 'Role too long to send safely. Review the Brain note.');
    return text;
  });
}
