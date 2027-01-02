/** Applique un thème à l'interface et à Monaco. */
import * as monaco from 'monaco-editor';
import { COLOR_KEYS, resolveTheme, SECRET_THEME, type Theme } from '../shared/themes';
import { workspace } from './context';
import { toast } from './ui';

const systemDark = matchMedia('(prefers-color-scheme: dark)');
export const onSystemTheme = (run: () => void) => systemDark.addEventListener('change', run);

/** Thème en cours de modification, affiché à la place de celui des réglages. */
let edited: Theme | undefined;
export const previewTheme = (theme?: Theme) => void (edited = theme);

/** Sans argument, le thème en cours de modification ou celui des réglages ; avec, un aperçu. */
export function currentTheme(chosen?: string): { theme: Theme; problems: string[] } {
  if (!chosen && edited) return { theme: edited, problems: [] };
  const id = chosen ?? workspace.settings.theme ?? 'auto';
  return resolveTheme(id === 'auto' ? (systemDark.matches ? 'dark' : 'light') : id, workspace.settings.themes);
}

export function setColors(element: HTMLElement, { colors }: Theme): void {
  for (const k of COLOR_KEYS) element.style.setProperty(`--${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, colors[k]);
}

let reported = '';
export function applyTheme(id?: string): void {
  const { theme, problems } = currentTheme(id);
  const text = problems.join('\n');
  if (text && text !== reported) toast(text, 'error');
  reported = text;
  const root = document.documentElement;
  root.dataset.theme = theme.base;
  root.classList.toggle('matrix', (id ?? (edited ? undefined : workspace.settings.theme)) === SECRET_THEME);
  setColors(root, theme);
  monaco.editor.defineTheme('triskell', monacoTheme(theme));
  monaco.editor.setTheme('triskell');
}

function monacoTheme({ base, colors: c, syntax: s }: Theme): monaco.editor.IStandaloneThemeData {
  const rule = (color: string, ...tokens: string[]) => tokens.map((token) => ({ token, foreground: color.slice(1) }));
  return {
    base: base === 'light' ? 'vs' : 'vs-dark',
    inherit: true,
    rules: [
      ...rule(c.text, ''),
      ...rule(s.comment, 'comment'),
      ...rule(s.keyword, 'keyword', 'keyword.json', 'tag', 'metatag'),
      ...rule(s.string, 'string', 'string.value.json', 'string.yaml', 'attribute.value', 'regexp'),
      ...rule(s.number, 'number', 'number.hex', 'constant'),
      ...rule(s.type, 'type', 'predefined', 'attribute.name'),
      ...rule(s.variable, 'variable', 'variable.predefined', 'string.key.json'),
      ...rule(s.operator, 'delimiter', 'operator', 'operators'),
    ],
    colors: {
      'editor.background': c.bg, 'editor.foreground': c.text, 'editorGutter.background': c.bg, 'editorStickyScroll.background': c.bg,
      'editor.lineHighlightBackground': c.hover.slice(0, 7) + '80', 'editor.lineHighlightBorder': '#00000000', 'editor.selectionBackground': c.selection,
      'editorLineNumber.foreground': c.muted, 'editorLineNumber.activeForeground': c.text, 'editorCursor.foreground': c.accent,
      'editorError.foreground': c.error, 'editorWarning.foreground': c.warning, 'editorIndentGuide.background1': c.line, 'editorIndentGuide.activeBackground1': c.muted,
      'editorWidget.background': c.side, 'editorWidget.foreground': c.text, 'editorWidget.border': c.line,
      'editorSuggestWidget.background': c.side, 'editorSuggestWidget.foreground': c.text, 'editorSuggestWidget.border': c.line, 'editorSuggestWidget.selectedBackground': c.selection,
      'editorSuggestWidget.selectedForeground': c.text, 'editorSuggestWidget.highlightForeground': c.accent, 'editorSuggestWidget.focusHighlightForeground': c.accent,
      'editorHoverWidget.background': c.side, 'editorHoverWidget.foreground': c.text, 'editorHoverWidget.border': c.line,
      'input.background': c.bg, 'input.foreground': c.text, 'input.border': c.line, focusBorder: c.accent,
      'list.hoverBackground': c.hover, 'list.focusBackground': c.selection, 'list.focusForeground': c.text, 'list.activeSelectionBackground': c.selection, 'list.activeSelectionForeground': c.text, 'list.highlightForeground': c.accent,
      'menu.background': c.side, 'menu.foreground': c.text, 'menu.border': c.line, 'menu.selectionBackground': c.selection, 'menu.selectionForeground': c.text, 'menu.separatorBackground': c.line,
      'peekViewEditor.background': c.panel, 'peekViewResult.background': c.side, 'peekViewTitle.background': c.side, 'peekView.border': c.accent, 'textLink.foreground': c.accent,
    },
  };
}
