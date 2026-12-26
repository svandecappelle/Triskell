/** Presse-papiers lu d'avance : Vim et Emacs collent sans attendre, alors que le navigateur ne le donne qu'en différé. */
let version = 0;
let queue: Promise<unknown> = Promise.resolve();

export const clipboard = {
  text: '',
  write(text: string): void {
    version++;
    clipboard.text = text;
    queue = queue.then(() => navigator.clipboard.writeText(text)).catch(() => {});
  },
  /** Sans effet si la fenêtre n'a pas le focus : elle relira en le recevant. */
  refresh(): void {
    const asked = version;
    queue = queue.then(() => navigator.clipboard.readText()).then((text) => {
      if (asked === version) clipboard.text = text;
    }).catch(() => {});
  },
};
