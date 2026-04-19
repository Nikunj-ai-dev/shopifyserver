import { createClient } from '@supabase/supabase-js'

export const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } }
)

export type PortalSession = {
  id: string
  phone: string
  order_id: string
  verified: boolean
  otp_code: string
  expires_at: string
  created_at: string
}

export type OrderRequest = {
  id: string
  shopify_order_id: string
  order_name: string
  phone: string
  request_type: 'return' | 'replace' | 'cancel'
  product_title: string
  variant_id: string
  quantity: number
  reason: string
  notes: string
  pickup_address: string
  images: string[]
  replacement_choice: string
  price_difference: number
  payment_status: string
  status: string
  admin_notes: string
  created_at: string
  updated_at: string
}
