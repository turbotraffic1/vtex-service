import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'

interface ManifestFixture {
  version: string
  builders: { node: string }
  dependencies: Record<string, string>
  policies: Array<{
    name: string
    attrs?: { host: string; path: string }
  }>
  settingsSchema: {
    properties: {
      catalogProxyJwtKeys: {
        type: string
        minItems: number
        maxItems: number
        items: { properties: Record<string, unknown> }
      }
      fleetTelemetryEnabled: { default: boolean }
      fleetTelemetryCredential: { format: string }
    }
  }
}

interface NodePackageFixture {
  devDependencies: Record<string, string>
}

interface ServiceFixture {
  routes: Record<
    string,
    {
      path: string
      public: boolean
      rateLimitPerReplica?: { perMinute: number; concurrent: number }
    }
  >
}

const readJson = async <T>(relativePath: string): Promise<T> =>
  JSON.parse(await readFile(new URL(relativePath, import.meta.url), 'utf8'))

describe('catalog proxy deployment configuration', () => {
  it('uses the supported Node 20 builder and locked modern toolchain', async () => {
    const [manifest, nodePackage] = await Promise.all([
      readJson<ManifestFixture>('../../../manifest.json'),
      readJson<NodePackageFixture>('../../package.json'),
    ])

    assert.equal(manifest.version, '6.6.0')
    assert.equal(manifest.builders.node, '7.x')
    assert.equal(nodePackage.devDependencies.typescript, '5.5.3')
    assert.match(nodePackage.devDependencies['@types/node'], /^20\./)
    assert.match(nodePackage.devDependencies['@vtex/api'], /^7\./)
  })

  it('declares only the required catalog, Messages, and outbound policies', async () => {
    const manifest = await readJson<ManifestFixture>('../../../manifest.json')
    const policyNames = manifest.policies.map((policy) => policy.name)

    for (const requiredPolicy of [
      'ProdutoForm.aspx',
      'Produto.aspx',
      'Sku.aspx',
      'CategoriaForm.aspx',
      'vtex.messages:graphql-translate-messages',
    ]) {
      assert.ok(policyNames.includes(requiredPolicy), requiredPolicy)
    }

    assert.equal(manifest.dependencies['vtex.messages'], '1.x')
    assert.deepEqual(
      manifest.policies
        .filter((policy) => policy.name === 'outbound-access')
        .map((policy) => policy.attrs),
      [
        { host: 'api.turbotraffic.com', path: '/consult/*' },
        {
          host: 'api.turbotraffic.com',
          path: '/telemetry/v1/vtex/events',
        },
        {
          host: 'portal.vtexcommercestable.com.br',
          path: '/api/catalog_system/pvt/products/GetProductAndSkuIds',
        },
        {
          host: 'portal.vtexcommercestable.com.br',
          path: '/api/catalog_system/pvt/products/productget/*',
        },
        {
          host: 'portal.vtexcommercestable.com.br',
          path: '/api/catalog_system/pvt/sku/stockkeepingunitbyid/*',
        },
        {
          host: 'portal.vtexcommercestable.com.br',
          path: '/api/catalog_system/pub/products/offers/*',
        },
        {
          host: 'portal.vtexcommercestable.com.br',
          path: '/api/catalog/pvt/product/*/language',
        },
        {
          host: 'portal.vtexcommercestable.com.br',
          path: '/api/catalog/pvt/stockkeepingunit/*/language',
        },
      ]
    )
  })

  it('configures public verification keys without any private-key field', async () => {
    const manifest = await readJson<ManifestFixture>('../../../manifest.json')
    const settings = manifest.settingsSchema.properties
    const keyring = settings.catalogProxyJwtKeys

    assert.equal(keyring.type, 'array')
    assert.equal(keyring.minItems, 1)
    assert.equal(keyring.maxItems, 4)
    assert.deepEqual(
      Object.keys(keyring.items.properties).sort((left, right) =>
        left.localeCompare(right)
      ),
      ['kid', 'publicKeyPem']
    )
    assert.equal(settings.fleetTelemetryEnabled.default, false)
    assert.equal(settings.fleetTelemetryCredential.format, 'password')
  })

  it('exposes exactly eight guarded proxy operations with specific routes first', async () => {
    const service = await readJson<ServiceFixture>('../../service.json')
    const expectedPaths = {
      catalogProducts: '/_v/turbotraffic/catalog/products',
      catalogProductOffers:
        '/_v/turbotraffic/catalog/products/:productId/offers',
      catalogSku: '/_v/turbotraffic/catalog/skus/:skuId',
      catalogProduct: '/_v/turbotraffic/catalog/products/:productId',
      catalogProductTranslations:
        '/_v/turbotraffic/catalog/translations/products/:productId',
      catalogSkuTranslations:
        '/_v/turbotraffic/catalog/translations/skus/:skuId',
      catalogMessageLanguages:
        '/_v/turbotraffic/catalog/translations/messages/languages',
      catalogMessageTranslate:
        '/_v/turbotraffic/catalog/translations/messages/translate',
    }

    const proxyRouteNames = Object.keys(service.routes).filter((name) =>
      name.startsWith('catalog')
    )

    assert.deepEqual(proxyRouteNames, Object.keys(expectedPaths))

    for (const [name, path] of Object.entries(expectedPaths)) {
      assert.deepEqual(service.routes[name], {
        path,
        public: true,
      })
    }
  })
})
