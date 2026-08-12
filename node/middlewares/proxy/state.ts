import type { CatalogProxyRequestState } from '../../contracts/catalogProxy'

export const getCatalogProxyState = (
  ctx: Context
): CatalogProxyRequestState => {
  const state = ctx.state.catalogProxy

  if (!state) {
    throw new Error('Catalog proxy request state was not initialized')
  }

  return state
}
