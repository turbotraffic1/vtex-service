import {
  fleetTelemetryDispatcher,
  materializeTelemetryEvent,
  type MaterializedTelemetryEvent,
} from './dispatcher'
import {
  createFleetTelemetryExporter,
  TelemetryWarningThrottle,
  type FleetTelemetrySettings,
  type FleetTelemetryTransport,
} from './exporter'
import { incrementTelemetryDropped } from './metrics'
import {
  loadFleetTelemetrySettings,
  peekFleetTelemetrySettings,
  type AppsSettingsClient,
} from './settings'
import type { LoggerLike, SanitizedTelemetryEvent } from './types'

const MAX_PENDING_ADMISSION_INSTALLATIONS = 256
const MAX_PENDING_ADMISSION_EVENTS = 128
const MAX_PENDING_ADMISSION_BYTES = 512 * 1024
const MAX_PENDING_EVENTS_PER_INSTALLATION = 8
const MAX_WARNING_THROTTLES = 256

interface FleetAdmissionContext {
  clients?: {
    telemetryIngress?: FleetTelemetryTransport
    apps?: AppsSettingsClient
  }
  vtex: {
    account: string
    workspace: string
    logger: LoggerLike
  }
}

export interface FleetAdmissionInput {
  installation: string
  account: string
  workspace: string
  apps: AppsSettingsClient
  transport: FleetTelemetryTransport
  logger: LoggerLike
}

interface PendingAdmission {
  bytes: number
  events: MaterializedTelemetryEvent[]
  generation: number
  input: FleetAdmissionInput
}

const pendingAdmissions = new Map<string, PendingAdmission>()
const warningThrottles = new Map<string, TelemetryWarningThrottle>()
let pendingAdmissionEvents = 0
let pendingAdmissionBytes = 0
let admissionGeneration = 0

export const fleetAdmissionFromContext = (
  ctx: FleetAdmissionContext
): FleetAdmissionInput | undefined => {
  const apps = ctx.clients?.apps
  const transport = ctx.clients?.telemetryIngress

  if (!apps || !transport) {
    return undefined
  }

  const { account, logger, workspace } = ctx.vtex

  return {
    installation: `${account}\u0000${workspace}`,
    account,
    workspace,
    apps,
    transport,
    logger,
  }
}

const warningThrottleFor = (installation: string): TelemetryWarningThrottle => {
  const existing = warningThrottles.get(installation)

  if (existing) {
    warningThrottles.delete(installation)
    warningThrottles.set(installation, existing)

    return existing
  }

  while (warningThrottles.size >= MAX_WARNING_THROTTLES) {
    const oldest = warningThrottles.keys().next().value as string | undefined

    if (oldest === undefined) {
      break
    }

    warningThrottles.delete(oldest)
  }

  const throttle = new TelemetryWarningThrottle()

  warningThrottles.set(installation, throttle)

  return throttle
}

const admit = (
  input: FleetAdmissionInput,
  settings: FleetTelemetrySettings,
  events: readonly MaterializedTelemetryEvent[]
): void => {
  const exporter = createFleetTelemetryExporter(settings, input.transport, {
    logger: input.logger,
    warningThrottle: warningThrottleFor(input.installation),
  })

  if (exporter.enabled) {
    fleetTelemetryDispatcher.enqueueMaterialized(
      input.installation,
      exporter,
      events
    )
  }
}

const resolvePendingAdmission = (
  installation: string,
  pending: PendingAdmission
): void => {
  setImmediate(() => {
    loadFleetTelemetrySettings({
      account: pending.input.account,
      workspace: pending.input.workspace,
      apps: pending.input.apps,
      logger: pending.input.logger,
    })
      .then((settings) => {
        if (
          pending.generation !== admissionGeneration ||
          pendingAdmissions.get(installation) !== pending
        ) {
          return
        }

        pendingAdmissions.delete(installation)
        pendingAdmissionEvents -= pending.events.length
        pendingAdmissionBytes -= pending.bytes
        admit(pending.input, settings, pending.events)
      })
      .catch(() => {
        if (pendingAdmissions.get(installation) !== pending) {
          return
        }

        pendingAdmissions.delete(installation)
        pendingAdmissionEvents -= pending.events.length
        pendingAdmissionBytes -= pending.bytes
      })
  })
}

export const scheduleFleetAdmission = (
  input: FleetAdmissionInput,
  sourceEvents: readonly SanitizedTelemetryEvent[]
): void => {
  const events = sourceEvents.flatMap((event) => {
    const materialized = materializeTelemetryEvent(event)

    return materialized ? [materialized] : []
  })

  if (events.length === 0) {
    return
  }

  const cached = peekFleetTelemetrySettings(input.account, input.workspace)

  if (cached) {
    admit(input, cached, events)

    return
  }

  let pending = pendingAdmissions.get(input.installation)

  if (!pending) {
    if (
      pendingAdmissions.size >= MAX_PENDING_ADMISSION_INSTALLATIONS ||
      pendingAdmissionEvents >= MAX_PENDING_ADMISSION_EVENTS ||
      pendingAdmissionBytes >= MAX_PENDING_ADMISSION_BYTES
    ) {
      incrementTelemetryDropped('buffer_full')

      return
    }

    pending = {
      bytes: 0,
      events: [],
      generation: admissionGeneration,
      input,
    }
    pendingAdmissions.set(input.installation, pending)
    resolvePendingAdmission(input.installation, pending)
  }

  for (const event of events) {
    if (
      pending.events.length >= MAX_PENDING_EVENTS_PER_INSTALLATION ||
      pendingAdmissionEvents >= MAX_PENDING_ADMISSION_EVENTS ||
      pendingAdmissionBytes + event.bytes > MAX_PENDING_ADMISSION_BYTES
    ) {
      incrementTelemetryDropped('buffer_full')
      continue
    }

    pending.events.push(event)
    pending.bytes += event.bytes
    pendingAdmissionEvents++
    pendingAdmissionBytes += event.bytes
  }
}

export const clearInstallationFleetSinks = (): void => {
  admissionGeneration++
  pendingAdmissions.clear()
  warningThrottles.clear()
  pendingAdmissionEvents = 0
  pendingAdmissionBytes = 0
}

export const installationFleetSinkCount = (): number => pendingAdmissions.size
