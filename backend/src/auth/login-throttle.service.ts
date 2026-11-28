import { HttpException, HttpStatus, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { createHash } from 'crypto';
import Redis from 'ioredis';
import { delayAfter, describeWait, LoginThrottlePolicy, loginThrottlePolicy, normalizeLoginEmail } from '../domain/login-throttle';

/** Thrown while an account must wait. The filter turns `retryAfter` into a Retry-After header. */
export class TooManySignInAttempts extends HttpException {
  constructor(readonly retryAfter: number) {
    super({ message: `Too many sign-in attempts. Try again in ${describeWait(retryAfter)}.`, retryAfter }, HttpStatus.TOO_MANY_REQUESTS);
  }
}

export interface FailureResult {
  failures: number;
  /** seconds the next attempt must wait (0 = none) */
  waitSec: number;
}

/**
 * Counts wrong passwords per account in Redis and makes further tries wait (see domain/login-throttle.ts).
 *
 * Keys hold a hash of the normalised email, never the address itself. If Redis cannot be reached the check is skipped with a warning:
 * sign-in keeps working and the per-IP limit still applies.
 */
@Injectable()
export class LoginThrottleService implements OnModuleDestroy {
  private readonly log = new Logger(LoginThrottleService.name);
  private readonly policy: LoginThrottlePolicy = loginThrottlePolicy();
  private readonly redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    commandTimeout: 1000,
    connectTimeout: 2000,
  });
  private connecting: Promise<void> | null = null;

  async onModuleDestroy(): Promise<void> {
    this.redis.disconnect();
  }

  private key(email: string): string {
    return `pw:login-fail:${createHash('sha256').update(normalizeLoginEmail(email)).digest('hex')}`;
  }

  private async ready(): Promise<boolean> {
    if (this.redis.status === 'ready') return true;
    if (this.redis.status === 'wait' || this.redis.status === 'end') this.connecting ??= this.redis.connect().finally(() => (this.connecting = null));
    try {
      await this.connecting;
    } catch {
      /* reported below */
    }
    return (this.redis.status as string) === 'ready';
  }

  private async safely<T>(what: string, fn: () => Promise<T>, fallback: T): Promise<T> {
    try {
      if (!(await this.ready())) throw new Error('not connected');
      return await fn();
    } catch (e) {
      this.log.warn(`sign-in throttle ${what} skipped: ${(e as Error).message}`);
      return fallback;
    }
  }

  /** Throws TooManySignInAttempts while this account must still wait. Waiting attempts are not counted, so they cannot extend the wait. */
  async assertMayTry(email: string): Promise<void> {
    const until = await this.safely('check', async () => Number((await this.redis.hget(this.key(email), 'until')) ?? 0), 0);
    const waitMs = until - Date.now();
    if (waitMs > 0) throw new TooManySignInAttempts(Math.ceil(waitMs / 1000));
  }

  /** Records a wrong password and returns the run length and the wait now in force. */
  async recordFailure(email: string): Promise<FailureResult> {
    return this.safely(
      'record',
      async () => {
        const key = this.key(email);
        const [[, n]] = (await this.redis.multi().hincrby(key, 'n', 1).expire(key, this.policy.windowSec).exec()) as [[unknown, number]];
        const failures = Number(n);
        const waitSec = delayAfter(failures, this.policy);
        if (waitSec > 0) await this.redis.hset(key, 'until', String(Date.now() + waitSec * 1000));
        return { failures, waitSec };
      },
      { failures: 0, waitSec: 0 },
    );
  }

  /** A correct password ends the run. */
  async clear(email: string): Promise<void> {
    await this.safely('clear', async () => void (await this.redis.del(this.key(email))), undefined);
  }

  get notifyAt(): number {
    return this.policy.notifyAt;
  }
}
