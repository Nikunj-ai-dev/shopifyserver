import { NextRequest, NextResponse } from 'next/server'
import { SignJWT } from 'jose'
import { supabase } from '@/lib/supabase'
import { getOrderByNameAndPhone } from '@/lib/shopify'

const JWT_SECRET = new TextEncoder().encode(process.env.JWT_SECRET!)

function generateOTP(): string {
  return Math.floor(100000 + Math.random() * 900000).toString()
}

async function sendWhatsAppOTP(phone: string, otp: string): Promise<boolean> {
  try {
    const to = phone.replace(/[^\d]/g, '')
    const res = await fetch(
      `https://graph.facebook.com/v19.0/${process.env.META_PHONE_NUMBER_ID}/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}`,
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to,
          type: 'template',
          template: {
            name: process.env.META_TEMPLATE_NAME || 'otp_template',
            language: { code: 'en' },
            components: [
              {
                type: 'body',
                parameters: [{ type: 'text', text: otp }],
              },
              {
                type: 'button',
                sub_type: 'url',
                index: '0',
                parameters: [{ type: 'text', text: otp }],
              },
            ],
          },
        }),
      }
    )
    if (!res.ok) {
      const err = await res.text()
      console.error('WhatsApp API error:', err)
    }
    return res.ok
  } catch (err) {
    console.error('WhatsApp send error:', err)
    return false
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { action } = body as { action: string }

    // ── SEND OTP ──────────────────────────────────────────────────────
    if (action === 'send_otp') {
      const { orderId, phone } = body as { orderId: string; phone: string }

      if (!orderId?.trim() || !phone?.trim()) {
        return NextResponse.json(
          { error: 'Order ID and phone number are required.' },
          { status: 400 }
        )
      }

      const order = await getOrderByNameAndPhone(orderId.trim(), phone.trim())

      if (!order) {
        return NextResponse.json(
          {
            error:
              'No matching order found. Please double-check your Order ID and the phone number used during purchase.',
          },
          { status: 404 }
        )
      }

      const otp = generateOTP()
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString()

      const { data: session, error: sessionErr } = await supabase
        .from('portal_sessions')
        .insert({
          phone: phone.trim(),
          order_id: order.name,
          otp_code: otp,
          verified: false,
          expires_at: expiresAt,
        })
        .select('id')
        .single()

      if (sessionErr || !session) {
        console.error('Session insert error:', sessionErr)
        return NextResponse.json(
          { error: 'Failed to create session. Please try again.' },
          { status: 500 }
        )
      }

      await supabase.from('otp_logs').insert({
        phone: phone.trim(),
        otp,
        status: 'sent',
        provider: 'whatsapp',
      })

      const sent = await sendWhatsAppOTP(phone.trim(), otp)

      if (!sent) {
        // Log for debugging in non-production
        if (process.env.NODE_ENV !== 'production') {
          console.log(`[DEV] OTP for ${phone}: ${otp}`)
        }
      }

      return NextResponse.json({
        success: true,
        sessionId: session.id,
      })
    }

    // ── VERIFY OTP ────────────────────────────────────────────────────
    if (action === 'verify_otp') {
      const { sessionId, otp } = body as { sessionId: string; otp: string }

      if (!sessionId || !otp) {
        return NextResponse.json(
          { error: 'Session ID and OTP are required.' },
          { status: 400 }
        )
      }

      const { data: session, error } = await supabase
        .from('portal_sessions')
        .select('*')
        .eq('id', sessionId)
        .eq('verified', false)
        .single()

      if (error || !session) {
        return NextResponse.json(
          { error: 'Invalid or expired session. Please start over.' },
          { status: 400 }
        )
      }

      if (new Date(session.expires_at) < new Date()) {
        return NextResponse.json(
          { error: 'OTP expired. Please request a new code.' },
          { status: 400 }
        )
      }

      if (session.otp_code !== otp.trim()) {
        return NextResponse.json(
          { error: 'Invalid OTP. Please check and try again.' },
          { status: 400 }
        )
      }

      await supabase
        .from('portal_sessions')
        .update({ verified: true })
        .eq('id', sessionId)

      const token = await new SignJWT({
        phone: session.phone,
        verified: true,
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .setExpirationTime('7d')
        .sign(JWT_SECRET)

      const res = NextResponse.json({ success: true })
      res.cookies.set('bc_session', token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 7 * 24 * 60 * 60,
        path: '/',
      })
      return res
    }

    // ── RESEND OTP ────────────────────────────────────────────────────
    if (action === 'resend_otp') {
      const { sessionId } = body as { sessionId: string }

      const { data: session } = await supabase
        .from('portal_sessions')
        .select('*')
        .eq('id', sessionId)
        .single()

      if (!session) {
        return NextResponse.json({ error: 'Invalid session.' }, { status: 400 })
      }

      const otp = generateOTP()
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString()

      await supabase
        .from('portal_sessions')
        .update({ otp_code: otp, expires_at: expiresAt, verified: false })
        .eq('id', sessionId)

      await supabase.from('otp_logs').insert({
        phone: session.phone,
        otp,
        status: 'resent',
        provider: 'whatsapp',
      })

      await sendWhatsAppOTP(session.phone, otp)

      if (process.env.NODE_ENV !== 'production') {
        console.log(`[DEV] Resent OTP for ${session.phone}: ${otp}`)
      }

      return NextResponse.json({ success: true })
    }

    // ── LOGOUT ────────────────────────────────────────────────────────
    if (action === 'logout') {
      const res = NextResponse.json({ success: true })
      res.cookies.delete('bc_session')
      return res
    }

    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
  } catch (err: any) {
    console.error('Auth route error:', err)
    return NextResponse.json(
      { error: 'Something went wrong. Please try again.' },
      { status: 500 }
    )
  }
}
