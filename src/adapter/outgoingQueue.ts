import PQueue from 'p-queue';

export const DEFAULT_MIN_DELAY_MS = 450;
export const DEFAULT_MAX_DELAY_MS = 850;
export const DEFAULT_MAX_QUEUE_SIZE = 200;

export interface OutgoingQueueOptions {
  minDelayMs?: number;
  maxDelayMs?: number;
  maxQueueSize?: number;
  rng?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Serialized outgoing message queue (concurrency: 1) with randomized anti-ban jitter.
 */
export class OutgoingQueue {
  private readonly queue: PQueue;
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly maxQueueSize: number;
  private readonly rng: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private hasDispatched = false;

  constructor(options: OutgoingQueueOptions = {}) {
    const minDelayMs =
      options.minDelayMs ?? (Number(process.env.QUEUE_MIN_DELAY_MS) || DEFAULT_MIN_DELAY_MS);
    const maxDelayMs =
      options.maxDelayMs ?? (Number(process.env.QUEUE_MAX_DELAY_MS) || DEFAULT_MAX_DELAY_MS);

    if (minDelayMs < 0 || maxDelayMs < minDelayMs) {
      throw new Error(
        `Invalid OutgoingQueue delay range: min=${minDelayMs}, max=${maxDelayMs}`,
      );
    }

    this.minDelayMs = minDelayMs;
    this.maxDelayMs = maxDelayMs;
    this.maxQueueSize = options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE;
    this.rng = options.rng ?? Math.random;
    this.sleepFn = options.sleep ?? defaultSleep;
    this.queue = new PQueue({ concurrency: 1 });
  }

  computeJitterMs(): number {
    return (
      this.minDelayMs +
      Math.floor(this.rng() * (this.maxDelayMs - this.minDelayMs + 1))
    );
  }

  /**
   * Enqueues an outgoing send operation to execute sequentially with jitter between messages.
   */
  enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    if (this.queue.size >= this.maxQueueSize) {
      return Promise.reject(new Error('OUTGOING_QUEUE_FULL'));
    }
    return this.queue.add(async () => {
      if (this.hasDispatched) {
        const delayMs = this.computeJitterMs();
        if (delayMs > 0) {
          await this.sleepFn(delayMs);
        }
      }

      try {
        return await task();
      } finally {
        this.hasDispatched = true;
      }
    }) as Promise<T>;
  }

  get size(): number {
    return this.queue.size;
  }

  get pending(): number {
    return this.queue.pending;
  }

  onIdle(): Promise<void> {
    return this.queue.onIdle();
  }

  clear(): void {
    this.queue.clear();
  }
}
