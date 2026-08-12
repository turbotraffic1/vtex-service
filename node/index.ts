import type { ClientsConfig, ServiceContext, RecorderState } from '@vtex/api'
import { method, Service } from '@vtex/api'

import { Clients } from './clients'
import type { CatalogProxyRequestState } from './contracts/catalogProxy'
import {
  keywordValidate,
  keywordGetter,
  xmlGetter,
  xmlValidate,
  versionGetter,
  sitemapGetter,
} from './middlewares'
import { catalogProxyServiceRoutes } from './middlewares/proxy'
import { observeVtexRoute } from './observability'

const LEGACY_CLIENT_TIMEOUT_MS = 15_000

const clients: ClientsConfig<Clients> = {
  implementation: Clients,
  options: {
    default: {
      retries: 2,
      timeout: LEGACY_CLIENT_TIMEOUT_MS,
    },
    apps: {
      retries: 1,
      timeout: 3_000,
    },
  },
}

declare global {
  type Context = ServiceContext<Clients, State>
  interface State extends RecorderState {
    catalogProxy?: CatalogProxyRequestState
  }
}

export default new Service({
  clients,
  routes: {
    versionFetcher: method({
      GET: [
        observeVtexRoute({
          route: 'legacy.version',
          operation: 'version.get',
        }),
        versionGetter,
      ],
    }),
    keywordFetcher: method({
      GET: [
        observeVtexRoute({
          route: 'legacy.keyword',
          operation: 'keyword.get',
        }),
        keywordValidate,
        keywordGetter,
      ],
    }),
    sitemapFetcher: method({
      GET: [
        observeVtexRoute({
          route: 'legacy.sitemap',
          operation: 'sitemap.get',
        }),
        sitemapGetter,
      ],
    }),
    xmlFetcher: method({
      GET: [
        observeVtexRoute({
          route: 'legacy.xml',
          operation: 'xml.get',
        }),
        xmlValidate,
        xmlGetter,
      ],
    }),
    ...catalogProxyServiceRoutes,
  },
})
