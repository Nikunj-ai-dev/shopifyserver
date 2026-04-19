import { supabase } from './supabase'

const SHOPIFY_DOMAIN = process.env.SHOPIFY_STORE_DOMAIN!
const SHOPIFY_TOKEN = process.env.SHOPIFY_ADMIN_ACCESS_TOKEN
const API_VERSION = '2024-01'

async function getShopifyToken(shop?: string): Promise<string> {
  const targetShop = shop || SHOPIFY_DOMAIN

  // Try to fetch token from Supabase
  if (targetShop && targetShop !== 'undefined') {
    const { data, error } = await supabase
      .from('shopify_stores')
      .select('access_token')
      .eq('shop', targetShop)
      .eq('installed', true)
      .single()

    if (!error && data?.access_token) {
      return data.access_token
    }
  }

  // Fallback to environment token
  if (!SHOPIFY_TOKEN) {
    throw new Error('No Shopify access token available')
  }

  return SHOPIFY_TOKEN
}

async function shopifyGQL<T = any>(
  query: string,
  variables?: Record<string, any>,
  shop?: string
): Promise<T> {
  const domain = shop || SHOPIFY_DOMAIN
  const token = await getShopifyToken(shop)

  const res = await fetch(
    `https://${domain}/admin/api/${API_VERSION}/graphql.json`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Access-Token': token,
      },
      body: JSON.stringify({ query, variables }),
      cache: 'no-store',
    }
  )
  if (!res.ok) throw new Error(`Shopify HTTP ${res.status}`)
  const json = await res.json()
  if (json.errors?.length) throw new Error(json.errors[0].message)
  return json.data as T
}

export interface LineItemNode {
  id: string
  title: string
  quantity: number
  originalUnitPriceSet: { shopMoney: { amount: string; currencyCode: string } }
  variant: {
    id: string
    title: string
    image: { url: string } | null
    product: { handle: string; id: string }
  } | null
  image: { url: string } | null
}

export interface ShopifyOrder {
  id: string
  name: string
  createdAt: string
  displayFulfillmentStatus: string
  displayFinancialStatus: string
  cancelledAt: string | null
  cancelReason: string | null
  statusUrl: string
  lineItems: { edges: Array<{ node: LineItemNode }> }
  fulfillments: Array<{
    id: string
    status: string
    trackingInfo: Array<{ number: string; url: string }>
    estimatedDeliveryAt: string | null
    updatedAt: string
  }>
  shippingAddress: {
    name: string
    address1: string
    address2: string | null
    city: string
    province: string
    zip: string
    country: string
  } | null
  customer: {
    phone: string | null
    email: string | null
    firstName: string
    lastName: string
  } | null
  currentTotalPriceSet: { shopMoney: { amount: string; currencyCode: string } }
  totalDiscountsSet: { shopMoney: { amount: string; currencyCode: string } }
  totalShippingPriceSet: { shopMoney: { amount: string; currencyCode: string } }
}

const ORDER_FRAGMENT = `
  id
  name
  createdAt
  displayFulfillmentStatus
  displayFinancialStatus
  cancelledAt
  cancelReason
  statusUrl
  lineItems(first: 20) {
    edges {
      node {
        id
        title
        quantity
        originalUnitPriceSet { shopMoney { amount currencyCode } }
        variant {
          id
          title
          image { url }
          product { handle id }
        }
        image { url }
      }
    }
  }
  fulfillments {
    id
    status
    trackingInfo { number url }
    estimatedDeliveryAt
    updatedAt
  }
  shippingAddress {
    name address1 address2 city province zip country
  }
  customer {
    phone email firstName lastName
  }
  currentTotalPriceSet { shopMoney { amount currencyCode } }
  totalDiscountsSet { shopMoney { amount currencyCode } }
  totalShippingPriceSet { shopMoney { amount currencyCode } }
`

function normalizePhone(phone: string): string {
  const digits = phone.replace(/[^\d]/g, '')
  if (phone.startsWith('+')) return `+${digits}`
  if (digits.length === 10) return `+91${digits}`
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`
  return `+${digits}`
}

function phonesMatch(input: string, stored: string | null): boolean {
  if (!stored) return false
  const strip = (p: string) => p.replace(/[^\d]/g, '')
  const a = strip(input)
  const b = strip(stored)
  return a === b || a.slice(-10) === b.slice(-10)
}

export async function getOrderByNameAndPhone(
  rawOrderId: string,
  phone: string
): Promise<ShopifyOrder | null> {
  const name = rawOrderId.startsWith('#') ? rawOrderId : `#${rawOrderId}`

  const data = await shopifyGQL<{
    orders: { edges: Array<{ node: ShopifyOrder }> }
  }>(
    `query FindOrder($q: String!) {
      orders(first: 5, query: $q) {
        edges { node { ${ORDER_FRAGMENT} } }
      }
    }`,
    { q: `name:${name}` }
  )

  const orders = data.orders.edges.map((e) => e.node)
  return orders.find((o) => phonesMatch(phone, o.customer?.phone ?? null)) ?? null
}

export async function getOrdersByPhone(phone: string): Promise<ShopifyOrder[]> {
  const normalized = normalizePhone(phone)

  const data = await shopifyGQL<{
    orders: { edges: Array<{ node: ShopifyOrder }> }
  }>(
    `query OrdersByPhone($q: String!) {
      orders(first: 50, query: $q, sortKey: CREATED_AT, reverse: true) {
        edges { node { ${ORDER_FRAGMENT} } }
      }
    }`,
    { q: `phone:${normalized}` }
  )

  const orders = data.orders.edges.map((e) => e.node)
  // Secondary filter to ensure phone match (Shopify search can be fuzzy)
  return orders.filter((o) => phonesMatch(phone, o.customer?.phone ?? null))
}

export async function cancelShopifyOrder(
  orderId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const data = await shopifyGQL<{
      orderCancel: {
        job: { id: string } | null
        userErrors: Array<{ field: string[]; message: string }>
      }
    }>(
      `mutation CancelOrder(
        $orderId: ID!
        $reason: OrderCancelReason!
        $refund: Boolean!
        $restock: Boolean!
        $notifyCustomer: Boolean!
      ) {
        orderCancel(
          orderId: $orderId
          reason: $reason
          refund: $refund
          restock: $restock
          notifyCustomer: $notifyCustomer
        ) {
          job { id }
          userErrors { field message }
        }
      }`,
      {
        orderId,
        reason: 'CUSTOMER',
        refund: true,
        restock: true,
        notifyCustomer: true,
      }
    )

    if (data.orderCancel.userErrors.length > 0) {
      return { success: false, error: data.orderCancel.userErrors[0].message }
    }
    return { success: true }
  } catch (err: any) {
    return { success: false, error: err.message }
  }
}
