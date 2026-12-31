/** Actions rapides (Ctrl+.) avec un serveur de langage lent. */
import type * as monaco from 'monaco-editor';

/** Ce que Monaco appelle « Triggered » ; 1 : demandé par l'utilisateur, 2 : cherché tout seul pour l'ampoule. */
interface Asked {
  type: number;
  trigger: { type: number };
  position: monaco.IPosition;
  actions: Promise<unknown>;
  cancel(): void;
}
interface Model {
  setState(state: Partial<Asked>, skipNotify?: boolean): void;
}

/**
 * Après un déplacement du curseur, Monaco cherche tout seul les actions pour son ampoule, et annule alors celles que l'utilisateur
 * vient de demander : si le serveur tarde, le menu ne s'ouvre jamais. Sa demande passe donc devant, tant que le curseur ne bouge plus.
 */
export function keepQuickFix(editor: monaco.editor.ICodeEditor): void {
  const model = (editor.getContribution('editor.contrib.codeActionController') as unknown as { _model?: Model } | null)?._model;
  if (typeof model?.setState !== 'function') return;
  const setState = model.setState.bind(model);
  let waiting: Partial<Asked> | undefined;
  model.setState = (state, skipNotify) => {
    const automatic = state.type === 1 && state.trigger?.type === 2;
    const [from, to] = [waiting?.position, state.position];
    if (automatic && from && from.lineNumber === to?.lineNumber && from.column === to.column) return state.cancel?.();
    waiting = undefined;
    if (state.type === 1 && state.trigger?.type === 1) {
      const asked = (waiting = state);
      const done = () => {
        if (waiting === asked) waiting = undefined;
      };
      state.actions!.then(done, done);
    }
    setState(state, skipNotify);
  };
}
