/** Versions d'un fichier, l'une après l'autre : ce que chaque commit y a changé, dans un seul onglet de comparaison. */
import { diffLines } from '../shared/line-diff';
import type { GitBlameCommit, GitVersion } from '../shared/types';
import { basename } from './context';
import type { EditorArea } from './editor';
import { ago, type Repository } from './git';
import { attempt, h, iconButton, toast } from './ui';
import { tr } from '../shared/i18n';

/** Peu de commits d'abord : la première comparaison n'attend pas la lecture de tout l'historique. */
const PAGE = 20;
const plain = (text: string) => text.replace(/^\ufeff/, '').replaceAll('\r\n', '\n');

/** `text` : le fichier tel qu'il est dans l'éditeur, enregistré ou non. */
export async function compareVersions(editors: EditorArea, { git, status }: Repository, path: string, text: string, onCommit: (commit: GitBlameCommit) => void): Promise<void> {
  const own = path.slice(status.root.length + 1);
  // Renommé sans être encore validé : Git ne le connaît que sous son ancien nom.
  const name = status.files.find((f) => f.path === own && f.from)?.from ?? own;
  let limit = PAGE;
  let versions: GitVersion[] = await git.gitVersionsOf(name, limit);
  if (!versions.length) return toast(tr`Ce fichier n’a pas encore d’historique Git`);
  const head = await git.gitContent('HEAD', name);

  const oldest = () => at === versions.length - 1 && versions.length < limit;
  /** Rang de la version montrée ; -1 : les modifications en cours. */
  const newest = plain(head) === plain(text) ? 0 : -1;
  let at = newest;
  let asked = 0;
  const bar = h('div', { class: 'diff-tools' });

  const show = async (next: number, first = false): Promise<void> => {
    const turn = ++asked;
    if (next >= versions.length) {
      const { hash } = versions[at];
      limit *= 4;
      versions = await git.gitVersionsOf(name, limit);
      // Un commit fait entre-temps décale les rangs.
      at = Math.max(0, versions.findIndex((v) => v.hash === hash));
      next = at + 1;
      if (next >= versions.length) return draw();
    }
    const change = versions[next]?.change;
    const [before, after] = !change ? [head, text] : await Promise.all([
      change.status === 'A' ? '' : git.gitContent(change.before, change.from),
      change.status === 'D' ? '' : git.gitContent(change.after, change.path),
    ]);
    // Une flèche cliquée depuis a déjà demandé une autre version.
    if (turn !== asked) return;
    at = next;
    draw();
    const key = editors.openDiff(path, `${basename(path)} (versions)`, before, after, bar, !first);
    const [block] = diffLines(plain(before).split('\n'), plain(after).split('\n'));
    if (block && editors.isActive(key)) editors.revealDiffLine(key, block.start + 1);
  };

  const draw = () => {
    const version = at < 0 ? undefined : versions[at];
    const arrow = (icon: string, label: string, step: number, disabled: boolean) => {
      const button = iconButton(icon, label, () => void attempt(() => show(at + step)));
      button.disabled = disabled;
      return button;
    };
    const renamed = version && version.change.from !== version.change.path ? tr` · renommé depuis ${version.change.from}` : '';
    const label = version ? `${version.hash.slice(0, 7)} · ${version.author}, ${ago(version.time)} · ${version.subject}${renamed}` : tr`Vos modifications, par rapport au dernier commit`;
    bar.replaceChildren(
      arrow('arrow-left', tr`Version plus ancienne`, 1, oldest()),
      arrow('arrow-right', tr`Version plus récente`, -1, at === newest),
      h('span', { class: 'version', title: label }, label), h('span', { class: 'spacer' }),
      ...(version ? [h('small', {}, tr`${at + 1} sur ${versions.length}${versions.length < limit ? '' : '+'}`), h('button', { onclick: () => onCommit(version) }, tr`Voir le commit`)] : []));
  };
  await show(at, true);
}
