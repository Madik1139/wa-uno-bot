import { describe, expect, it, vi } from 'vitest';
import { GeminiAiClient } from '../src/adapter/aiClient.js';

describe('GeminiAiClient', () => {
  it('throws when apiKey is empty', () => {
    expect(() => new GeminiAiClient({ apiKey: '   ' })).toThrow('GEMINI_API_KEY is required');
  });

  it('sends POST request with x-goog-api-key header and returns trimmed response text', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: '  Halo Andi! Kartu UNO punya 108 kartu.  ' }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const client = new GeminiAiClient({
      apiKey: 'test-secret-key',
      model: 'gemini-flash-lite-latest',
      fetchImpl: fetchMock,
    });

    const reply = await client.ask('berapa jumlah kartu UNO?', 'Andi');
    expect(reply).toBe('Halo Andi! Kartu UNO punya 108 kartu.');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/models/gemini-flash-lite-latest:generateContent');
    expect(String(url)).not.toContain('test-secret-key');
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('test-secret-key');
  });

  it('falls back to secondary model on 503/404/429 and throws when all fail', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('overloaded', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Halo dari fallback!' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const client = new GeminiAiClient({
      apiKey: 'test-key',
      model: 'gemini-flash-lite-latest',
      fallbackModels: ['gemini-3.5-flash-lite'],
      fetchImpl: fetchMock,
    });

    await expect(client.ask('halo', 'Andi')).resolves.toBe('Halo dari fallback!');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const alwaysFail = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('rate limited', { status: 429 }));
    const failClient = new GeminiAiClient({
      apiKey: 'test-key',
      model: 'm1',
      fallbackModels: ['m2'],
      fetchImpl: alwaysFail,
    });
    await expect(failClient.ask('halo', 'Andi')).rejects.toThrow('GEMINI_HTTP_429');
  });
});
