/** Le secret : un message, deux pilules, une pluie de code, puis un thème de plus. */
import { h } from './ui';
import { tr } from '../shared/i18n';

const TEXT = tr`Réveille-toi, développeur…\nLa compilation te surveille.\nSuis le lapin blanc.`;
const SIZE = 18;
const FONT = `${SIZE - 2}px 'JetBrains Mono', 'DejaVu Sans Mono', monospace`;
const still = matchMedia('(prefers-reduced-motion: reduce)');

const UNLOCKED = 'secret';
export const unlocked = () => localStorage.getItem(UNLOCKED) !== null;

let glyphs = '';
/** Sans police japonaise, tous les kanas donnent le même carré : la pluie s'en passe. */
function alphabet(): string {
  if (glyphs) return glyphs;
  const [a, b] = ['ｱ', 'ﾎ'].map((char) => {
    const x = h('canvas', { width: 24, height: 24 }).getContext('2d', { willReadFrequently: true })!;
    x.font = FONT;
    x.fillText(char, 2, 18);
    return x.getImageData(0, 0, 24, 24).data.join();
  });
  return (glyphs = `${a === b ? 'ABCDEFGHJKLMNPRSTUVXYZ' : 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓ'}0123456789:=*+<>`);
}

class Rain {
  readonly canvas = h('canvas', { class: 'rain', ariaHidden: 'true' });
  private readonly context = this.canvas.getContext('2d')!;
  private readonly resize = new ResizeObserver(() => this.fit());
  private columns: { y: number; speed: number; length: number; chars: string[] }[] = [];
  private frame = 0;
  private last = 0;

  /** `gap` : durée d'une image, en ms ; `warm` : la pluie est déjà installée. */
  constructor(private readonly gap: number, private readonly warm: boolean) {
    this.resize.observe(this.canvas);
    if (!still.matches) this.frame = requestAnimationFrame(this.loop);
  }

  private readonly loop = (now: number) => {
    this.frame = requestAnimationFrame(this.loop);
    // Une fenêtre à l'arrière-plan ne dépense rien.
    if (now - this.last < this.gap || !document.hasFocus()) return;
    this.last = now;
    this.draw();
  };

  private fit(): void {
    const { clientWidth: w, clientHeight: height } = this.canvas;
    const ratio = Math.min(devicePixelRatio, 2);
    this.canvas.width = w * ratio;
    this.canvas.height = height * ratio;
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const all = alphabet();
    this.columns = Array.from({ length: Math.ceil(w / SIZE) }, () => ({
      y: Math.random() * -40,
      speed: 0.5 + Math.random() * 0.9,
      length: 10 + Math.floor(Math.random() * 22),
      chars: Array.from({ length: Math.ceil(height / SIZE) + 1 }, () => all[Math.floor(Math.random() * all.length)]),
    }));
    if (this.warm) for (let i = 0; i < 60; i++) this.advance();
    this.draw();
  }

  private advance(): void {
    for (const c of this.columns) {
      c.y += c.speed;
      if (c.y - c.length > c.chars.length) c.y = Math.random() * -12;
      if (Math.random() < 0.25) c.chars[Math.floor(Math.random() * c.chars.length)] = glyphs[Math.floor(Math.random() * glyphs.length)];
    }
  }

  private draw(): void {
    this.advance();
    const x = this.context;
    x.clearRect(0, 0, this.canvas.clientWidth, this.canvas.clientHeight);
    x.font = FONT;
    this.columns.forEach((c, i) => {
      for (let k = 0; k < c.length; k++) {
        const row = Math.floor(c.y) - k;
        if (row < 0 || row >= c.chars.length) continue;
        const a = 1 - k / c.length;
        x.fillStyle = k ? `rgb(0 ${150 + 105 * a} ${20 + 70 * a} / ${a})` : '#e8ffee';
        x.fillText(c.chars[row], i * SIZE, (row + 1) * SIZE);
      }
    });
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.canvas.remove();
  }
}

/** Pluie discrète derrière l'éditeur et le terminal. */
export class RainBackground {
  private rain?: Rain;
  constructor(private readonly parent: HTMLElement) {}
  set(on: boolean): void {
    if (on === !!this.rain) return;
    this.rain?.dispose();
    this.rain = on ? new Rain(110, true) : undefined;
    if (this.rain) this.parent.prepend(this.rain.canvas);
    document.documentElement.classList.toggle('raining', on);
  }
}

/** Plein écran par-dessus l'application ; prend le focus et le rend à la fermeture. */
function stage(kind: string): { element: HTMLElement; close: () => void } {
  const previous = document.activeElement as HTMLElement | null;
  const element = h('div', { class: `overlay ${kind}`, role: 'dialog', ariaLabel: 'Matrix', tabIndex: -1 });
  document.body.append(element);
  element.focus();
  return { element, close: () => (element.remove(), previous?.focus?.()) };
}
const MODIFIERS = new Set(['Control', 'Shift', 'Alt', 'AltGraph', 'Meta']);

/** Pluie de quatre secondes, qu'une touche ou un clic arrête ; `during` s'exécute à couvert. */
export async function pour(during?: () => Promise<void>): Promise<void> {
  if (document.querySelector('.overlay')) return;
  if (still.matches) return during?.();
  const { element, close } = stage('downpour');
  const rain = new Rain(45, false);
  element.append(rain.canvas);
  let stop = () => {};
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  element.addEventListener('mousedown', stop);
  element.addEventListener('keydown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!MODIFIERS.has(e.key)) stop();
  });
  const wait = (ms: number) => Promise.race([stopped, new Promise<void>((resolve) => setTimeout(resolve, ms))]);
  try {
    await wait(1800);
    await during?.();
    await wait(2200);
    element.classList.add('ending');
    await wait(500);
  } finally {
    rain.dispose();
    close();
  }
}

/** Le message et les deux pilules ; vrai pour la rouge. */
function choose(): Promise<boolean> {
  return new Promise((resolve) => {
    const { element, close } = stage('wake');
    const finish = (red: boolean) => (clearInterval(timer), close(), resolve(red));
    const text = h('p', { ariaLabel: TEXT });
    const red = h('button', { class: 'pill red', onclick: () => finish(true) }, tr`Voir le code`);
    const blue = h('button', { class: 'pill blue', onclick: () => finish(false) }, tr`Revenir au travail`);
    const pills = h('div', { class: 'pills', hidden: true }, red, blue);
    element.append(h('div', {}, text, pills));
    let shown = still.matches ? TEXT.length : 0;
    const step = () => {
      text.textContent = TEXT.slice(0, ++shown);
      if (shown < TEXT.length) return;
      clearInterval(timer);
      pills.hidden = false;
      if (element.contains(document.activeElement)) red.focus();
    };
    const timer = setInterval(step, 38);
    const skip = () => pills.hidden && ((shown = TEXT.length), step());
    element.addEventListener('mousedown', skip);
    element.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') finish(false);
      else if (pills.hidden) {
        // La touche qui abrège le texte ne choisit pas une pilule.
        e.preventDefault();
        if (!MODIFIERS.has(e.key)) skip();
      } else if (['Tab', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        (document.activeElement === red ? blue : red).focus();
      }
    });
  });
}

export async function wakeUp(install: () => Promise<void>): Promise<void> {
  if (document.querySelector('.overlay') || !(await choose())) return;
  localStorage.setItem(UNLOCKED, '1');
  await pour(install);
}
