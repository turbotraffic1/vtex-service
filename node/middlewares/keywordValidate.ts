const casaFerreteraLegacyKeywords = new Set([
  'lijadoras-black--decker',
  'lijadoras-orbitales-black--decker',
  'taladro-percutor-black--decker-550-w-12-pulg-13-mm',
  'taladros-inalambricos-black--decker-20v',
])

export async function keywordValidate(
  ctx: Context,
  next: () => Promise<unknown>
) {
  const {
    vtex: {
      account,
      route: { params },
    },
    response,
    header,
  } = ctx

  const { keyword } = params

  if (!keyword || keyword === 's') {
    response.status = 301
    response.set('Location', `https://${header['x-forwarded-host']}`)
    ctx.body = ''

    return
  }

  if (typeof keyword !== 'string') {
    response.status = 301
    response.set('Location', `https://${header['x-forwarded-host']}`)
    ctx.body = ''

    return
  }

  const regex = /^[a-zA-Z0-9]+(-[a-zA-Z0-9]+)*$/
  const validKeyword =
    regex.test(keyword) ||
    (account === 'casaferretera' && casaFerreteraLegacyKeywords.has(keyword))

  if (!validKeyword) {
    response.status = 301
    response.set('Location', `https://${header['x-forwarded-host']}`)
    ctx.body = ''

    return
  }

  await next()
}
