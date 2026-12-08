import type { BotIncomingContext } from './botServices.js';
import type { GameModule } from './gameModule.js';

export type GameRouteResult =
  | { status: 'handled' }
  | { status: 'blocked'; activeGameName: string }
  | { status: 'unhandled' };

/**
 * Coordinates isolated GameModules and enforces "1 chat = at most 1 active game".
 */
export class GameRegistry {
  private readonly modules: GameModule[] = [];

  register(module: GameModule): void {
    if (this.modules.some((m) => m.id === module.id)) {
      throw new Error(`DUPLICATE_GAME_MODULE:${module.id}`);
    }
    this.modules.push(module);
  }

  listModules(): readonly GameModule[] {
    return this.modules;
  }

  getModuleById(id: string): GameModule | undefined {
    return this.modules.find((m) => m.id === id);
  }

  getModuleByAlias(rawAlias: string): GameModule | undefined {
    const normalized = rawAlias.trim().toLowerCase();
    if (!normalized) return undefined;
    return this.modules.find(
      (m) => m.id === normalized || m.aliases.includes(normalized),
    );
  }

  getActiveModule(chatJid: string): GameModule | undefined {
    return this.modules.find((m) => m.hasActiveSession(chatJid));
  }

  hasActiveNonUnoGame(chatJid: string): boolean {
    return Boolean(this.getActiveModule(chatJid));
  }

  findMatchingStartModule(rawText: string, prefix: string): GameModule | undefined {
    return this.modules.find((m) => m.isStartCommand(rawText, prefix));
  }

  getAiContextSummary(
    chatJid: string,
    isGroup: boolean,
    senderJid?: string,
  ): string | null {
    const active = this.getActiveModule(chatJid);
    if (active?.getAiContextSummary) {
      return active.getAiContextSummary(chatJid, isGroup, senderJid);
    }
    if (!isGroup && senderJid) {
      for (const mod of this.modules) {
        const summary = mod.getAiContextSummary?.(chatJid, false, senderJid);
        if (summary) return summary;
      }
    }
    return null;
  }

  async routeMessage(
    ctx: BotIncomingContext,
    prefix: string,
    unoActiveInChat = false,
  ): Promise<GameRouteResult> {
    const activeMod = this.getActiveModule(ctx.chatJid);
    const startTarget = this.findMatchingStartModule(ctx.text, prefix);

    if (activeMod) {
      if (startTarget && startTarget.id !== activeMod.id) {
        return { status: 'blocked', activeGameName: activeMod.displayName };
      }
      const handled = await activeMod.handleMessage(ctx);
      if (handled) {
        return { status: 'handled' };
      }
      // If not handled by active module, allow global commands (.help, .ai, .lb, etc.) to fall through
      return { status: 'unhandled' };
    }

    if (!ctx.isGroup) {
      for (const mod of this.modules) {
        if (mod.canHandleDmCommand?.(ctx, prefix)) {
          const handled = await mod.handleMessage(ctx);
          if (handled) {
            return { status: 'handled' };
          }
        }
      }
    }

    if (startTarget) {
      if (ctx.isGroup && unoActiveInChat) {
        return { status: 'blocked', activeGameName: 'UNO' };
      }
      const handled = await startTarget.handleMessage(ctx);
      return handled ? { status: 'handled' } : { status: 'unhandled' };
    }

    return { status: 'unhandled' };
  }

  clearAll(): void {
    for (const mod of this.modules) {
      mod.clearAll();
    }
  }
}
