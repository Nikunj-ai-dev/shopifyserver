import { NextRequest, NextResponse } from 'next/server'
import { validateShopDomain, validateHmac, exchangeCodeForToken } from '@/lib/shopify-oauth'
import { supabase } from '@/lib/supabase'

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    
    const code = searchParams.get('code')
    const hmac = searchParams.get('hmac')
    const shop = searchParams.get('shop')
    const state = searchParams.get('state')
    const timestamp = searchParams.get('timestamp')

    // Validate required parameters
    if (!code || !hmac || !shop || !state || !timestamp) {
      return NextResponse.json(
        { error: 'Missing required OAuth parameters' },
        { status: 400 }
      )
    }

    if (!validateShopDomain(shop)) {
      return NextResponse.json(
        { error: 'Invalid shop domain' },
        { status: 400 }
      )
    }

    // Validate HMAC
    const clientSecret = process.env.SHOPIFY_CLIENT_SECRET
    if (!clientSecret) {
      console.error('SHOPIFY_CLIENT_SECRET not configured')
      return NextResponse.json(
        { error: 'Server configuration error' },
        { status: 500 }
      )
    }

    const queryParams: Record<string, string> = {
      code,
      hmac,
      shop,
      state,
      timestamp,
    }

    if (!validateHmac(queryParams, clientSecret)) {
      return NextResponse.json(
        { error: 'Invalid HMAC signature' },
        { status: 403 }
      )
    }

    // Validate state cookie
    const storedState = req.cookies.get('shopify_oauth_state')?.value
    const storedShop = req.cookies.get('shopify_oauth_shop')?.value

    if (!storedState || !storedShop || storedState !== state || storedShop !== shop) {
      return NextResponse.json(
        { error: 'State mismatch or expired session' },
        { status: 403 }
      )
    }

    // Exchange code for access token
    const clientId = process.env.SHOPIFY_CLIENT_ID
    if (!clientId) {
      console.error('SHOPIFY_CLIENT_ID not configured')
      return NextResponse.json(
        { error: 'Server configuration error' },
        { status: 500 }
      )
    }

    const tokenData = await exchangeCodeForToken(
      shop,
      code,
      clientId,
      clientSecret
    )

    if (!tokenData) {
      return NextResponse.json(
        { error: 'Failed to exchange authorization code' },
        { status: 500 }
      )
    }

    // Save to Supabase
    const { error: upsertError } = await supabase.from('shopify_stores').upsert(
      {
        shop,
        access_token: tokenData.access_token,
        scope: tokenData.scope,
        installed: true,
        updated_at: new Date().toISOString(),
      },
      {
        onConflict: 'shop',
      }
    )

    if (upsertError) {
      console.error('Failed to save store token:', upsertError)
      return NextResponse.json(
        { error: 'Failed to save authorization' },
        { status: 500 }
      )
    }

    // Clear OAuth cookies
    const response = NextResponse.redirect(
      `${process.env.SHOPIFY_APP_URL}/orders?connected=1`
    )
    response.cookies.delete('shopify_oauth_state')
    response.cookies.delete('shopify_oauth_shop')

    return response
  } catch (err: any) {
    console.error('Callback error:', err.message)
    return NextResponse.json(
      { error: 'OAuth callback failed' },
      { status: 500 }
    )
  }
}
