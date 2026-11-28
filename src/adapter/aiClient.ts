export interface AiResponder {
  ask(prompt: string, senderName: string): Promise<string>;
}

export interface GeminiAiClientOptions {
  apiKey: string;
  model?: string;
  fallbackModels?: string[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_GEMINI_MODEL = 'gemini-flash-lite-latest';
const DEFAULT_FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
const DEFAULT_TIMEOUT_MS = 15_000;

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
 * Lightweight Google AI Studio (Gemini) REST client with automatic fallback models.
 */
export class GeminiAiClient implements AiResponder {
  private readonly apiKey: string;
  private readonly models: string[];
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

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
  }

  private async requestModel(
    model: string,
    prompt: string,
    senderName: string,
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
        contents: [
          {
            role: 'user',
            parts: [{ text: `Pengguna (${senderName}): ${prompt}` }],
          },
        ],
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

  async ask(prompt: string, senderName: string): Promise<string> {
    let lastError: unknown;
    for (const model of this.models) {
      try {
        return await this.requestModel(model, prompt, senderName);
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
