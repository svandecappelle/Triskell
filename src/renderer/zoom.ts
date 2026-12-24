/** Taille du texte, réglable séparément dans chaque zone de la fenêtre et mémorisée sur le poste. */
export interface ZoomArea {
  label: string;
  element: HTMLElement;
  /** Clé de mémorisation : seul l'écart avec la taille normale est gardé, settings.json n'est pas modifié. */
  key: string;
  min: number;
  max: number;
  normal: () => number;
  apply: (size: number) => void;
}

export class Zoom {
  onChange: (zoomed: { area: ZoomArea; size: number }[]) => void = () => {};
  /** Dernière zone cliquée ou ayant reçu le focus : cible des raccourcis. */
  private last: ZoomArea;

  constructor(private readonly areas: ZoomArea[]) {
    this.last = areas[0];
    for (const area of areas) {
      const use = () => (this.last = area);
      area.element.addEventListener('pointerdown', use, true);
      area.element.addEventListener('focusin', use, true);
      this.wheel(area);
    }
  }

  size(area: ZoomArea): number {
    return this.clamp(area, area.normal() + (Number(localStorage.getItem(area.key)) || 0));
  }

  private clamp = (area: ZoomArea, size: number) => Math.max(area.min, Math.min(area.max, size));

  /** Agrandit ou réduit d'un nombre de pixels ; 0 rétablit la taille normale. Sans zone : la dernière utilisée. */
  change(step: number, area = this.last.element.offsetParent ? this.last : this.areas[0]): void {
    // Part de la taille affichée : les pas au-delà des bornes ne s'accumulent pas.
    localStorage.setItem(area.key, String(step ? this.clamp(area, this.size(area) + step) - area.normal() : 0));
    this.refresh();
  }

  refresh(): void {
    const sizes = this.areas.map((area) => ({ area, size: this.size(area) }));
    for (const { area, size } of sizes) area.apply(size);
    this.onChange(sizes.filter(({ area, size }) => size !== area.normal()));
  }

  private wheel(area: ZoomArea): void {
    let travel = 0;
    area.element.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      // Un cran de molette vaut un pas ; un pavé tactile envoie beaucoup de petits mouvements.
      travel = Math.sign(travel) === -Math.sign(e.deltaY) ? e.deltaY : travel + e.deltaY;
      if (Math.abs(travel) < 50) return;
      this.change(travel < 0 ? 1 : -1, area);
      travel = 0;
    }, { capture: true, passive: false });
  }
}
