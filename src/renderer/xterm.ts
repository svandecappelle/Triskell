/** Terminal xterm aux couleurs du thème, pour les terminaux et pour les journaux des conteneurs. */
import { FitAddon } from '@xterm/addon-fit';
import { type ITerminalOptions, Terminal } from '@xterm/xterm';

export function openXterm(host: HTMLElement, fontSize: number, options: ITerminalOptions = {}): { xterm: Terminal; fit: FitAddon } {
  const xterm = new Terminal({ fontFamily: "'JetBrains Mono', 'DejaVu Sans Mono', monospace", fontSize, scrollback: 10_000, theme: termTheme(), ...options });
  const fit = new FitAddon();
  xterm.loadAddon(fit);
  xterm.open(host);
  // Laisse passer les raccourcis de l'IDE ; copier-coller avec Ctrl+Maj+C / V.
  xterm.attachCustomKeyEventHandler((e) => {
    if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.code === 'KeyC') {
      void navigator.clipboard.writeText(xterm.getSelection());
      e.preventDefault();
      return false;
    }
    return !(e.ctrlKey && e.shiftKey) && !(e.ctrlKey && e.key === 'j') && !/^F(5|9|10|11)$/.test(e.key);
  });
  return { xterm, fit };
}

export function termTheme() {
  const css = getComputedStyle(document.documentElement);
  const v = (n: string) => css.getPropertyValue(n).trim();
  return { background: v('--panel'), foreground: v('--text'), cursor: v('--accent'), selectionBackground: v('--selection'), ...(document.documentElement.dataset.theme === 'light' ? { white: '#5b6270', brightWhite: '#30343d', yellow: '#8a6100', brightYellow: '#8a6100' } : {}) };
}
