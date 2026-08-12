/* eslint-disable jest/expect-expect */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('legacy public route paths and precedence remain unchanged', async () => {
  const serviceUrl = new URL('../../service.json', import.meta.url)
  const service = JSON.parse(await readFile(serviceUrl, 'utf8'))
  const legacyRoutes = Object.fromEntries(
    ['versionFetcher', 'keywordFetcher', 'xmlFetcher', 'sitemapFetcher'].map(
      (routeName) => [routeName, service.routes[routeName]]
    )
  )

  const legacyRouteOrder = Object.keys(service.routes).filter((routeName) =>
    Object.hasOwn(legacyRoutes, routeName)
  )

  assert.deepEqual(legacyRouteOrder, [
    'versionFetcher',
    'keywordFetcher',
    'xmlFetcher',
    'sitemapFetcher',
  ])

  assert.deepEqual(legacyRoutes, {
    versionFetcher: {
      path: '/t/version',
      public: true,
    },
    keywordFetcher: {
      path: '/t/:keyword',
      public: true,
    },
    xmlFetcher: {
      path: '/t/xmls/:index',
      public: true,
    },
    sitemapFetcher: {
      path: '/t/sitemap',
      public: true,
    },
  })
})

test('legacy clients retain their upstream operation and metric names', async () => {
  const clientFiles = [
    [
      '../../clients/keywordFetcher.ts',
      'consult/html?keyword=',
      "metric: 'keyword-get'",
    ],
    ['../../clients/xmlFetcher.ts', 'consult/xmls?brand=', "metric: 'xml-get'"],
    [
      '../../clients/sitemapFetcher.ts',
      'consult/sitemap/html?brand=',
      "metric: 'sitemap-get'",
    ],
  ] as const

  const clients = await Promise.all(
    clientFiles.map(async ([path, upstreamPath, metric]) => ({
      metric,
      source: await readFile(new URL(path, import.meta.url), 'utf8'),
      upstreamPath,
    }))
  )

  for (const { metric, source, upstreamPath } of clients) {
    assert.match(source, new RegExp(escapeRegExp(upstreamPath)))
    assert.match(source, new RegExp(escapeRegExp(metric)))
  }
})

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
