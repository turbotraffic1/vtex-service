import type { InstanceOptions } from '@vtex/api'

type InstanceOptionsWithTracingOverride = InstanceOptions & {
  tracer: { readonly isTraceSampled: false }
}

const DISABLED_AUTOMATIC_TRACER = Object.freeze({
  isTraceSampled: false as const,
})

/**
 * @vtex/api's sampled HTTP-client error reporter serializes Axios request and
 * response details. Catalog paths, Messages variables, and legacy keywords are
 * customer data, so those automatic spans are disabled for these clients. The
 * route layer emits its own bounded, sanitized dependency observations.
 *
 * `tracer` is a supported HttpClient runtime option inherited from IOContext,
 * but it is intentionally absent from the public InstanceOptions type. The
 * intersection keeps the override explicit without weakening other options.
 */
export const withSanitizedClientTelemetry = (
  options: InstanceOptions
): InstanceOptions => {
  const runtimeOptions: InstanceOptionsWithTracingOverride = {
    ...options,
    tracer: DISABLED_AUTOMATIC_TRACER,
  }

  return runtimeOptions
}
