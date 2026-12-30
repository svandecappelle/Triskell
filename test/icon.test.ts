import { existsSync, readFileSync } from 'node:fs';
import { join } from '../src/main/paths';
import { expect, test } from 'vitest';

const repo = join(__dirname, '..');
const { build } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
/** Taille annoncée par un PNG. */
const size = (png: Buffer) => (png.subarray(1, 4).toString() === 'PNG' ? [png.readUInt32BE(16), png.readUInt32BE(20)] : null);

test('icônes des paquets : chaque taille est la bonne, celles de Windows aussi', () => {
  for (const n of [16, 24, 32, 48, 64, 128, 256, 512]) expect(size(readFileSync(join(repo, build.linux.icon, `${n}x${n}.png`)))).toEqual([n, n]);
  const ico = readFileSync(join(repo, build.win.icon));
  const images = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
    const at = 6 + 16 * i;
    const start = ico.readUInt32LE(at + 12);
    const announced = ico.readUInt8(at) || 256;
    expect(size(ico.subarray(start, start + ico.readUInt32LE(at + 8)))).toEqual([announced, announced]);
    return announced;
  });
  expect(images).toEqual([16, 24, 32, 48, 64, 128, 256]);
  expect(existsSync(join(repo, 'dist', 'icon.png'))).toBe(true);
});
