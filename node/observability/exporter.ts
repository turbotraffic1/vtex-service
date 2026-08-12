import type {
  FleetTelemetryEvent,
  FleetTelemetryExporter,
  LoggerLike,
} from './types'
import { incrementTelemetryDropped } from './metrics'
import {
  MAX_TELEMETRY_PAYLOAD_BYTES,
  projectFleetTelemetryEvent,
} from './telemetryEvent'

export const TELEMETRY_CONTRACT_VERSION = '2026-08-12'
export const TELEMETRY_TIMEOUT_MS = 750

export interface FleetTelemetryTransport {
  send(
    payload: FleetTelemetryEvent,
    headers: Record<string, string>
  ): Promise<void>
}

export interface FleetTelemetryExporterOptions {
  enabled: boolean
  credential?: string
  transport?: FleetTelemetryTransport
  logger: LoggerLike
  warningThrottle?: TelemetryWarningThrottle
}

export interface FleetTelemetrySettings {
  enabled?: boolean
  bearerCredential?: string
}

export interface FleetTelemetryExporterDependencies {
  logger: LoggerLike
  warningThrottle?: TelemetryWarningThrottle
}

const VALID_CREDENTIAL = /^[\x21-\x7e]{32,2048}$/

const WARNING_INTERVAL_MS = 60_000

/** Shared per-installation limiter; exporter recreation must not reset it. */
export class TelemetryWarningThrottle {
  private lastWarningAt = 0

  public allow(now = Date.now()): boolean {
    if (now - this.lastWarningAt < WARNING_INTERVAL_MS) {
      return false
    }

    this.lastWarningAt = now

    return true
  }
}

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<T> => {
  let timeout: ReturnType<typeof setTimeout> | undefined

  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error('telemetry export timeout')),
          timeoutMs
        )
      }),
    ])
  } finally {
    if (timeout) {
      clearTimeout(timeout)
    }
  }
}

export class FailOpenFleetTelemetryExporter implements FleetTelemetryExporter {
  public readonly enabled: boolean

  private readonly transport?: FleetTelemetryTransport
  private readonly logger: LoggerLike
  private readonly credential?: string
  private readonly warningThrottle: TelemetryWarningThrottle

  constructor(options: FleetTelemetryExporterOptions) {
    this.enabled =
      options.enabled &&
      Boolean(options.transport) &&
      Boolean(options.credential && VALID_CREDENTIAL.test(options.credential))
    this.transport = options.transport
    this.logger = options.logger
    this.credential = options.credential
    this.warningThrottle =
      options.warningThrottle ?? new TelemetryWarningThrottle()
  }

  public async export(event: FleetTelemetryEvent): Promise<boolean> {
    if (!this.enabled || !this.transport || !this.credential) {
      return false
    }

    let payload: FleetTelemetryEvent

    try {
      payload = projectFleetTelemetryEvent(event)
      const serialized = JSON.stringify(payload)

      if (Buffer.byteLength(serialized, 'utf8') > MAX_TELEMETRY_PAYLOAD_BYTES) {
        incrementTelemetryDropped('invalid_event')
        this.warnRateLimited('invalid_event')

        return false
      }
    } catch {
      incrementTelemetryDropped('invalid_event')
      this.warnRateLimited('invalid_event')

      return false
    }

    try {
      await withTimeout(
        this.transport.send(payload, {
          Authorization: `Bearer ${this.credential}`,
          'Content-Type': 'application/json',
          'X-TurboTraffic-Telemetry-Contract': TELEMETRY_CONTRACT_VERSION,
        }),
        TELEMETRY_TIMEOUT_MS
      )

      return true
    } catch (error) {
      incrementTelemetryDropped(
        error instanceof Error && error.message === 'telemetry export timeout'
          ? 'timeout'
          : 'transport'
      )
      this.warnRateLimited('transport')

      return false
    }
  }

  private warnRateLimited(reason: string): void {
    if (!this.warningThrottle.allow()) {
      return
    }

    try {
      this.logger.warn({
        event: 'observability.telemetry_dropped',
        reason,
      })
    } catch {
      // Logging must not turn an exporter failure into a route failure.
    }
  }
}

export const createFleetTelemetryExporter = (
  settings: FleetTelemetrySettings | undefined,
  transport: FleetTelemetryTransport | undefined,
  dependencies: FleetTelemetryExporterDependencies
): FleetTelemetryExporter =>
  new FailOpenFleetTelemetryExporter({
    enabled: settings?.enabled === true,
    credential: settings?.bearerCredential,
    transport,
    logger: dependencies.logger,
    warningThrottle: dependencies.warningThrottle,
  })

export class NoopFleetTelemetryExporter implements FleetTelemetryExporter {
  public readonly enabled = false

  public async export(_event: FleetTelemetryEvent): Promise<boolean> {
    return false
  }
}
