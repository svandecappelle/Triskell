import { writeFileSync } from 'node:fs';
import { join } from '../src/main/paths';
import { expect, test } from 'vitest';
import { addFile, addFolder, recentItems, type RecentState } from '../src/main/recent';
import { tempDir } from './fixture';

test('récents : ordre, doublons, limite, disparus et serveurs', () => {
  const home = tempDir('triskell-recent-');
  const state: RecentState = { recent: [], recentFiles: [] };
  const remote = 'ssh://moi@serveur:2222/srv/projet';
  for (const f of [home, remote, '/absent', home]) addFolder(state, f);
  expect(state.recent).toEqual([home, '/absent', remote]);
  for (let i = 0; i < 20; i++) addFolder(state, `/d${i}`);
  expect(state.recent).toHaveLength(10);

  writeFileSync(join(home, 'a&b'), '');
  expect(addFile(state, home, join(home, 'a&b'))).toBe(true);
  expect(addFile(state, home, join(home, 'a&b'))).toBe(false);
  addFile(state, home, join(home, 'absent'));
  addFile(state, remote, '/srv/projet/lib/x.pl');
  state.recent = [remote, home, '/absent'];
  const name = home.split('/').pop();
  expect(recentItems(state, remote, '/tmp')).toEqual({
    folders: [{ label: home.replace(/^\/tmp\//, '~/'), target: { folder: home } }],
    files: [
      { label: 'lib/x.pl', target: { folder: remote, file: '/srv/projet/lib/x.pl' } },
      { label: `a&&b — ${name}`, target: { folder: home, file: join(home, 'a&b') } },
    ],
  });
  expect(recentItems(state, home).folders[0].label).toBe('/srv/projet [SSH : moi@serveur:2222]');
  expect(recentItems(state, home).files[0].label).toBe('lib/x.pl — projet [SSH : moi@serveur:2222]');
});
