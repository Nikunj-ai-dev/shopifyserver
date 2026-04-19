import { NextRequest, NextResponse } from 'next/server'
import { jwtVerify } from 'jose'
import { supabase } from '@/lib/supabase'
import { getOrdersByPhone } from '@/lib/shopify'

const JWT_SECRET = new TextEncoder().encode(process.env.JWT_SECRET!)
const CACHE_TTL_MS = 3 * 60 * 1000 // 3-minute cache

async function getAuthPhone(req: NextRequest): Promise<string | null> {
  const token = req.cookies.get('bc_session')?.value
  if (!token) return null
  try {
    const { payload } = await jwtVerify(token, JWT_SECRET)
    if (!payload.verified) return null
    return payload.phone as string
  } catch {
    return null
  }
}

export async function GET(req: NextRequest) {
  const phone = await getAuthPhone(req)

  if (!phone) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    // Serve from cache if fresh
    const { data: cached } = await supabase
      .from('orders_cache')
      .select('raw')
      .eq('phone', phone)
      .gt(
        'updated_at',
        new Date(Date.now() - CACHE_TTL_MS).toISOString()
      )
      .order('created_at', { ascending: false })

    if (cached && cached.length > 0) {
      return NextResponse.json({ orders: cached.map((c) => c.raw), cached: true })
    }

    // Fetch live from Shopify
    const orders = await getOrdersByPhone(phone)

    // Upsert into cache
    const upsertRows = orders.map((order) => {
      const tracking = order.fulfillments?.[0]?.trackingInfo?.[0]
      return {
        shopify_order_id: order.id,
        order_name: order.name,
        phone,
        customer_name: [order.customer?.firstName, order.customer?.lastName]
          .filter(Boolean)
          .join(' '),
        status: order.displayFulfillmentStatus,
        financial_status: order.displayFinancialStatus,
        fulfillment_status: order.displayFulfillmentStatus,
        total_amount: parseFloat(order.currentTotalPriceSet.shopMoney.amount),
        currency: order.currentTotalPriceSet.shopMoney.currencyCode,
        tracking_number: tracking?.number ?? null,
        tracking_url: tracking?.url ?? null,
        expected_delivery:
          order.fulfillments?.[0]?.estimatedDeliveryAt ?? null,
        items: order.lineItems.edges.map((e) => e.node),
        raw: order,
        updated_at: new Date().toISOString(),
      }
    })

    if (upsertRows.length > 0) {
      await supabase
        .from('orders_cache')
        .upsert(upsertRows, { onConflict: 'shopify_order_id' })
    }

    return NextResponse.json({ orders, cached: false })
  } catch (err: any) {
    console.error('Orders fetch error:', err)
    return NextResponse.json(
      { error: 'Failed to fetch orders. Please try again.' },
      { status: 500 }
    )
  }
}
