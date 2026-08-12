import {
  readBearerToken,
  verifyCatalogProxyJwt,
} from '../../auth/catalogProxyJwt'
import { loadTrustedProxyKeys } from '../../auth/proxyKeyring'
import type { CatalogProxyScope } from '../../contracts/catalogProxy'
import { getCatalogProxyState } from './state'

export type ProxyKeyProvider = (
  ctx: Context
) => Promise<Awaited<ReturnType<typeof loadTrustedProxyKeys>>>

export const authenticateCatalogProxy = (
  requiredScope: CatalogProxyScope,
  keyProvider: ProxyKeyProvider = loadTrustedProxyKeys
) =>
  async function authenticateCatalogProxyMiddleware(
    ctx: Context,
    next: () => Promise<unknown>
  ): Promise<void> {
    const token = readBearerToken(ctx.get('authorization'))
    const keys = await keyProvider(ctx)
    const claims = verifyCatalogProxyJwt(token, {
      account: ctx.vtex.account,
      requiredScope,
      keys,
    })

    getCatalogProxyState(ctx).claims = claims
    await next()
  }
