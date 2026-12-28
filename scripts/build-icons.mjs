// Makes every icon and the share image in public/ from the drawings in brand/.
// brand/icon.svg: phones and the header. brand/small.svg: 32 and 48 pixels. brand/tab.svg: 16 pixels, drawn to the pixel.
// brand/mask.svg: Android, which may cut it to a circle. brand/card.svg: the share image; its text is shapes, so no font is needed.
// Run: pnpm icons
import sharp from 'sharp';
import pngToIco from 'png-to-ico';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const pub = (name) => path.join(ROOT, 'public', name);

// density makes the SVG draw at the final size, so nothing is scaled afterwards.
const draw = (name, width, base = 64) =>
  sharp(path.join(ROOT, 'brand', `${name}.svg`), { density: (72 * width) / base }).flatten().png().toBuffer();

const ladder = [
  ['favicon-16.png', 'tab', 16],
  ['favicon-32.png', 'small', 32],
  ['favicon-48.png', 'small', 48],
  ['logo-64.png', 'small', 64],
  ['apple-touch-icon.png', 'icon', 180],
  ['icon-192.png', 'icon', 192],
  ['icon-512.png', 'icon', 512],
  ['icon-maskable-512.png', 'mask', 512],
  ['assets/brand/arwx-mark-1024.png', 'icon', 1024],
];
for (const [file, name, size] of ladder) await writeFile(pub(file), await draw(name, size));

await writeFile(pub('og-image.png'), await draw('card', 1200, 1200));
await writeFile(
  pub('favicon.ico'),
  await pngToIco([await draw('tab', 16), await draw('small', 32), await draw('small', 48)]),
);

for (const [file, , size] of [...ladder, ['og-image.png', '', '1200x630'], ['favicon.ico', '', '16/32/48']]) {
  console.log(`${file} ${size}`);
}
