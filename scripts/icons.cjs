/**
 * Icônes des paquets et de la fenêtre, tirées de build/icon.svg : npm run icons
 * Jusqu'à 48 px, build/icon-petit.svg : les logos des langages n'y seraient plus lisibles.
 * Tourne dans Electron, qui sait dessiner du SVG. Le résultat est versionné : à relancer seulement si un dessin change.
 */
const { app, BrowserWindow } = require('electron');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const build = join(__dirname, '..', 'build');
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
/** Windows n'accepte pas plus de 256 px, écrit 0. */
const ICO = [16, 24, 32, 48, 64, 128, 256];

function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(size % 256, at);
    head.writeUInt8(size % 256, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map((i) => i.png)]);
}

async function main() {
  await app.whenReady();
  const window = new BrowserWindow({ show: false });
  await window.loadURL('data:text/html,<title>icones</title>');
  mkdirSync(join(build, 'icons'), { recursive: true });
  const images = [];
  for (const size of SIZES) {
    const svg = readFileSync(join(build, size <= 48 ? 'icon-petit.svg' : 'icon.svg'), 'utf8').replace('<svg ', `<svg width="${size}" height="${size}" `);
    const data = await window.webContents.executeJavaScript(`(async () => {
      const image = new Image();
      image.src = 'data:image/svg+xml,' + encodeURIComponent(${JSON.stringify(svg)});
      await image.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: ${size}, height: ${size} });
      canvas.getContext('2d').drawImage(image, 0, 0);
      return canvas.toDataURL('image/png');
    })()`);
    const png = Buffer.from(data.split(',')[1], 'base64');
    writeFileSync(join(build, 'icons', `${size}x${size}.png`), png);
    images.push({ size, png });
  }
  writeFileSync(join(build, 'icon.ico'), ico(images.filter((i) => ICO.includes(i.size))));
  console.log(`${SIZES.length} tailles et icon.ico dans build/`);
}
main().then(() => app.exit(0), (e) => {
  console.error(e);
  app.exit(1);
});
