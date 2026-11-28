import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Card } from '../types/game.js';

const idCache = new Map<string, Buffer>();
const faceCache = new Map<string, Buffer>();

/**
 * Derives a `${color}_${value}` face key from a card filename ID.
 * Examples:
 * - "wild_draw4_1" -> "wild_wild_draw4"
 * - "wild_1" -> "wild_wild"
 * - "red_0" -> "red_0"
 * - "red_7_a" -> "red_7"
 * - "blue_draw2_b" -> "blue_draw2"
 */
export function deriveFaceKeyFromFilename(cardId: string): string {
  if (cardId.startsWith('wild_draw4_')) {
    return 'wild_wild_draw4';
  }
  if (cardId.startsWith('wild_')) {
    return 'wild_wild';
  }
  if (cardId.endsWith('_a') || cardId.endsWith('_b')) {
    return cardId.slice(0, -2);
  }
  return cardId;
}

/**
 * Loads all `.webp` card stickers from `assetsDir` into memory.
 */
export async function loadCardAssets(
  assetsDir: string = path.resolve(process.cwd(), 'assets/cards'),
): Promise<number> {
  const entries = await readdir(assetsDir, { withFileTypes: true });
  const webpFiles = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.webp'))
    .map((entry) => entry.name);

  if (webpFiles.length === 0) {
    throw new Error(`No .webp card assets found in ${assetsDir}`);
  }

  idCache.clear();
  faceCache.clear();

  await Promise.all(
    webpFiles.map(async (fileName) => {
      const cardId = fileName.slice(0, -'.webp'.length);
      const buffer = await readFile(path.join(assetsDir, fileName));
      idCache.set(cardId, buffer);

      const faceKey = deriveFaceKeyFromFilename(cardId);
      if (!faceCache.has(faceKey)) {
        faceCache.set(faceKey, buffer);
      }
    }),
  );

  return idCache.size;
}

/**
 * Returns the pre-loaded WebP sticker Buffer for a given Card.
 */
export function getCardStickerBuffer(card: Card): Buffer {
  if (idCache.size === 0) {
    throw new Error('Card assets not loaded. Call loadCardAssets() first.');
  }

  const byId = idCache.get(card.id);
  if (byId) {
    return byId;
  }

  const faceKey = `${card.color}_${card.value}`;
  const byFace = faceCache.get(faceKey);
  if (byFace) {
    return byFace;
  }

  throw new Error(`Sticker buffer not found for card ${card.id} (${faceKey})`);
}

/**
 * Returns the number of card buffers currently loaded in memory.
 */
export function getLoadedAssetCount(): number {
  return idCache.size;
}

/**
 * Clears all cached sticker buffers from memory.
 */
export function clearAssetCache(): void {
  idCache.clear();
  faceCache.clear();
}
