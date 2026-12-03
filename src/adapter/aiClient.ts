export interface AiResponder {
  ask(prompt: string, senderName: string, sessionKey?: string): Promise<string>;
  clearHistory?(sessionKey: string): void;
}

export interface GeminiAiClientOptions {
  apiKey: string;
  model?: string;
  fallbackModels?: string[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxTurns?: number;
  historyTtlMs?: number;
  maxSessions?: number;
}

interface ChatTurn {
  role: 'user' | 'model';
  text: string;
}

interface ChatSession {
  turns: ChatTurn[];
  updatedAt: number;
}

const DEFAULT_GEMINI_MODEL = 'gemini-flash-lite-latest';
const DEFAULT_FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_TURNS = 6;
const DEFAULT_HISTORY_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_SESSIONS = 200;

const SYSTEM_INSTRUCTION = [
  'Kamu adalah asisten AI serba bisa yang ramah dan membantu di dalam WA-UNO Bot (WhatsApp).',
  'Jawab pertanyaan umum apa pun (pengetahuan umum, tips, coding, aturan UNO, dll.) dalam Bahasa Indonesia yang santai, jelas, dan ringkas (maksimal 3-4 paragraf pendek agar nyaman dibaca di layar HP).',
  'Jika ditanya info real-time yang butuh internet langsung seperti cuaca saat ini, jelaskan dengan jujur bahwa kamu tidak punya akses data real-time.',
  'Tolak dengan sopan permintaan yang berisi spam massal, ujaran kebencian, atau konten berbahaya.',
].join(' ');

interface GeminiCandidatePart {
  text?: string;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: GeminiCandidatePart[];
    };
  }>;
}

/**
 * Lightweight Google AI Studio (Gemini) REST client with automatic fallback models
 * and short-term per-chat conversation memory.
 */
export class GeminiAiClient implements AiResponder {
  private readonly apiKey: string;
  private readonly models: string[];
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxTurns: number;
  private readonly historyTtlMs: number;
  private readonly maxSessions: number;
  private readonly sessions = new Map<string, ChatSession>();

  constructor(options: GeminiAiClientOptions) {
    if (!options.apiKey.trim()) {
      throw new Error('GEMINI_API_KEY is required');
    }
    this.apiKey = options.apiKey.trim();
    const primary = options.model?.trim() || DEFAULT_GEMINI_MODEL;
    const fallbacks = options.fallbackModels ?? DEFAULT_FALLBACK_MODELS;
    this.models = Array.from(new Set([primary, ...fallbacks]));
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxTurns = options.maxTurns ?? DEFAULT_MAX_TURNS;
    this.historyTtlMs = options.historyTtlMs ?? DEFAULT_HISTORY_TTL_MS;
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
  }

  private getActiveHistory(sessionKey: string | undefined, now: number): ChatTurn[] {
    if (!sessionKey) return [];
    const existing = this.sessions.get(sessionKey);
    if (!existing) return [];
    if (now - existing.updatedAt > this.historyTtlMs) {
      this.sessions.delete(sessionKey);
      return [];
    }
    return existing.turns;
  }

  private saveTurn(
    sessionKey: string | undefined,
    userText: string,
    modelText: string,
    now: number,
  ): void {
    if (!sessionKey) return;
    if (!this.sessions.has(sessionKey) && this.sessions.size >= this.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey) this.sessions.delete(oldestKey);
    }
    const prev = this.getActiveHistory(sessionKey, now);
    const updated: ChatTurn[] = [
      ...prev,
      { role: 'user' as const, text: userText },
      { role: 'model' as const, text: modelText },
    ].slice(-this.maxTurns * 2);

    this.sessions.set(sessionKey, { turns: updated, updatedAt: now });
  }

  clearHistory(sessionKey: string): void {
    this.sessions.delete(sessionKey);
  }

  private async requestModel(
    model: string,
    contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>,
  ): Promise<string> {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model,
    )}:generateContent`;

    const response = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: SYSTEM_INSTRUCTION }],
        },
        contents,
        generationConfig: {
          maxOutputTokens: 300,
          temperature: 0.7,
        },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`GEMINI_HTTP_${response.status}`);
    }

    const data = (await response.json()) as GeminiResponse;
    const text =
      data.candidates?.[0]?.content?.parts
        ?.map((part) => part.text ?? '')
        .join('')
        .trim() || '';

    if (!text) {
      throw new Error('GEMINI_EMPTY_RESPONSE');
    }

    return text;
  }

  async ask(prompt: string, senderName: string, sessionKey?: string): Promise<string> {
    const now = Date.now();
    const history = this.getActiveHistory(sessionKey, now);
    const userMessageText = `Pengguna (${senderName}): ${prompt}`;
    const contents = [
      ...history.map((turn) => ({
        role: turn.role,
        parts: [{ text: turn.text }],
      })),
      {
        role: 'user' as const,
        parts: [{ text: userMessageText }],
      },
    ];

    let lastError: unknown;
    for (const model of this.models) {
      try {
        const answer = await this.requestModel(model, contents);
        this.saveTurn(sessionKey, userMessageText, answer, Date.now());
        return answer;
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : '';
        const isRetryable =
          msg === 'GEMINI_HTTP_404' ||
          msg === 'GEMINI_HTTP_429' ||
          msg === 'GEMINI_HTTP_503';
        if (!isRetryable) {
          throw err;
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error('GEMINI_FAILED');
  }
}
