/** Mode Neovim : l'émulation de monaco-vim, reliée aux onglets, aux côtés et aux serveurs de langage. */
import { VimMode } from 'monaco-vim';
import { vimOwns } from '../shared/keymap';
import { clipboard } from './clipboard';
import { isAbsolute, onWindows, withSlashes, workspace } from './context';
import type { Group } from './editor-group';
import { type Host, type Mode, suggesting } from './keymap';
import { h } from './ui';
import { tr } from '../shared/i18n';

// monaco-vim ne décrit pas cette partie de son interface.
const api = (VimMode as any).Vim;
interface PromptOptions {
  value?: string;
  selectValueOnOpen?: boolean;
  closeOnEnter?: boolean;
  onKeyDown?(e: KeyboardEvent, value: string, close: () => void): boolean | void;
  onKeyUp?(e: KeyboardEvent, value: string, close: () => void): void;
}
interface Params {
  args?: string[];
  argString?: string;
}
type Cm = { side?: Vim; state: { vim?: { insertMode: boolean } }; editor: Group['editor'] };

const NAMES: Record<string, string> = { normal: 'NORMAL', insert: tr`INSERTION`, replace: tr`REMPLACEMENT`, visual: tr`VISUEL`, linewise: tr`VISUEL LIGNE`, blockwise: tr`VISUEL BLOC` };

/** Registre « + » (et « * ») : le presse-papiers du système. */
const register = {
  own: { text: '', linewise: false, blockwise: false },
  get linewise(): boolean {
    return clipboard.text === register.own.text ? register.own.linewise : clipboard.text.endsWith('\n');
  },
  get blockwise(): boolean {
    return clipboard.text === register.own.text && register.own.blockwise;
  },
  get keyBuffer(): string[] {
    return [clipboard.text];
  },
  setText(text = '', linewise = false, blockwise = false): void {
    register.own = { text, linewise, blockwise };
    clipboard.write(text);
  },
  pushText(text: string, linewise = false): void {
    register.setText(clipboard.text + text, linewise || register.linewise);
  },
  clear: () => register.setText(),
  toString: () => clipboard.text,
};

let ready = false;
/** Commandes et touches communes à tous les côtés, à déclarer une seule fois. */
function setup(host: Host): void {
  if (ready) return;
  ready = true;
  const { editors, run } = host;
  const path = (p: Params) => {
    const name = onWindows() ? withSlashes(p.argString?.trim() ?? '') : p.argString?.trim();
    return name && (isAbsolute(name) ? name : `${workspace.root}/${name.replace(/^\.\//, '')}`);
  };
  const quit = (p: Params) => editors.requestClose(undefined, undefined, p.argString?.trim() === '!');
  const saveQuit = async () => {
    await editors.save();
    await editors.requestClose();
  };
  const quitAll = async (discard: boolean) => {
    // Un onglet gardé (« Annuler ») arrête la fermeture.
    for (let left = Infinity; ; ) {
      const count = editors.groups.reduce((n, g) => n + g.tabs.length, 0);
      if (!count || count >= left) return;
      left = count;
      await editors.requestClose(undefined, undefined, discard);
    }
  };
  const ex: [name: string, short: string, run: (p: Params) => unknown][] = [
    ['write', 'w', () => editors.save()],
    ['update', 'up', () => editors.save()],
    ['wall', 'wa', () => editors.saveAll()],
    ['quit', 'q', quit],
    ['wq', 'wq', saveQuit],
    ['xit', 'x', saveQuit],
    ['qall', 'qa', (p) => quitAll(p.argString?.trim() === '!')],
    ['wqall', 'wqa', async () => (await editors.saveAll(), quitAll(false))],
    ['xall', 'xa', async () => (await editors.saveAll(), quitAll(false))],
    ['edit', 'e', (p) => { const to = path(p); to ? host.open(to) : run('go.file'); }],
    ['enew', 'ene', () => editors.newFile()],
    ['tabedit', 'tabe', (p) => { const to = path(p); to ? host.open(to) : run('go.file'); }],
    ['split', 'sp', (p) => { const to = path(p); to ? host.openAside(to) : run('editor.split'); }],
    ['vsplit', 'vs', (p) => { const to = path(p); to ? host.openAside(to) : run('editor.split'); }],
    ['only', 'on', () => run('editor.single')],
    ['close', 'clo', () => closeSide()],
    ['buffers', 'buffers', () => host.pickTab()],
    ['ls', 'ls', () => host.pickTab()],
    ['bnext', 'bn', () => run('editor.nextTab')],
    ['bprevious', 'bp', () => run('editor.previousTab')],
    ['bdelete', 'bd', quit],
    ['tabnext', 'tabn', () => run('editor.nextTab')],
    ['tabprevious', 'tabp', () => run('editor.previousTab')],
    ['tabclose', 'tabc', quit],
    ['cnext', 'cn', () => editors.action('editor.action.marker.nextInFiles')],
    ['cprevious', 'cp', () => editors.action('editor.action.marker.prevInFiles')],
    ['matrix', 'matrix', () => run('matrix')],
    ['terminal', 'te', () => run('terminal.new')],
  ];
  const closeSide = () => (editors.isSplit ? editors.closeSide() : void editors.requestClose());
  for (const [name, short, fn] of ex) api.defineEx(name, short, (_cm: Cm, p: Params) => void fn(p));

  const map = (keys: string, id: string, fn: (cm: Cm, args: { repeat: number }) => void, context = 'normal') => {
    api.defineAction(id, fn);
    api.mapCommand(keys, 'action', id, {}, { context });
  };
  const command = (keys: string, id: string) => map(keys, `triskell:${keys}`, () => run(id));
  const action = (keys: string, id: string) => map(keys, `triskell:${keys}`, (cm) => cm.editor.trigger('vim', id, null));
  /** Action qui emmène ailleurs : Ctrl+O doit en revenir. */
  const leap = (keys: string, id: string) => map(keys, `triskell:${keys}`, (cm) => {
    const from = cm.side && host.place(cm.side.group);
    if (from) host.jumps.record(from);
    cm.editor.trigger('vim', id, null);
  });
  leap('gd', 'editor.action.revealDefinition');
  leap('gri', 'editor.action.goToImplementation');
  leap('grt', 'editor.action.goToTypeDefinition');
  leap('grr', 'editor.action.goToReferences');
  action('grn', 'editor.action.rename');
  action('gra', 'editor.action.quickFix');
  action('K', 'editor.action.showHover');
  action(']d', 'editor.action.marker.next');
  action('[d', 'editor.action.marker.prev');
  for (const [keys, id] of [['za', 'toggleFold'], ['zo', 'unfold'], ['zc', 'fold'], ['zR', 'unfoldAll'], ['zM', 'foldAll']]) action(keys, `editor.${id}`);
  command(']c', 'git.nextChange');
  command('[c', 'git.previousChange');
  command('gO', 'go.symbol');
  command('gt', 'editor.nextTab');
  command('gT', 'editor.previousTab');
  map('ZZ', 'triskell:ZZ', () => void saveQuit());
  map('ZQ', 'triskell:ZQ', () => void editors.requestClose(undefined, undefined, true));
  map('gcc', 'triskell:gcc', (cm, { repeat }) => {
    const at = cm.editor.getPosition()!;
    const last = Math.min(at.lineNumber + (repeat || 1) - 1, cm.editor.getModel()!.getLineCount());
    cm.editor.setSelection({ startLineNumber: at.lineNumber, startColumn: 1, endLineNumber: last, endColumn: cm.editor.getModel()!.getLineMaxColumn(last) });
    cm.editor.trigger('vim', 'editor.action.commentLine', null);
    cm.editor.setPosition(at);
  });
  map('gc', 'triskell:gc', (cm) => {
    const { startLineNumber } = cm.editor.getSelection()!;
    cm.editor.trigger('vim', 'editor.action.commentLine', null);
    api.exitVisualMode(cm);
    cm.editor.setPosition({ lineNumber: startLineNumber, column: 1 });
  }, 'visual');

  map('gq', 'triskell:gq', (cm) => {
    const { startLineNumber } = cm.editor.getSelection()!;
    // Déplacer le curseur avant la fin annulerait la mise en forme.
    void cm.editor.getAction('editor.action.formatSelection')!.run().then(() => {
      api.exitVisualMode(cm);
      cm.editor.setPosition({ lineNumber: startLineNumber, column: 1 });
    });
  }, 'visual');

  // Seul, Ctrl+W ne fait rien dans monaco-vim, mais il masquerait les suites ci-dessous.
  api.unmap('<C-w>', 'normal');
  for (const [keys, id] of [['v', 'split'], ['s', 'split'], ['h', 'left'], ['l', 'right'], ['o', 'single'], ['T', 'moveAside']]) command(`<C-w>${keys}`, `editor.${id}`);
  const other = () => editors.focusSide(editors.focused === editors.groups[0] ? 1 : 0);
  for (const keys of ['w', '<C-w>', 'p']) map(`<C-w>${keys}`, `triskell:C-w ${keys}`, other);
  for (const keys of ['c', 'q']) map(`<C-w>${keys}`, `triskell:C-w ${keys}`, closeSide);

  api.defineAction('jumpListWalk', (_cm: Cm, args: { repeat: number; forward: boolean }) => host.jump((args.repeat || 1) * (args.forward ? 1 : -1)));
  // Les sauts de Vim (gg, G, recherche, %…) rejoignent la liste commune.
  api.getVimGlobalState_().jumpList = {
    add: (cm: Cm, from: { line: number; ch: number }) => {
      const { path } = cm.side?.group ?? {};
      if (path) host.jumps.record({ path, line: from.line + 1, column: from.ch + 1 });
    },
    find: () => undefined,
    move: () => undefined,
  };
  const complete = (keys: string, next: string) => map(keys, `triskell:insert ${keys}`, (cm) => cm.editor.trigger('vim', suggesting() ? next : 'editor.action.triggerSuggest', null), 'insert');
  complete('<C-n>', 'selectNextSuggestion');
  complete('<C-p>', 'selectPrevSuggestion');
  // Comme Neovim, et contrairement à Vim.
  api.map('Y', 'y$', 'normal');
  api.map('<C-l>', ':nohlsearch', 'normal');
  api.defineRegister('+', register);
  api.defineRegister('*', register);
}

export class Vim implements Mode {
  private readonly cm: Cm & { on(event: string, run: (arg: any) => void): void; attach(): void; dispose(): void; setStatusBar(bar: unknown): void };
  private readonly mode = h('span', { class: 'mode-name' });
  private readonly prompt = h('span', { class: 'mode-prompt' });
  private readonly note = h('span', { class: 'mode-note', role: 'status' });
  private readonly keys = h('span', { class: 'mode-keys' });
  private timer?: number;

  constructor(readonly group: Group, line: HTMLElement, host: Host) {
    setup(host);
    line.append(this.mode, this.prompt, this.note, h('span', { class: 'spacer' }), this.keys);
    this.cm = new VimMode(group.editor) as any;
    this.cm.side = this;
    this.cm.on('vim-mode-change', ({ mode, subMode }: { mode: string; subMode?: string }) => {
      const name = NAMES[subMode ?? ''] ?? NAMES[mode] ?? mode;
      line.dataset.mode = mode;
      this.mode.textContent = name;
      // Échap quitte l'insertion sans atteindre Monaco, qui laisserait ses listes ouvertes.
      if (mode === 'normal') for (const id of ['hideSuggestWidget', 'closeParameterHints', 'leaveSnippet']) group.editor.trigger('vim', id, null);
    });
    let typed = '';
    const show = (text: string) => (this.keys.textContent = typed = text);
    this.cm.on('vim-keypress', (key: string) => show(key === ':' ? '' : typed + key));
    this.cm.on('vim-command-done', () => show(''));
    this.cm.setStatusBar({
      setSec: (content: Node | string, done?: (value: string) => void, options?: PromptOptions) => this.ask(content, done, options),
      showNotification: (content: Node | string) => this.notify(typeof content === 'string' ? content : (content.textContent ?? '')),
    });
    this.cm.attach();
  }

  owns(e: KeyboardEvent): boolean {
    // Relu avant chaque « "+p » : une autre application a pu copier entre-temps.
    if (e.key === '"') clipboard.refresh();
    return vimOwns(e, !!this.cm.state.vim?.insertMode);
  }

  private notify(text: string): void {
    clearTimeout(this.timer);
    this.note.textContent = text.trim()
      .replace(/^Not an editor command ":(.*)"$/s, tr`Commande inconnue : $1`)
      .replace(/^Invalid regex: /, tr`Expression invalide : `);
    this.timer = window.setTimeout(() => (this.note.textContent = ''), 6000);
  }

  /** Ligne « : », « / » ou « ? », ou confirmation d'un remplacement. Rend de quoi la fermer. */
  private ask(content: Node | string, done?: (value: string) => void, options: PromptOptions = {}): () => void {
    this.note.textContent = '';
    this.prompt.replaceChildren(content);
    const input = this.prompt.querySelector('input');
    const close = () => {
      if (!input || !this.prompt.contains(input)) return;
      this.prompt.replaceChildren();
      this.group.editor.focus();
    };
    if (!input) return close;
    input.focus();
    if (options.value) input.value = options.value;
    if (options.selectValueOnOpen) input.select();
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || options.onKeyDown?.(e, input.value, close)) return;
      if (e.key !== 'Escape' && e.key !== 'Enter') return;
      const { value } = input;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' || options.closeOnEnter !== false) close();
      if (e.key === 'Enter') done?.(value);
    });
    input.addEventListener('keyup', (e) => options.onKeyUp?.(e, input.value, close));
    // Clic ailleurs : la ligne se referme sans reprendre le focus.
    input.addEventListener('blur', () => document.hasFocus() && this.prompt.contains(input) && this.prompt.replaceChildren());
    return close;
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.cm.dispose();
    this.group.editor.updateOptions({ cursorStyle: 'line', cursorBlinking: 'blink', cursorWidth: 0 });
  }
}
