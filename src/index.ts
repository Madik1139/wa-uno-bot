import 'dotenv/config';
import { startWhatsAppBot, type RunningWhatsAppBot } from './adapter/whatsapp.js';
import { loadCardAssets } from './store/assetCache.js';
import { roomStore } from './store/roomStore.js';
import { StatsRepository } from './store/statsRepository.js';

const statsRepository = new StatsRepository();
let runningBot: RunningWhatsAppBot | null = null;

async function main(): Promise<void> {
  const loadedCount = await loadCardAssets();
  console.log(`Loaded ${loadedCount} UNO WebP card stickers into memory.`);

  runningBot = await startWhatsAppBot('auth_info', 0, statsRepository);
}

function cleanupResources(): void {
  runningBot?.shutdown();
  runningBot = null;
  roomStore.clearAllRooms();
  statsRepository.close();
}

function shutdown(): void {
  cleanupResources();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (err) => {
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack ?? '' : '';
  const isFatalNoiseError =
    message.includes('Unsupported state or unable to authenticate data') ||
    stack.includes('noise-handler');

  if (isFatalNoiseError) {
    console.error('Fatal Baileys Noise frame error — exiting so PM2 restarts cleanly:', err);
    cleanupResources();
    process.exit(1);
  }

  console.error('Unhandled promise rejection (kept alive):', err);
});

main().catch((err) => {
  console.error('Fatal error starting WA-UNO Bot:', err);
  cleanupResources();
  process.exit(1);
});
