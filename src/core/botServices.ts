import type { AiResponder } from '../adapter/aiClient.js';
import type { StatsRepository } from '../store/statsRepository.js';

export interface BotIncomingContext {
  chatJid: string;
  senderJid: string;
  senderName: string;
  text: string;
  isGroup: boolean;
  groupName?: string;
  isGroupAdmin?: boolean;
  isBotMentioned?: boolean;
}

/**
 * Shared bot services injected into isolated GameModule controllers.
 * Ensures all outbound messages go through OutgoingQueue (anti-ban)
 * and keeps game modules decoupled from Baileys transport internals.
 */
export interface BotServices {
  getPrefix(): string;
  enqueueText(jid: string, text: string, mentions?: string[]): Promise<void>;
  enqueueSticker?(jid: string, buffer: Buffer): Promise<void>;
  safeEnqueueDm(
    playerJid: string,
    playerName: string,
    text: string,
    fallbackGroupJid?: string,
  ): Promise<boolean>;
  aiClient?: AiResponder;
  stats?: StatsRepository;
  nowFn(): number;
  botTurnDelayMs: number;
  onError?(context: string, err: unknown): void;
}
