import type { IOContext, InstanceOptions } from '@vtex/api'
import { ExternalClient } from '@vtex/api'

import type {
  FleetTelemetryTransport,
  SanitizedTelemetryEvent,
} from '../observability'
import { withSanitizedClientTelemetry } from './sanitizedClientOptions'

const TELEMETRY_INGRESS_URL = 'https://api.turbotraffic.com/'
const TELEMETRY_INGRESS_PATH = 'telemetry/v1/vtex/events'
const TELEMETRY_TIMEOUT_MS = 750
const TELEMETRY_MAX_RESPONSE_BYTES = 64 * 1024

/**
 * Transport for the optional fleet telemetry path. Authentication is injected
 * through a per-export header; this class never reads proxy tokens or manually
 * injects a VTEX auth token. Like every VTEX ExternalClient, the framework adds
 * Proxy-Authorization for its outbound router. Verify in a development
 * workspace that the router consumes that internal header before ingress.
 */
export default class TelemetryIngressClient
  extends ExternalClient
  implements FleetTelemetryTransport
{
  constructor(context: IOContext, options?: InstanceOptions) {
    super(
      TELEMETRY_INGRESS_URL,
      context,
      withSanitizedClientTelemetry({
        ...options,
        memoizable: false,
        retries: 0,
        timeout: TELEMETRY_TIMEOUT_MS,
      })
    )
  }

  public async send(
    payload: SanitizedTelemetryEvent,
    headers: Record<string, string>
  ): Promise<void> {
    await this.http.post(TELEMETRY_INGRESS_PATH, payload, {
      headers,
      maxContentLength: TELEMETRY_MAX_RESPONSE_BYTES,
      metric: 'telemetry-ingress-export',
      retries: 0,
      timeout: TELEMETRY_TIMEOUT_MS,
    })
  }
}
