import map from 'virtual:seti';
import { fileIcon } from '../shared/file-icons';
import { h } from './ui';

/** Icône seti d'un fichier d'après son nom. */
export function fileIconElement(name: string): HTMLElement {
  const { image, color } = fileIcon(map, name);
  return h('span', { class: `seti seti-${image} i-${color}`, ariaHidden: 'true' });
}
