import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { createDeck } from '../src/engine/unoEngine.js';
import type { CardColor, CardValue } from '../src/types/game.js';

const COLOR_HEX: Record<CardColor, string> = {
  red: '#D72600',
  yellow: '#ECD407',
  green: '#379711',
  blue: '#0956BF',
  wild: '#1A1A1A',
};

const MAX_STICKER_BYTES = 100 * 1024;

function getDisplayLabel(value: CardValue): string {
  switch (value) {
    case 'skip':
      return 'SKIP';
    case 'reverse':
      return 'REV';
    case 'draw2':
      return '+2';
    case 'wild':
      return 'WILD';
    case 'wild_draw4':
      return '+4';
    default:
      return value;
  }
}

function getCenterFontSize(label: string): number {
  if (label.length === 1) return 156;
  if (label.length === 2) return 132;
  if (label.length === 3) return 98;
  return 82;
}

function buildCardSvg(color: CardColor, value: CardValue): string {
  const bg = COLOR_HEX[color];
  const label = getDisplayLabel(value);
  const centerFontSize = getCenterFontSize(label);
  const cornerFontSize = label.length >= 3 ? 34 : 44;
  const textColor = color === 'yellow' ? '#1A1A1A' : '#FFFFFF';
  const centerTextColor = color === 'wild' ? '#FFFFFF' : bg;

  const wildQuadrants =
    color === 'wild'
      ? `
    <g transform="translate(256, 256) rotate(-25)">
      <clipPath id="ovalClip">
        <ellipse cx="0" cy="0" rx="126" ry="188" />
      </clipPath>
      <g clip-path="url(#ovalClip)">
        <rect x="-140" y="-200" width="140" height="200" fill="${COLOR_HEX.red}" />
        <rect x="0" y="-200" width="140" height="200" fill="${COLOR_HEX.blue}" />
        <rect x="-140" y="0" width="140" height="200" fill="${COLOR_HEX.yellow}" />
        <rect x="0" y="0" width="140" height="200" fill="${COLOR_HEX.green}" />
      </g>
      <ellipse cx="0" cy="0" rx="126" ry="188" fill="none" stroke="#FFFFFF" stroke-width="10" />
    </g>`
      : `
    <g transform="translate(256, 256) rotate(-25)">
      <ellipse cx="0" cy="0" rx="126" ry="188" fill="#FFFFFF" />
    </g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect x="64" y="16" width="384" height="480" rx="40" ry="40" fill="#FFFFFF" stroke="#111111" stroke-width="6" />
  <rect x="82" y="34" width="348" height="444" rx="28" ry="28" fill="${bg}" />
  ${wildQuadrants}
  <text x="104" y="86" font-family="Arial, Helvetica, sans-serif" font-weight="900" font-size="${cornerFontSize}" fill="${textColor}" text-anchor="start">${label}</text>
  <text x="408" y="458" font-family="Arial, Helvetica, sans-serif" font-weight="900" font-size="${cornerFontSize}" fill="${textColor}" text-anchor="end">${label}</text>
  <text x="256" y="256" dy="0.35em" font-family="Arial, Helvetica, sans-serif" font-weight="900" font-size="${centerFontSize}" fill="${centerTextColor}" stroke="${color === 'wild' ? '#111111' : 'none'}" stroke-width="${color === 'wild' ? '8' : '0'}" paint-order="stroke" text-anchor="middle">${label}</text>
</svg>`;
}

async function generateAllCards(): Promise<void> {
  const outputDir = path.resolve(process.cwd(), 'assets/cards');
  await mkdir(outputDir, { recursive: true });

  const deck = createDeck();
  const faceBufferCache = new Map<string, Buffer>();
  let maxBytes = 0;

  for (const card of deck) {
    const faceKey = `${card.color}_${card.value}`;
    let buffer = faceBufferCache.get(faceKey);

    if (!buffer) {
      const svg = buildCardSvg(card.color, card.value);
      buffer = await sharp(Buffer.from(svg))
        .resize(512, 512)
        .webp({ quality: 85 })
        .toBuffer();

      if (buffer.byteLength >= MAX_STICKER_BYTES) {
        throw new Error(
          `Sticker ${card.id} exceeded 100 KB limit (${buffer.byteLength} bytes)`,
        );
      }

      faceBufferCache.set(faceKey, buffer);
    }

    if (buffer.byteLength > maxBytes) {
      maxBytes = buffer.byteLength;
    }

    const filePath = path.join(outputDir, `${card.id}.webp`);
    await writeFile(filePath, buffer);
  }

  console.log(
    `Generated ${deck.length} UNO WebP stickers in ${outputDir} (max size: ${(maxBytes / 1024).toFixed(2)} KB)`,
  );
}

generateAllCards().catch((err) => {
  console.error('Failed to generate UNO card stickers:', err);
  process.exit(1);
});
