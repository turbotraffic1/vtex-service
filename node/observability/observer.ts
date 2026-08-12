import type {
  DependencyObservation,
  FleetTelemetryExporter,
  ObservationContext,
  RequestObservation,
} from './types'
import { workspaceClass, statusClass } from './context'
import { emitDependencyMetric, emitRequestMetric } from './metrics'
import { logObservation } from './logger'

export interface ObservationHandle {
  finish(observation: RequestObservation): Promise<void>
}

export interface DependencyObservationHandle {
  finish(observation: DependencyObservation): Promise<void>
}

const elapsedMilliseconds = (start: bigint): number =>
  Number(process.hrtime.bigint() - start) / 1_000_000

const exportFailOpen = (
  exporter: FleetTelemetryExporter | undefined,
  event: Parameters<FleetTelemetryExporter['export']>[0]
): void => {
  if (!exporter?.enabled) {
    return
  }

  try {
    exporter.export(event).catch(() => undefined)
  } catch {
    // Runtime implementations may throw before returning their Promise.
  }
}

export const beginObservation = (
  context: ObservationContext,
  exporter?: FleetTelemetryExporter
): ObservationHandle => {
  const start = process.hrtime.bigint()
  let finished = false

  return {
    async finish(observation) {
      if (finished) {
        return
      }

      finished = true
      const durationMs = elapsedMilliseconds(start)
      const commonMetric = {
        route: observation.route,
        operation: observation.operation,
        outcome: observation.outcome,
        statusClass: statusClass(observation.status),
        errorKind: observation.errorKind ?? 'none',
        appVersion: context.appVersion,
        durationMs,
      }

      emitRequestMetric(commonMetric)

      const event = logObservation({
        context: {
          ...context,
          workspaceClass: workspaceClass(context.workspace, context.production),
        },
        observation,
        durationMs,
        event: 'request.completed',
      })

      // External fleet export is optional and never awaited by the response path.
      exportFailOpen(exporter, event)
    },
  }
}

export const beginDependencyObservation = (
  context: ObservationContext,
  exporter?: FleetTelemetryExporter
): DependencyObservationHandle => {
  const start = process.hrtime.bigint()
  let finished = false

  return {
    async finish(observation) {
      if (finished) {
        return
      }

      finished = true
      const durationMs = elapsedMilliseconds(start)

      emitDependencyMetric({
        route: observation.route,
        operation: observation.operation,
        dependency: observation.dependency,
        outcome: observation.outcome,
        statusClass: statusClass(observation.status),
        errorKind: observation.errorKind ?? 'none',
        appVersion: context.appVersion,
        durationMs,
      })

      const event = logObservation({
        context: {
          ...context,
          workspaceClass: workspaceClass(context.workspace, context.production),
        },
        observation,
        durationMs,
        event: 'dependency.completed',
      })

      exportFailOpen(exporter, event)
    },
  }
}
