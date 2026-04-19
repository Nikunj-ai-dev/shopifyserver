import { NextRequest, NextResponse } from 'next/server'
import { jwtVerify } from 'jose'
import { supabase } from '@/lib/supabase'
import { cancelShopifyOrder } from '@/lib/shopify'

const JWT_SECRET = new TextEncoder().encode(process.env.JWT_SECRET!)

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

// GET — Fetch existing requests OR get a presigned upload URL
export async function GET(req: NextRequest) {
  const phone = await getAuthPhone(req)
  if (!phone) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = new URL(req.url)

  // Presigned URL proxy
  if (searchParams.get('action') === 'upload-url') {
    const filename = searchParams.get('filename') || 'upload.jpg'
    const contentType = searchParams.get('contentType') || 'image/jpeg'

    try {
      const res = await fetch(
        `${process.env.UPLOAD_SERVER}/get-presigned-url`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename, contentType }),
        }
      )
      if (!res.ok) throw new Error('Upload server error')
      const data = await res.json()
      return NextResponse.json(data)
    } catch (err: any) {
      return NextResponse.json(
        { error: 'Could not get upload URL. Please try again.' },
        { status: 500 }
      )
    }
  }

  // Fetch this user's requests
  const { data: requests, error } = await supabase
    .from('order_requests')
    .select('*')
    .eq('phone', phone)
    .order('created_at', { ascending: false })

  if (error) {
    return NextResponse.json({ error: 'Failed to fetch requests.' }, { status: 500 })
  }

  return NextResponse.json({ requests: requests ?? [] })
}

// POST — Submit return / replace / cancel
export async function POST(req: NextRequest) {
  const phone = await getAuthPhone(req)
  if (!phone) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const body = await req.json()
    const { type, shopifyOrderId, orderName } = body as {
      type: 'return' | 'replace' | 'cancel'
      shopifyOrderId: string
      orderName: string
    }

    if (!['return', 'replace', 'cancel'].includes(type)) {
      return NextResponse.json({ error: 'Invalid request type.' }, { status: 400 })
    }

    if (!shopifyOrderId) {
      return NextResponse.json({ error: 'Order ID is required.' }, { status: 400 })
    }

    // ── CANCEL ────────────────────────────────────────────────────────
    if (type === 'cancel') {
      const result = await cancelShopifyOrder(shopifyOrderId)

      if (!result.success) {
        return NextResponse.json(
          { error: result.error || 'Failed to cancel order. It may have already been processed.' },
          { status: 400 }
        )
      }

      await supabase.from('order_requests').insert({
        shopify_order_id: shopifyOrderId,
        order_name: orderName,
        phone,
        request_type: 'cancel',
        reason: body.reason || 'Customer requested',
        status: 'submitted',
      })

      // Bust cache so next fetch is live
      await supabase
        .from('orders_cache')
        .delete()
        .eq('shopify_order_id', shopifyOrderId)

      return NextResponse.json({
        success: true,
        message: 'Your order has been cancelled successfully.',
      })
    }

    // ── RETURN / REPLACE ──────────────────────────────────────────────
    const {
      productTitle,
      variantId,
      quantity,
      reason,
      notes,
      pickupAddress,
      images,
      replacementChoice,
      priceDifference,
    } = body as {
      productTitle?: string
      variantId?: string
      quantity?: number
      reason?: string
      notes?: string
      pickupAddress?: string
      images?: string[]
      replacementChoice?: string
      priceDifference?: number
    }

    const { data, error: insertErr } = await supabase
      .from('order_requests')
      .insert({
        shopify_order_id: shopifyOrderId,
        order_name: orderName,
        phone,
        request_type: type,
        product_title: productTitle,
        variant_id: variantId,
        quantity: quantity ?? 1,
        reason,
        notes,
        pickup_address: pickupAddress,
        images: images ?? [],
        replacement_choice: replacementChoice,
        price_difference: priceDifference ?? 0,
        status: 'submitted',
      })
      .select('id')
      .single()

    if (insertErr || !data) {
      console.error('Request insert error:', insertErr)
      return NextResponse.json(
        { error: 'Failed to submit request. Please try again.' },
        { status: 500 }
      )
    }

    return NextResponse.json({
      success: true,
      requestId: data.id,
      message:
        type === 'return'
          ? 'Return request submitted. Our team will contact you within 48 hours.'
          : 'Replacement request submitted. Our team will contact you within 48 hours.',
    })
  } catch (err: any) {
    console.error('Request route error:', err)
    return NextResponse.json(
      { error: 'Something went wrong. Please try again.' },
      { status: 500 }
    )
  }
}
