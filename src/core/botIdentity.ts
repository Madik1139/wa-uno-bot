export const BOT_JID_PREFIX = 'bot_uno_';
export const UC_BOT_PREFIX = 'ucbot:';

/**
 * Returns true if the given JID belongs to an internal AI bot player
 * across any game module (UNO, Domino, Cangkulan, Undercover).
 */
export function isBotJid(jid: string): boolean {
  return jid.startsWith(BOT_JID_PREFIX) || jid.startsWith(UC_BOT_PREFIX);
}

/**
 * Formats a player mention for WhatsApp/Baileys.
 * - Human players: `@<userPart>` so `mentions: [jid]` highlights properly in WhatsApp.
 * - Bot players: `*<name>*` without `@`.
 */
export function formatMention(
  jid: string,
  fallbackName?: string,
  isBot?: boolean,
): string {
  if (isBot || isBotJid(jid)) {
    return `*${fallbackName || 'Bot AI'}*`;
  }
  const userPart = jid.split('@')[0]?.split(':')[0];
  if (userPart) {
    return `@${userPart}`;
  }
  return `@${fallbackName || jid}`;
}
