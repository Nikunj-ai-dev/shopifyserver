import { NextRequest, NextResponse } from 'next/server'
import { validateShopDomain, generateState, buildAuthorizationUrl } from '@/lib/shopify-oauth'

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    const shop = searchParams.get('shop')

    if (!shop || !validateShopDomain(shop)) {
      return NextResponse.json(
        { error: 'Invalid shop domain' },
        { status: 400 }
      )
    }

    const clientId = process.env.SHOPIFY_CLIENT_ID
    const appUrl = process.env.SHOPIFY_APP_URL
    const scopes = process.env.SHOPIFY_SCOPES

    if (!clientId || !appUrl || !scopes) {
      console.error('Missing Shopify OAuth environment variables')
      return NextResponse.json(
        { error: 'Server configuration error' },
        { status: 500 }
      )
    }

    const state = generateState()
    const redirectUri = `${appUrl}/api/shopify/callback`

    const authUrl = buildAuthorizationUrl(
      shop,
      clientId,
      redirectUri,
      state,
      scopes
    )

    // Store state in httpOnly cookie
    const response = NextResponse.redirect(authUrl)
    response.cookies.set('shopify_oauth_state', state, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 10 * 60, // 10 minutes
      path: '/',
    })
    response.cookies.set('shopify_oauth_shop', shop, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 10 * 60, // 10 minutes
      path: '/',
    })

    return response
  } catch (err: any) {
    console.error('Install error:', err.message)
    return NextResponse.json(
      { error: 'Failed to initiate installation' },
      { status: 500 }
    )
  }
}
