import { MAX_TELEMETRY_PAYLOAD_BYTES } from './exporter'
import {
  newCorrelationId,
  normalizeAccount,
  normalizeAppVersion,
  normalizeCorrelationId,
  normalizeRequestId,
  normalizeSpanId,
  normalizeTraceId,
} from './context'
import { incrementTelemetryDropped } from './metrics'
import type { FleetTelemetryExporter, SanitizedTelemetryEvent } from './types'

const DEFAULT_MAX_QUEUED_EVENTS = 64
const DEFAULT_MAX_QUEUED_BYTES = 256 * 1024
const DEFAULT_MAX_CONCURRENT_EXPORTS = 4
const DEFAULT_MAX_EVENTS_PER_INSTALLATION = 8

export interface MaterializedTelemetryEvent {
  bytes: number
  event: SanitizedTelemetryEvent
}

interface InstallationLane {
  active: number
  events: MaterializedTelemetryEvent[]
  exporter: FleetTelemetryExporter
}

export interface FleetTelemetryDispatcherOptions {
  maxConcurrentExports?: number
  maxEventsPerInstallation?: number
  maxQueuedBytes?: number
  maxQueuedEvents?: number
}

/**
 * Copies only the fleet contract fields. This is a memory-safety boundary: a
 * caller cannot attach a Koa context, response body, or another object graph to
 * an event and have it retained by a background queue.
 */
export const materializeTelemetryEvent = (
  event: SanitizedTelemetryEvent
): MaterializedTelemetryEvent | undefined => {
  const traceId = normalizeTraceId(event.traceId)
  const spanId = normalizeSpanId(event.spanId)
  const parentSpanId = normalizeSpanId(event.parentSpanId)
  const requestId = normalizeRequestId(event.requestId)
  const copy: SanitizedTelemetryEvent = {
    schemaVersion: 1,
    timestamp: event.timestamp,
    event: event.event,
    account: normalizeAccount(event.account),
    workspaceClass: event.workspaceClass,
    appVersion: normalizeAppVersion(event.appVersion),
    route: event.route,
    method: event.method,
    operation: event.operation,
    dependency: event.dependency,
    outcome: event.outcome,
    status: event.status,
    statusClass: event.statusClass,
    ...(event.upstreamStatus === undefined
      ? {}
      : { upstreamStatus: event.upstreamStatus }),
    durationMs: event.durationMs,
    errorKind: event.errorKind,
    ...(event.errorFingerprint && /^[0-9a-f]{16}$/i.test(event.errorFingerprint)
      ? { errorFingerprint: event.errorFingerprint }
      : {}),
    correlationId:
      normalizeCorrelationId(event.correlationId) ?? newCorrelationId(),
    ...(traceId ? { traceId } : {}),
    ...(spanId ? { spanId } : {}),
    ...(parentSpanId ? { parentSpanId } : {}),
    ...(requestId ? { requestId } : {}),
  }

  try {
    const bytes = Buffer.byteLength(JSON.stringify(copy), 'utf8')

    if (bytes > MAX_TELEMETRY_PAYLOAD_BYTES) {
      incrementTelemetryDropped('invalid_event')

      return undefined
    }

    return { bytes, event: Object.freeze(copy) }
  } catch {
    incrementTelemetryDropped('invalid_event')

    return undefined
  }
}

/**
 * Process-local fleet dispatcher with strict count/byte limits and round-robin
 * installation lanes. Only settings-confirmed exporters may be admitted.
 */
export class FleetTelemetryDispatcher {
  private readonly lanes = new Map<string, InstallationLane>()
  private readonly laneOrder: string[] = []
  private active = 0
  private queuedEvents = 0
  private queuedEventBytes = 0
  private roundRobinIndex = 0
  private scheduled = false

  private readonly maxQueuedEvents: number
  private readonly maxConcurrentExports: number
  private readonly maxQueuedBytes: number
  private readonly maxEventsPerInstallation: number

  constructor(options: FleetTelemetryDispatcherOptions = {}) {
    this.maxQueuedEvents = options.maxQueuedEvents ?? DEFAULT_MAX_QUEUED_EVENTS
    this.maxConcurrentExports =
      options.maxConcurrentExports ?? DEFAULT_MAX_CONCURRENT_EXPORTS
    this.maxQueuedBytes = options.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES
    this.maxEventsPerInstallation =
      options.maxEventsPerInstallation ?? DEFAULT_MAX_EVENTS_PER_INSTALLATION

    if (
      !Number.isSafeInteger(this.maxQueuedEvents) ||
      this.maxQueuedEvents < 1 ||
      !Number.isSafeInteger(this.maxConcurrentExports) ||
      this.maxConcurrentExports < 1 ||
      !Number.isSafeInteger(this.maxQueuedBytes) ||
      this.maxQueuedBytes < 1 ||
      !Number.isSafeInteger(this.maxEventsPerInstallation) ||
      this.maxEventsPerInstallation < 1
    ) {
      throw new Error('Fleet telemetry dispatcher limits must be positive')
    }
  }

  public enqueue(
    installation: string,
    exporter: FleetTelemetryExporter,
    events: readonly SanitizedTelemetryEvent[]
  ): number {
    return this.enqueueMaterialized(
      installation,
      exporter,
      events.flatMap((event) => {
        const queued = materializeTelemetryEvent(event)

        return queued ? [queued] : []
      })
    )
  }

  public enqueueMaterialized(
    installation: string,
    exporter: FleetTelemetryExporter,
    events: readonly MaterializedTelemetryEvent[]
  ): number {
    if (!exporter.enabled || events.length === 0) {
      return 0
    }

    let lane = this.lanes.get(installation)

    if (!lane) {
      lane = { active: 0, events: [], exporter }
      this.lanes.set(installation, lane)
      this.laneOrder.push(installation)
    } else {
      lane.exporter = exporter
    }

    let accepted = 0

    for (const queued of events) {
      if (
        this.queuedEvents >= this.maxQueuedEvents ||
        this.queuedEventBytes + queued.bytes > this.maxQueuedBytes ||
        lane.events.length + lane.active >= this.maxEventsPerInstallation
      ) {
        incrementTelemetryDropped('buffer_full')
        continue
      }

      lane.events.push(queued)
      this.queuedEvents++
      this.queuedEventBytes += queued.bytes
      accepted++
    }

    if (lane.events.length === 0 && lane.active === 0) {
      this.removeLane(installation)
    }

    this.schedule()

    return accepted
  }

  public get queued(): number {
    return this.queuedEvents
  }

  public get queuedBytes(): number {
    return this.queuedEventBytes
  }

  public get activeExports(): number {
    return this.active
  }

  public get installationLanes(): number {
    return this.lanes.size
  }

  public get idle(): boolean {
    return this.queuedEvents === 0 && this.active === 0 && !this.scheduled
  }

  private schedule(): void {
    if (
      this.scheduled ||
      this.queuedEvents === 0 ||
      this.active >= this.maxConcurrentExports
    ) {
      return
    }

    this.scheduled = true
    setImmediate(() => {
      this.scheduled = false
      this.drain()
    })
  }

  private drain(): void {
    while (this.active < this.maxConcurrentExports && this.queuedEvents > 0) {
      const next = this.takeNext()

      if (!next) {
        return
      }

      const { installation, lane, queued } = next

      lane.active++
      this.active++

      Promise.resolve()
        .then(() => lane.exporter.export(queued.event))
        .catch(() => undefined)
        .finally(() => {
          lane.active--
          this.active--

          if (lane.events.length === 0 && lane.active === 0) {
            this.removeLane(installation)
          }

          this.schedule()
        })
    }
  }

  private takeNext():
    | {
        installation: string
        lane: InstallationLane
        queued: MaterializedTelemetryEvent
      }
    | undefined {
    const laneCount = this.laneOrder.length

    for (let checked = 0; checked < laneCount; checked++) {
      if (this.roundRobinIndex >= this.laneOrder.length) {
        this.roundRobinIndex = 0
      }

      const installation = this.laneOrder[this.roundRobinIndex]

      this.roundRobinIndex =
        this.laneOrder.length === 0
          ? 0
          : (this.roundRobinIndex + 1) % this.laneOrder.length

      const lane = this.lanes.get(installation)

      if (!lane || lane.active > 0) {
        continue
      }

      const queued = lane.events.shift()

      if (!queued) {
        continue
      }

      this.queuedEvents--
      this.queuedEventBytes -= queued.bytes

      return { installation, lane, queued }
    }

    return undefined
  }

  private removeLane(installation: string): void {
    const index = this.laneOrder.indexOf(installation)

    this.lanes.delete(installation)

    if (index < 0) {
      return
    }

    this.laneOrder.splice(index, 1)

    if (index < this.roundRobinIndex) {
      this.roundRobinIndex--
    }

    if (
      this.roundRobinIndex < 0 ||
      this.roundRobinIndex >= this.laneOrder.length
    ) {
      this.roundRobinIndex = 0
    }
  }
}

export const fleetTelemetryDispatcher = new FleetTelemetryDispatcher()
