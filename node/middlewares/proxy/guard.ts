import type { CatalogProxyOperation } from '../../contracts/catalogProxy'
import { CATALOG_PROXY_ROUTE_BY_OPERATION } from '../../contracts/catalogProxy'
import { CatalogProxyError } from '../../contracts/proxyError'
import { setInflightMetric } from '../../observability'

const DEFAULT_REQUESTS_PER_MINUTE = 120
const DEFAULT_MAX_CONCURRENT = 2
const DEFAULT_MAX_TRACKED_ACCOUNTS = 1_024
const DEFAULT_MAX_TRACKED_STATES = 4_096
const STATE_IDLE_TTL_MS = 5 * 60 * 1000

interface GuardState {
  inflight: number
  lastSeenAt: number
  lastRefillAt: number
  tokens: number
}

interface AccountConcurrency {
  inflight: number
  lastSeenAt: number
}

export interface GuardPermit {
  inflight: number
  release: () => number
}

interface GuardOptions {
  requestsPerMinute?: number
  maxConcurrent?: number
  maxTrackedAccounts?: number
  maxTrackedStates?: number
  now?: () => number
}

export class CatalogProxyGuard {
  private readonly states = new Map<string, GuardState>()
  private readonly concurrency = new Map<string, AccountConcurrency>()
  private readonly requestsPerMinute: number
  private readonly maxConcurrent: number
  private readonly maxTrackedAccounts: number
  private readonly maxTrackedStates: number
  private readonly now: () => number
  private acquisitions = 0

  constructor(options: GuardOptions = {}) {
    this.requestsPerMinute =
      options.requestsPerMinute ?? DEFAULT_REQUESTS_PER_MINUTE
    this.maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT
    this.maxTrackedAccounts =
      options.maxTrackedAccounts ?? DEFAULT_MAX_TRACKED_ACCOUNTS
    this.maxTrackedStates =
      options.maxTrackedStates ?? DEFAULT_MAX_TRACKED_STATES
    this.now = options.now ?? Date.now

    if (
      !Number.isSafeInteger(this.requestsPerMinute) ||
      this.requestsPerMinute <= 0 ||
      !Number.isSafeInteger(this.maxConcurrent) ||
      this.maxConcurrent <= 0 ||
      !Number.isSafeInteger(this.maxTrackedAccounts) ||
      this.maxTrackedAccounts <= 0 ||
      !Number.isSafeInteger(this.maxTrackedStates) ||
      this.maxTrackedStates <= 0
    ) {
      throw new Error('Catalog proxy guard limits must be positive integers')
    }
  }

  public acquire(
    account: string,
    operation: CatalogProxyOperation
  ): GuardPermit {
    const now = this.now()
    const key = `${account}\u0000${operation}`
    const existingState = this.states.get(key)
    const existingAccountConcurrency = this.concurrency.get(account)

    this.ensureCapacity(
      existingAccountConcurrency === undefined,
      existingState === undefined,
      now
    )

    const state = existingState ?? {
      inflight: 0,
      lastSeenAt: now,
      lastRefillAt: now,
      tokens: this.requestsPerMinute,
    }

    const accountConcurrency = existingAccountConcurrency ?? {
      inflight: 0,
      lastSeenAt: now,
    }

    this.refill(state, now)
    state.lastSeenAt = now
    this.states.set(key, state)
    accountConcurrency.lastSeenAt = now
    this.concurrency.set(account, accountConcurrency)

    if (accountConcurrency.inflight >= this.maxConcurrent) {
      throw new CatalogProxyError(429, 'local_concurrency_limited', {
        message: 'Too many catalog operations are already in progress.',
        retryAfter: '1',
      })
    }

    if (state.tokens < 1) {
      const refillPerMs = this.requestsPerMinute / 60_000
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((1 - state.tokens) / refillPerMs / 1000)
      )

      throw new CatalogProxyError(429, 'local_rate_limited', {
        message: 'The local catalog proxy rate limit was reached.',
        retryAfter: String(retryAfterSeconds),
      })
    }

    state.tokens -= 1
    state.inflight += 1
    accountConcurrency.inflight += 1
    this.acquisitions += 1

    if (this.acquisitions % 256 === 0) {
      this.prune(now)
    }

    let released = false

    return {
      inflight: state.inflight,
      release: () => {
        if (released) return state.inflight

        released = true
        state.inflight = Math.max(0, state.inflight - 1)
        accountConcurrency.inflight = Math.max(
          0,
          accountConcurrency.inflight - 1
        )
        const releasedAt = this.now()

        state.lastSeenAt = releasedAt
        accountConcurrency.lastSeenAt = releasedAt

        return state.inflight
      },
    }
  }

  private refill(state: GuardState, now: number): void {
    const elapsed = Math.max(0, now - state.lastRefillAt)
    const refillPerMs = this.requestsPerMinute / 60_000

    state.tokens = Math.min(
      this.requestsPerMinute,
      state.tokens + elapsed * refillPerMs
    )
    state.lastRefillAt = now
  }

  private ensureCapacity(
    needsAccount: boolean,
    needsState: boolean,
    now: number
  ): void {
    if (!needsAccount && !needsState) {
      return
    }

    this.prune(now)

    if (needsAccount && this.concurrency.size >= this.maxTrackedAccounts) {
      const evictedAccount = this.oldestIdleAccount()

      if (evictedAccount === undefined) {
        throw this.capacityError()
      }

      this.evictAccount(evictedAccount)
    }

    if (needsState && this.states.size >= this.maxTrackedStates) {
      const evictedState = this.oldestIdleState()

      if (evictedState === undefined) {
        throw this.capacityError()
      }

      this.states.delete(evictedState)
    }

    if (
      (needsAccount && this.concurrency.size >= this.maxTrackedAccounts) ||
      (needsState && this.states.size >= this.maxTrackedStates)
    ) {
      throw this.capacityError()
    }
  }

  private oldestIdleAccount(): string | undefined {
    let oldest: [string, number] | undefined

    for (const [account, state] of this.concurrency) {
      if (
        state.inflight === 0 &&
        (oldest === undefined || state.lastSeenAt < oldest[1])
      ) {
        oldest = [account, state.lastSeenAt]
      }
    }

    return oldest?.[0]
  }

  private oldestIdleState(): string | undefined {
    let oldest: [string, number] | undefined

    for (const [key, state] of this.states) {
      if (
        state.inflight === 0 &&
        (oldest === undefined || state.lastSeenAt < oldest[1])
      ) {
        oldest = [key, state.lastSeenAt]
      }
    }

    return oldest?.[0]
  }

  private evictAccount(account: string): void {
    this.concurrency.delete(account)

    const prefix = `${account}\u0000`

    for (const key of this.states.keys()) {
      if (key.startsWith(prefix)) {
        this.states.delete(key)
      }
    }
  }

  private capacityError(): CatalogProxyError {
    return new CatalogProxyError(429, 'local_capacity_limited', {
      message: 'The local catalog proxy capacity limit was reached.',
      retryAfter: '1',
    })
  }

  private prune(now: number): void {
    for (const [key, state] of this.states) {
      if (state.inflight === 0 && now - state.lastSeenAt > STATE_IDLE_TTL_MS) {
        this.states.delete(key)
      }
    }

    for (const [account, state] of this.concurrency) {
      if (state.inflight === 0 && now - state.lastSeenAt > STATE_IDLE_TTL_MS) {
        this.concurrency.delete(account)
      }
    }
  }
}

const defaultGuard = new CatalogProxyGuard()

export const guardCatalogProxy = (
  operation: CatalogProxyOperation,
  guard: CatalogProxyGuard = defaultGuard
) =>
  async function guardCatalogProxyMiddleware(
    ctx: Context,
    next: () => Promise<unknown>
  ): Promise<void> {
    const permit = guard.acquire(ctx.vtex.account, operation)
    const route = CATALOG_PROXY_ROUTE_BY_OPERATION[operation]
    const dependency = operation.startsWith('translations.messages')
      ? 'messages'
      : 'catalog'

    setInflightMetric(route, dependency, permit.inflight)

    try {
      await next()
    } finally {
      setInflightMetric(route, dependency, permit.release())
    }
  }
