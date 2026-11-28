import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDeck } from '../src/engine/unoEngine.js';
import {
  clearAssetCache,
  getCardStickerBuffer,
  getLoadedAssetCount,
  loadCardAssets,
} from '../src/store/assetCache.js';

const ASSETS_DIR = path.resolve(process.cwd(), 'assets/cards');

describe('Card Sticker Assets & AssetCache (Milestone 2 DoD)', () => {
  beforeEach(() => {
    clearAssetCache();
  });

  it('has 108 valid 512x512 WebP sticker files under 100 KB in assets/cards/', async () => {
    const files = (await readdir(ASSETS_DIR)).filter((f) => f.endsWith('.webp'));
    expect(files).toHaveLength(108);

    const checkedFaces = new Set<string>();
    for (const file of files) {
      const fullPath = path.join(ASSETS_DIR, file);
      const info = await stat(fullPath);
      expect(info.size).toBeGreaterThan(0);
      expect(info.size).toBeLessThan(100 * 1024);

      const facePrefix = file.replace(/(_a|_b|_\d+)?\.webp$/, '');
      if (!checkedFaces.has(facePrefix)) {
        checkedFaces.add(facePrefix);
        const meta = await sharp(fullPath).metadata();
        expect(meta.format).toBe('webp');
        expect(meta.width).toBe(512);
        expect(meta.height).toBe(512);
      }
    }
  });

  it('loadCardAssets() loads all 108 buffers and getCardStickerBuffer() returns valid WebP buffers', async () => {
    const count = await loadCardAssets(ASSETS_DIR);
    expect(count).toBe(108);
    expect(getLoadedAssetCount()).toBe(108);

    const deck = createDeck();
    for (const card of deck) {
      const buf = getCardStickerBuffer(card);
      expect(Buffer.isBuffer(buf)).toBe(true);
      expect(buf.byteLength).toBeGreaterThan(0);
      expect(buf.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(buf.subarray(8, 12).toString('ascii')).toBe('WEBP');
    }
  });

  it('supports fallback by color+value for custom IDs and wild chosenColor', async () => {
    await loadCardAssets(ASSETS_DIR);

    const customCardBuf = getCardStickerBuffer({
      id: 'custom_red_5',
      color: 'red',
      value: '5',
    });
    expect(customCardBuf.byteLength).toBeGreaterThan(0);

    const wildWithChosenBuf = getCardStickerBuffer({
      id: 'wild_draw4_2',
      color: 'wild',
      value: 'wild_draw4',
      chosenColor: 'blue',
    });
    expect(wildWithChosenBuf.byteLength).toBeGreaterThan(0);
  });

  it('throws an error when cache is not loaded', () => {
    expect(() =>
      getCardStickerBuffer({ id: 'red_5_a', color: 'red', value: '5' }),
    ).toThrow(/not loaded/i);
  });
});
