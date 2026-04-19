import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { supabase } from '@/lib/supabase' // Uses your existing Supabase client

export async function POST(req: NextRequest) {
  try {
    // 1. Extract raw body and signature for security verification
    const rawBody = await req.text()
    const hmacHeader = req.headers.get('x-shopify-hmac-sha256')
    const topic = req.headers.get('x-shopify-topic') // e.g., 'orders/create' or 'orders/updated'

    if (!hmacHeader) {
      return NextResponse.json({ error: 'Missing signature' }, { status: 401 })
    }

    // 2. Verify the Webhook is actually from your Shopify store
    // We will set this environment variable in Step 3
    const webhookSecret = process.env.SHOPIFY_WEBHOOK_SECRET!
    const generatedHash = crypto
      .createHmac('sha256', webhookSecret)
      .update(rawBody, 'utf8')
      .digest('base64')

    if (generatedHash !== hmacHeader) {
      console.error('Webhook signature verification failed.')
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // 3. Parse the verified Shopify Order Data
    const order = JSON.parse(rawBody)

    // Shopify webhooks format data slightly differently than the GraphQL API.
    // We extract the phone number safely, preferring the customer's phone, then falling back to billing/shipping.
    const phone = order.customer?.phone || order.billing_address?.phone || order.shipping_address?.phone || null

    const customerName = [order.customer?.first_name, order.customer?.last_name]
      .filter(Boolean)
      .join(' ')

    // 4. Map to your existing Supabase 'orders_cache' table
    const upsertData = {
      shopify_order_id: order.id.toString(), // Ensure it's a string
      order_name: order.name,
      phone: phone,
      customer_name: customerName,
      status: order.financial_status === 'paid' && order.fulfillment_status === 'fulfilled' ? 'Completed' : 'Processing',
      financial_status: order.financial_status,
      fulfillment_status: order.fulfillment_status || 'unfulfilled',
      total_amount: parseFloat(order.total_price),
      currency: order.currency,
      // Default to null if no tracking is immediately available on creation
      tracking_number: order.fulfillments?.[0]?.tracking_number ?? null,
      tracking_url: order.fulfillments?.[0]?.tracking_url ?? null,
      items: order.line_items, // Save raw line items JSON
      raw: order, // Save the entire Shopify payload for future use
      updated_at: new Date().toISOString(),
    }

    // 5. Upsert into Supabase (Insert if new, Update if exists)
    const { error } = await supabase
      .from('orders_cache')
      .upsert(upsertData, { onConflict: 'shopify_order_id' })

    if (error) {
      console.error('Supabase Upsert Error:', error)
      throw error
    }

    // 6. Return 200 OK fast so Shopify knows we received it
    return NextResponse.json({ success: true }, { status: 200 })

  } catch (err: any) {
    console.error('Webhook processing error:', err)
    // Return 500 so Shopify will retry sending the webhook later if our database was down
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 })
  }
}
