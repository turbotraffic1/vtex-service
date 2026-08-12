import type { InstanceOptions } from '@vtex/api'

type InstanceOptionsWithTracingOverride = InstanceOptions & {
  tracer: { readonly isTraceSampled: false }
}

const DISABLED_AUTOMATIC_TRACER = Object.freeze({
  isTraceSampled: false as const,
})

/**
 * @vtex/api's sampled HTTP-client error reporter serializes Axios request and
 * response details. Disable it for customer-data calls; the route layer emits
 * its own fixed-field dependency observations.
 *
 * `tracer` is a supported HttpClient runtime option inherited from IOContext,
 * but it is intentionally absent from the public InstanceOptions type. The
 * intersection keeps the override explicit without weakening other options.
 */
export const withoutAutomaticClientTracing = (
  options: InstanceOptions
): InstanceOptions => {
  const runtimeOptions: InstanceOptionsWithTracingOverride = {
    ...options,
    tracer: DISABLED_AUTOMATIC_TRACER,
  }

  return runtimeOptions
}
