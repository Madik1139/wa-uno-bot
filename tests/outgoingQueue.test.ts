import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_DELAY_MS,
  DEFAULT_MIN_DELAY_MS,
  OutgoingQueue,
} from '../src/adapter/outgoingQueue.js';

describe('OutgoingQueue (Milestone 3 DoD)', () => {
  it('simulates 10 consecutive messages sent sequentially with configured jitter and concurrency=1', async () => {
    const queue = new OutgoingQueue({ minDelayMs: 30, maxDelayMs: 50 });
    const order: number[] = [];
    const timestamps: number[] = [];
    let activeCount = 0;
    let maxConcurrency = 0;

    await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        queue.enqueue(async () => {
          activeCount++;
          maxConcurrency = Math.max(maxConcurrency, activeCount);
          timestamps.push(Date.now());
          order.push(idx + 1);
          await new Promise((r) => setTimeout(r, 2));
          activeCount--;
        }),
      ),
    );

    expect(order).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(maxConcurrency).toBe(1);
    expect(timestamps).toHaveLength(10);

    for (let i = 1; i < timestamps.length; i++) {
      const gap = timestamps[i] - timestamps[i - 1];
      expect(gap).toBeGreaterThanOrEqual(25);
    }
  });

  it('uses default 450-850 ms jitter between 10 consecutive messages', async () => {
    const recordedDelays: number[] = [];
    const queue = new OutgoingQueue({
      sleep: async (ms) => {
        recordedDelays.push(ms);
      },
    });

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, idx) => queue.enqueue(() => idx + 1)),
    );

    expect(results).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(recordedDelays).toHaveLength(9);
    for (const delay of recordedDelays) {
      expect(delay).toBeGreaterThanOrEqual(DEFAULT_MIN_DELAY_MS);
      expect(delay).toBeLessThanOrEqual(DEFAULT_MAX_DELAY_MS);
    }
  });

  it('continues processing subsequent messages even if one task throws', async () => {
    const queue = new OutgoingQueue({
      minDelayMs: 10,
      maxDelayMs: 10,
      sleep: async () => {},
    });

    const p1 = queue.enqueue(() => 'ok-1');
    const p2 = queue.enqueue(() => {
      throw new Error('SEND_FAILED');
    });
    const p3 = queue.enqueue(() => 'ok-3');

    await expect(p1).resolves.toBe('ok-1');
    await expect(p2).rejects.toThrow('SEND_FAILED');
    await expect(p3).resolves.toBe('ok-3');
  });

  it('rejects new tasks with OUTGOING_QUEUE_FULL when maxQueueSize is reached', async () => {
    let releaseFirst!: () => void;
    const queue = new OutgoingQueue({
      minDelayMs: 0,
      maxDelayMs: 0,
      maxQueueSize: 1,
      sleep: async () => {},
    });

    const p1 = queue.enqueue(
      () =>
        new Promise<string>((resolve) => {
          releaseFirst = () => resolve('first');
        }),
    );
    const p2 = queue.enqueue(() => 'second');
    await expect(queue.enqueue(() => 'third')).rejects.toThrow('OUTGOING_QUEUE_FULL');

    releaseFirst();
    await expect(p1).resolves.toBe('first');
    await expect(p2).resolves.toBe('second');
  });
});
