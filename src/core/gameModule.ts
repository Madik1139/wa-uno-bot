import type { BotIncomingContext } from './botServices.js';

/**
 * Plugin contract for an isolated game module.
 * Each game owns its own types, command parser, pure engine, AI prompts, templates, and controller.
 */
export interface GameModule {
  readonly id: string;
  readonly displayName: string;
  readonly aliases: readonly string[];

  hasActiveSession(chatJid: string): boolean;
  isStartCommand(rawText: string, prefix: string): boolean;
  canHandleDmCommand?(ctx: BotIncomingContext, prefix: string): boolean;

  /**
   * Handles an incoming message for this game module.
   * Returns true if the message was consumed by this module, false otherwise.
   */
  handleMessage(ctx: BotIncomingContext): Promise<boolean>;

  /**
   * Returns a safe, non-spoiler status summary for AI context injection, or null if no active session.
   */
  getAiContextSummary?(
    chatJid: string,
    isGroup: boolean,
    senderJid?: string,
  ): string | null;

  /**
   * Handles `.rule` / `.rules` / `.aturan` commands targeted at this game module.
   * `args` are the tokens after `.rule` (or after `.rule <game>`).
   */
  handleRuleCommand?(
    ctx: BotIncomingContext,
    args: string[],
  ): Promise<boolean>;

  /**
   * Returns formatted help text for this specific game.
   */
  getHelpText(prefix: string): string;

  /**
   * Cleans up all active sessions and timers (called on graceful shutdown).
   */
  clearAll(): void;
}
