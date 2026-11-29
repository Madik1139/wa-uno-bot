import 'dotenv/config';
import { startWhatsAppBot } from './adapter/whatsapp.js';
import { loadCardAssets } from './store/assetCache.js';
import { roomStore } from './store/roomStore.js';
import { StatsRepository } from './store/statsRepository.js';

const statsRepository = new StatsRepository();

async function main(): Promise<void> {
  const loadedCount = await loadCardAssets();
  console.log(`Loaded ${loadedCount} UNO WebP card stickers into memory.`);

  await startWhatsAppBot('auth_info', 0, statsRepository);
}

function shutdown(): void {
  roomStore.clearAllRooms();
  statsRepository.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (err) => {
  console.error('Unhandled promise rejection (kept alive):', err);
});

main().catch((err) => {
  console.error('Fatal error starting WA-UNO Bot:', err);
  statsRepository.close();
  process.exit(1);
});
