import type { ILink, Terminal } from '@xterm/xterm';
import { type FileLink, fileLinks, webLinks } from '../shared/file-links';

/** Rend cliquables les « fichier:ligne » affichés, même coupés par le bord du terminal. */
export function linkFiles(xterm: Terminal, locate: (path: string) => Promise<string[]>, open: (paths: string[], link: FileLink) => void): void {
  xterm.registerLinkProvider({
    provideLinks(row, done) {
      const { text, cells } = logicalLine(xterm, row);
      const links = fileLinks(text).filter((l) => cells[l.start].y <= row && cells[l.end - 1].y >= row);
      if (!links.length) return done(undefined);
      void Promise.all(links.map(async (link): Promise<ILink | undefined> => {
        const paths = await locate(link.path).catch(() => []);
        if (!paths.length) return;
        return {
          range: { start: cells[link.start], end: cells[link.end - 1] },
          text: text.slice(link.start, link.end),
          activate: (e) => clicked(xterm, e) && open(paths, link),
        };
      })).then((found) => done(found.filter((l) => !!l)));
    },
  });
}

/** Rend cliquables les adresses web affichées. */
export function linkWeb(xterm: Terminal, open: (url: string) => void): void {
  xterm.registerLinkProvider({
    provideLinks(row, done) {
      const { text, cells } = logicalLine(xterm, row);
      done(webLinks(text).filter((l) => cells[l.start].y <= row && cells[l.end - 1].y >= row).map((link) => ({
        range: { start: cells[link.start], end: cells[link.end - 1] },
        text: link.url,
        activate: (e) => clicked(xterm, e) && open(link.url),
      })));
    },
  });
}

/** Un programme qui utilise la souris (vim, htop…) garde le clic simple. */
const clicked = (xterm: Terminal, e: MouseEvent) => e.button === 0 && (e.ctrlKey || xterm.modes.mouseTrackingMode === 'none');

/** Ligne complète autour d'une rangée, avec la case de chaque caractère (à partir de 1). */
function logicalLine(xterm: Terminal, row: number): { text: string; cells: { x: number; y: number }[] } {
  const buffer = xterm.buffer.active;
  let y = row - 1;
  while (y > 0 && buffer.getLine(y)?.isWrapped) y--;
  let text = '';
  const cells: { x: number; y: number }[] = [];
  do {
    const line = buffer.getLine(y);
    for (let x = 0; line && x < line.length; x++) {
      const cell = line.getCell(x)!;
      // Seconde moitié d'un caractère large.
      if (!cell.getWidth()) continue;
      const chars = cell.getChars() || ' ';
      text += chars;
      for (let i = 0; i < chars.length; i++) cells.push({ x: x + 1, y: y + 1 });
    }
    y++;
  } while (buffer.getLine(y)?.isWrapped);
  return { text, cells };
}
