import { randomBytes, createHmac, timingSafeEqual } from 'crypto'

const SHOPIFY_AUTH_URL = 'https://{shop}/admin/oauth/authorize'
const SHOPIFY_TOKEN_URL = 'https://{shop}/admin/oauth/access_token'

export function validateShopDomain(shop: string): boolean {
  const shopRegex = /^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?\.myshopify\.com$/
  return shopRegex.test(shop)
}

export function generateState(): string {
  return randomBytes(32).toString('hex')
}

export function buildAuthorizationUrl(
  shop: string,
  clientId: string,
  redirectUri: string,
  state: string,
  scopes: string
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    scope: scopes,
    redirect_uri: redirectUri,
    state,
    'grant_options[]': 'per-user-approvals',
  })

  return `https://${shop}/admin/oauth/authorize?${params.toString()}`
}

export function validateHmac(
  query: Record<string, string>,
  clientSecret: string
): boolean {
  const hmac = query.hmac
  if (!hmac) return false

  const queryWithoutHmac = { ...query }
  delete queryWithoutHmac.hmac

  const message = Object.entries(queryWithoutHmac)
    .sort()
    .map(([k, v]) => `${k}=${v}`)
    .join('&')

  const hash = createHmac('sha256', clientSecret).update(message).digest('hex')

  try {
    return timingSafeEqual(Buffer.from(hmac), Buffer.from(hash))
  } catch {
    return false
  }
}

export async function exchangeCodeForToken(
  shop: string,
  code: string,
  clientId: string,
  clientSecret: string
): Promise<{
  access_token: string
  scope: string
  expires_in?: number
} | null> {
  try {
    const response = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
      }),
    })

    if (!response.ok) {
      const error = await response.text()
      console.error(`Token exchange failed: ${error}`)
      return null
    }

    const data = (await response.json()) as {
      access_token: string
      scope: string
      expires_in?: number
    }
    return data
  } catch (err: any) {
    console.error('Token exchange error:', err.message)
    return null
  }
}
