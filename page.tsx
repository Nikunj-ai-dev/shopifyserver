'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { DM_Sans } from 'next/font/google'

const dm = DM_Sans({ subsets: ['latin'], weight: ['300', '400', '500', '600', '700'] })

// ─── Types ───────────────────────────────────────────────────────────────────

interface LineItem {
  id: string
  title: string
  quantity: number
  originalUnitPriceSet: { shopMoney: { amount: string; currencyCode: string } }
  variant: { id: string; title: string; image: { url: string } | null; product: { handle: string } } | null
  image: { url: string } | null
}

interface Fulfillment {
  id: string
  status: string
  trackingInfo: { number: string; url: string }[]
  estimatedDeliveryAt: string | null
  updatedAt: string
}

interface Order {
  id: string
  name: string
  createdAt: string
  displayFulfillmentStatus: string
  displayFinancialStatus: string
  cancelledAt: string | null
  statusUrl: string
  lineItems: { edges: { node: LineItem }[] }
  fulfillments: Fulfillment[]
  shippingAddress: { name: string; address1: string; city: string; province: string; zip: string; country: string } | null
  customer: { phone: string | null; firstName: string; lastName: string } | null
  currentTotalPriceSet: { shopMoney: { amount: string; currencyCode: string } }
  totalShippingPriceSet: { shopMoney: { amount: string; currencyCode: string } }
}

interface OrderRequest { id: string; shopify_order_id: string; request_type: string; status: string; created_at: string }

type View = 'loading' | 'login' | 'otp' | 'orders'
type ModalType = 'return' | 'replace' | 'cancel' | 'tracking' | null
type Tab = 'all' | 'active' | 'delivered' | 'cancelled' | 'returns'

interface UploadFile { file: File; progress: number; url: string | null; error: boolean }

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fmt(amount: string, currency = 'INR') {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 0 }).format(parseFloat(amount))
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

function fmtDateLong(iso: string) {
  return new Date(iso).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })
}

function daysSince(iso: string) {
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000)
}

function getProductImage(item: LineItem): string {
  return item.image?.url || item.variant?.image?.url || 'https://placehold.co/80x80/f8f9fa/94a3b8?text=No+Image'
}

function getOrderActions(order: Order) {
  if (order.cancelledAt) return { canCancel: false, canReturn: false, canReplace: false, canTrack: false, canBuyAgain: true }
  const s = order.displayFulfillmentStatus
  const isUnfulfilled = ['UNFULFILLED', 'PENDING_FULFILLMENT', 'ON_HOLD', 'SCHEDULED'].includes(s)
  const isFulfilled = ['FULFILLED', 'PARTIALLY_FULFILLED', 'IN_PROGRESS'].includes(s)
  const lastFulfillment = order.fulfillments?.[0]
  const hasTracking = (lastFulfillment?.trackingInfo?.length ?? 0) > 0
  const deliveredDaysAgo = lastFulfillment ? daysSince(lastFulfillment.updatedAt) : 999
  const canReturnReplace = isFulfilled && deliveredDaysAgo <= 3
  return {
    canCancel: isUnfulfilled,
    canReturn: canReturnReplace,
    canReplace: canReturnReplace,
    canTrack: hasTracking,
    canBuyAgain: true,
  }
}

const STATUS_CONFIG: Record<string, { label: string; color: string; bg: string; dot: string }> = {
  UNFULFILLED: { label: 'Processing', color: '#92400e', bg: '#fef3c7', dot: '#f59e0b' },
  PENDING_FULFILLMENT: { label: 'Preparing', color: '#92400e', bg: '#fef3c7', dot: '#f59e0b' },
  IN_PROGRESS: { label: 'In Progress', color: '#1e40af', bg: '#dbeafe', dot: '#3b82f6' },
  PARTIALLY_FULFILLED: { label: 'Partially Shipped', color: '#5b21b6', bg: '#ede9fe', dot: '#8b5cf6' },
  FULFILLED: { label: 'Shipped', color: '#065f46', bg: '#d1fae5', dot: '#10b981' },
  SCHEDULED: { label: 'Scheduled', color: '#374151', bg: '#f3f4f6', dot: '#9ca3af' },
  ON_HOLD: { label: 'On Hold', color: '#374151', bg: '#f3f4f6', dot: '#9ca3af' },
  RESTOCKED: { label: 'Restocked', color: '#374151', bg: '#f3f4f6', dot: '#9ca3af' },
  CANCELLED: { label: 'Cancelled', color: '#991b1b', bg: '#fee2e2', dot: '#ef4444' },
}

function getStatusConfig(order: Order) {
  if (order.cancelledAt) return STATUS_CONFIG['CANCELLED']
  return STATUS_CONFIG[order.displayFulfillmentStatus] ?? { label: order.displayFulfillmentStatus, color: '#374151', bg: '#f3f4f6', dot: '#9ca3af' }
}

function filterOrders(orders: Order[], tab: Tab, search: string, requests: OrderRequest[]) {
  const returnedIds = new Set(requests.filter(r => r.request_type === 'return').map(r => r.shopify_order_id))
  let list = orders
  if (tab === 'active') list = list.filter(o => !o.cancelledAt && !['FULFILLED', 'RESTOCKED'].includes(o.displayFulfillmentStatus))
  else if (tab === 'delivered') list = list.filter(o => !o.cancelledAt && ['FULFILLED', 'PARTIALLY_FULFILLED'].includes(o.displayFulfillmentStatus))
  else if (tab === 'cancelled') list = list.filter(o => !!o.cancelledAt)
  else if (tab === 'returns') list = list.filter(o => returnedIds.has(o.id))
  if (search.trim()) {
    const q = search.toLowerCase()
    list = list.filter(o => o.name.toLowerCase().includes(q) || o.lineItems.edges.some(e => e.node.title.toLowerCase().includes(q)))
  }
  return list
}

// ─── Small UI Atoms ──────────────────────────────────────────────────────────

function Spinner({ size = 16, color = 'white' }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ animation: 'spin 0.8s linear infinite' }}>
      <circle cx="12" cy="12" r="10" stroke={color} strokeWidth="2.5" strokeLinecap="round" strokeDasharray="40 20" />
    </svg>
  )
}

function CheckCircle({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#10b981" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" /><polyline points="9 12 11 14 15 10" />
    </svg>
  )
}

function PackageIcon({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#2563eb" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="m7.5 4.27 9 5.15" /><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /><path d="m3.3 7 8.7 5 8.7-5" /><path d="M12 22V12" />
    </svg>
  )
}

function TruckIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 17H3a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v3m0 0h2l3 4v3h-3m-2-7H3m14 0v7" /><circle cx="7.5" cy="17.5" r="2.5" /><circle cx="17.5" cy="17.5" r="2.5" />
    </svg>
  )
}

function XIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  )
}

function UploadIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="1.5" strokeLinecap="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="17 8 12 3 7 8" /><line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  )
}

// ─── Skeleton ────────────────────────────────────────────────────────────────

function SkeletonCard() {
  return (
    <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 16, padding: '24px', marginBottom: 16 }}>
      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
        <div style={{ width: 80, height: 80, borderRadius: 12, background: '#f1f5f9', flexShrink: 0, animation: 'pulse 1.5s infinite' }} />
        <div style={{ flex: 1 }}>
          <div style={{ height: 16, background: '#f1f5f9', borderRadius: 8, width: '60%', marginBottom: 10, animation: 'pulse 1.5s infinite' }} />
          <div style={{ height: 12, background: '#f1f5f9', borderRadius: 8, width: '40%', marginBottom: 10, animation: 'pulse 1.5s infinite' }} />
          <div style={{ height: 12, background: '#f1f5f9', borderRadius: 8, width: '25%', animation: 'pulse 1.5s infinite' }} />
        </div>
        <div style={{ width: 80, height: 28, background: '#f1f5f9', borderRadius: 20, animation: 'pulse 1.5s infinite' }} />
      </div>
    </div>
  )
}

// ─── Image Uploader ───────────────────────────────────────────────────────────

function ImageUploader({ uploads, onChange }: { uploads: UploadFile[]; onChange: (f: UploadFile[]) => void }) {
  const inputRef = useRef<HTMLInputElement>(null)

  async function handleFiles(files: FileList) {
    const newUploads: UploadFile[] = [...uploads]
    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      const entry: UploadFile = { file, progress: 0, url: null, error: false }
      const idx = newUploads.length
      newUploads.push(entry)
      onChange([...newUploads])
      uploadFile(file, idx, newUploads, onChange)
    }
  }

  return (
    <div>
      <div
        onClick={() => inputRef.current?.click()}
        onDrop={e => { e.preventDefault(); handleFiles(e.dataTransfer.files) }}
        onDragOver={e => e.preventDefault()}
        style={{ border: '2px dashed #cbd5e1', borderRadius: 12, padding: '24px 16px', textAlign: 'center', cursor: 'pointer', background: '#f8fafc', transition: 'border-color 0.2s' }}
        onMouseEnter={e => (e.currentTarget.style.borderColor = '#2563eb')}
        onMouseLeave={e => (e.currentTarget.style.borderColor = '#cbd5e1')}
      >
        <UploadIcon />
        <p style={{ margin: '8px 0 4px', color: '#374151', fontWeight: 500, fontSize: 14 }}>Drag & drop or click to upload</p>
        <p style={{ margin: 0, color: '#94a3b8', fontSize: 12 }}>JPG, PNG, WEBP — up to 10MB each</p>
      </div>
      <input ref={inputRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={e => { if (e.target.files) handleFiles(e.target.files) }} />
      {uploads.length > 0 && (
        <div style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          {uploads.map((u, i) => (
            <div key={i} style={{ position: 'relative', width: 72, height: 72, borderRadius: 10, overflow: 'hidden', border: '1px solid #e5e7eb', flexShrink: 0 }}>
              <img src={URL.createObjectURL(u.file)} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              {u.progress < 100 && !u.error && (
                <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <svg width="36" height="36" viewBox="0 0 36 36" style={{ transform: 'rotate(-90deg)' }}>
                    <circle cx="18" cy="18" r="15" fill="none" stroke="rgba(255,255,255,0.3)" strokeWidth="3" />
                    <circle cx="18" cy="18" r="15" fill="none" stroke="white" strokeWidth="3" strokeDasharray={`${(u.progress / 100) * 94} 94`} strokeLinecap="round" />
                  </svg>
                </div>
              )}
              {u.error && (
                <div style={{ position: 'absolute', inset: 0, background: 'rgba(220,38,38,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 11 }}>Error</div>
              )}
              {u.url && (
                <div style={{ position: 'absolute', bottom: 2, right: 2, background: '#10b981', borderRadius: '50%', width: 18, height: 18, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round"><polyline points="2 6 5 9 10 3" /></svg>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

async function uploadFile(file: File, idx: number, uploads: UploadFile[], onChange: (f: UploadFile[]) => void) {
  try {
    const urlRes = await fetch(`/api/request?action=upload-url&filename=${encodeURIComponent(file.name)}&contentType=${encodeURIComponent(file.type)}`)
    if (!urlRes.ok) throw new Error('Could not get upload URL')
    const { uploadUrl, publicUrl } = await urlRes.json()
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('PUT', uploadUrl)
      xhr.setRequestHeader('Content-Type', file.type)
      xhr.upload.onprogress = e => {
        if (e.lengthComputable) {
          const updated = [...uploads]
          updated[idx] = { ...updated[idx], progress: Math.round((e.loaded / e.total) * 100) }
          onChange(updated)
        }
      }
      xhr.onload = () => resolve()
      xhr.onerror = () => reject(new Error('Upload failed'))
      xhr.send(file)
    })
    const updated = [...uploads]
    updated[idx] = { ...updated[idx], progress: 100, url: publicUrl }
    onChange(updated)
  } catch {
    const updated = [...uploads]
    updated[idx] = { ...updated[idx], error: true }
    onChange(updated)
  }
}

// ─── Modal Wrapper ────────────────────────────────────────────────────────────

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 50, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }} onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div style={{ position: 'absolute', inset: 0, background: 'rgba(15,23,42,0.5)', backdropFilter: 'blur(4px)' }} />
      <div style={{ position: 'relative', width: '100%', maxWidth: 560, maxHeight: '92vh', overflowY: 'auto', background: '#fff', borderRadius: '24px 24px 0 0', padding: '0 0 40px', boxShadow: '0 -20px 60px rgba(0,0,0,0.15)', animation: 'slideUp 0.3s cubic-bezier(0.16,1,0.3,1)' }}>
        <div style={{ position: 'sticky', top: 0, zIndex: 1, background: '#fff', borderBottom: '1px solid #f1f5f9', padding: '20px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600, color: '#0f172a' }}>{title}</h2>
          <button onClick={onClose} style={{ background: '#f1f5f9', border: 'none', borderRadius: '50%', width: 36, height: 36, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#64748b' }}><XIcon /></button>
        </div>
        <div style={{ padding: '24px 24px 0' }}>{children}</div>
      </div>
    </div>
  )
}

// ─── Return Modal ─────────────────────────────────────────────────────────────

function ReturnModal({ order, onClose }: { order: Order; onClose: () => void }) {
  const [reason, setReason] = useState('')
  const [notes, setNotes] = useState('')
  const [address, setAddress] = useState(order.shippingAddress ? `${order.shippingAddress.address1}, ${order.shippingAddress.city}, ${order.shippingAddress.province} ${order.shippingAddress.zip}` : '')
  const [phone, setPhone] = useState(order.customer?.phone ?? '')
  const [confirmed, setConfirmed] = useState(false)
  const [uploads, setUploads] = useState<UploadFile[]>([])
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')
  const item = order.lineItems.edges[0]?.node

  async function submit() {
    if (!reason) { setError('Please select a reason.'); return }
    if (!confirmed) { setError('Please confirm the item condition.'); return }
    setError(''); setLoading(true)
    const images = uploads.filter(u => u.url).map(u => u.url!)
    try {
      const res = await fetch('/api/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'return', shopifyOrderId: order.id, orderName: order.name, productTitle: item?.title, variantId: item?.variant?.id, quantity: item?.quantity, reason, notes, pickupAddress: address, images }) })
      const data = await res.json()
      if (!res.ok) { setError(data.error || 'Failed to submit.'); setLoading(false); return }
      setSuccess(true)
    } catch { setError('Something went wrong. Please try again.') }
    setLoading(false)
  }

  if (success) return (
    <Modal title="Return Request" onClose={onClose}>
      <div style={{ textAlign: 'center', padding: '32px 0' }}>
        <div style={{ width: 64, height: 64, borderRadius: '50%', background: '#d1fae5', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 20px' }}><CheckCircle size={32} /></div>
        <h3 style={{ margin: '0 0 8px', color: '#0f172a', fontSize: 20, fontWeight: 600 }}>Return Requested</h3>
        <p style={{ color: '#64748b', margin: 0, lineHeight: 1.6 }}>Our team will contact you within 48 hours to arrange pickup.</p>
        <button onClick={onClose} style={{ marginTop: 24, padding: '12px 32px', background: '#0f172a', color: '#fff', border: 'none', borderRadius: 12, fontWeight: 600, cursor: 'pointer', fontSize: 15 }}>Done</button>
      </div>
    </Modal>
  )

  return (
    <Modal title="Return Item" onClose={onClose}>
      {item && (
        <div style={{ display: 'flex', gap: 12, padding: '16px', background: '#f8fafc', borderRadius: 12, marginBottom: 20 }}>
          <img src={getProductImage(item)} alt={item.title} style={{ width: 56, height: 56, borderRadius: 8, objectFit: 'cover', flexShrink: 0 }} />
          <div><p style={{ margin: '0 0 2px', fontWeight: 600, fontSize: 14, color: '#0f172a' }}>{item.title}</p><p style={{ margin: 0, color: '#64748b', fontSize: 13 }}>{item.variant?.title !== 'Default Title' ? item.variant?.title : ''} · Qty {item.quantity}</p></div>
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div>
          <label style={labelStyle}>Reason for Return *</label>
          <select value={reason} onChange={e => setReason(e.target.value)} style={inputStyle}>
            <option value="">Select a reason</option>
            <option value="Damaged item">Damaged item</option>
            <option value="Wrong item received">Wrong item received</option>
            <option value="Missing parts or accessories">Missing parts or accessories</option>
            <option value="Defective product">Defective product</option>
            <option value="Item not as described">Item not as described</option>
            <option value="Other">Other</option>
          </select>
        </div>
        <div>
          <label style={labelStyle}>Upload Images (optional)</label>
          <ImageUploader uploads={uploads} onChange={setUploads} />
        </div>
        <div>
          <label style={labelStyle}>Additional Details</label>
          <textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Describe the issue in detail..." rows={3} style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }} />
        </div>
        <div>
          <label style={labelStyle}>Pickup Phone</label>
          <input value={phone} onChange={e => setPhone(e.target.value)} type="tel" style={inputStyle} />
        </div>
        <div>
          <label style={labelStyle}>Pickup Address *</label>
          <textarea value={address} onChange={e => setAddress(e.target.value)} rows={2} style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }} />
        </div>
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
          <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} style={{ width: 16, height: 16, marginTop: 2, accentColor: '#2563eb', flexShrink: 0 }} />
          <span style={{ fontSize: 13, color: '#374151', lineHeight: 1.5 }}>I confirm the item has not been used beyond initial inspection and is in returnable condition.</span>
        </label>
        {error && <p style={{ color: '#dc2626', fontSize: 13, margin: 0, fontWeight: 500 }}>{error}</p>}
        <button onClick={submit} disabled={loading} style={{ ...btnPrimary, opacity: loading ? 0.7 : 1 }}>
          {loading ? <span style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'center' }}><Spinner />Submitting...</span> : 'Submit Return Request'}
        </button>
      </div>
    </Modal>
  )
}

// ─── Replace Modal ────────────────────────────────────────────────────────────

function ReplaceModal({ order, onClose }: { order: Order; onClose: () => void }) {
  const [reason, setReason] = useState('')
  const [notes, setNotes] = useState('')
  const [address, setAddress] = useState(order.shippingAddress ? `${order.shippingAddress.address1}, ${order.shippingAddress.city}, ${order.shippingAddress.province} ${order.shippingAddress.zip}` : '')
  const [uploads, setUploads] = useState<UploadFile[]>([])
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')
  const item = order.lineItems.edges[0]?.node

  async function submit() {
    if (!reason) { setError('Please select a reason.'); return }
    setError(''); setLoading(true)
    const images = uploads.filter(u => u.url).map(u => u.url!)
    try {
      const res = await fetch('/api/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'replace', shopifyOrderId: order.id, orderName: order.name, productTitle: item?.title, variantId: item?.variant?.id, quantity: item?.quantity, reason, notes, pickupAddress: address, images, replacementChoice: 'same' }) })
      const data = await res.json()
      if (!res.ok) { setError(data.error || 'Failed to submit.'); setLoading(false); return }
      setSuccess(true)
    } catch { setError('Something went wrong. Please try again.') }
    setLoading(false)
  }

  if (success) return (
    <Modal title="Replacement Request" onClose={onClose}>
      <div style={{ textAlign: 'center', padding: '32px 0' }}>
        <div style={{ width: 64, height: 64, borderRadius: '50%', background: '#dbeafe', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 20px' }}><CheckCircle size={32} /></div>
        <h3 style={{ margin: '0 0 8px', color: '#0f172a', fontSize: 20, fontWeight: 600 }}>Replacement Requested</h3>
        <p style={{ color: '#64748b', margin: 0, lineHeight: 1.6 }}>Our team will contact you within 48 hours to arrange exchange.</p>
        <button onClick={onClose} style={{ marginTop: 24, padding: '12px 32px', background: '#0f172a', color: '#fff', border: 'none', borderRadius: 12, fontWeight: 600, cursor: 'pointer', fontSize: 15 }}>Done</button>
      </div>
    </Modal>
  )

  return (
    <Modal title="Replace Item" onClose={onClose}>
      {item && (
        <div style={{ display: 'flex', gap: 12, padding: '16px', background: '#f8fafc', borderRadius: 12, marginBottom: 20 }}>
          <img src={getProductImage(item)} alt={item.title} style={{ width: 56, height: 56, borderRadius: 8, objectFit: 'cover', flexShrink: 0 }} />
          <div><p style={{ margin: '0 0 2px', fontWeight: 600, fontSize: 14, color: '#0f172a' }}>{item.title}</p><p style={{ margin: 0, color: '#64748b', fontSize: 13 }}>{item.variant?.title !== 'Default Title' ? item.variant?.title : ''} · Qty {item.quantity}</p></div>
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div>
          <label style={labelStyle}>Reason for Replacement *</label>
          <select value={reason} onChange={e => setReason(e.target.value)} style={inputStyle}>
            <option value="">Select a reason</option>
            <option value="Damaged in transit">Damaged in transit</option>
            <option value="Wrong item received">Wrong item received</option>
            <option value="Defective product">Defective product</option>
            <option value="Missing parts">Missing parts</option>
            <option value="Other">Other</option>
          </select>
        </div>
        <div>
          <label style={labelStyle}>Upload Evidence Images</label>
          <ImageUploader uploads={uploads} onChange={setUploads} />
        </div>
        <div>
          <label style={labelStyle}>Additional Details</label>
          <textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Describe the issue clearly..." rows={3} style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }} />
        </div>
        <div>
          <label style={labelStyle}>Delivery Address for Replacement</label>
          <textarea value={address} onChange={e => setAddress(e.target.value)} rows={2} style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }} />
        </div>
        {error && <p style={{ color: '#dc2626', fontSize: 13, margin: 0, fontWeight: 500 }}>{error}</p>}
        <button onClick={submit} disabled={loading} style={{ ...btnPrimary, opacity: loading ? 0.7 : 1 }}>
          {loading ? <span style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'center' }}><Spinner />Submitting...</span> : 'Submit Replacement Request'}
        </button>
      </div>
    </Modal>
  )
}

// ─── Cancel Modal ─────────────────────────────────────────────────────────────

function CancelModal({ order, onClose, onCancelled }: { order: Order; onClose: () => void; onCancelled: () => void }) {
  const [reason, setReason] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  async function confirm() {
    setError(''); setLoading(true)
    try {
      const res = await fetch('/api/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'cancel', shopifyOrderId: order.id, orderName: order.name, reason: reason || 'Customer requested cancellation' }) })
      const data = await res.json()
      if (!res.ok) { setError(data.error || 'Unable to cancel.'); setLoading(false); return }
      onCancelled()
    } catch { setError('Something went wrong. Please try again.') }
    setLoading(false)
  }

  return (
    <Modal title="Cancel Order" onClose={onClose}>
      <div style={{ textAlign: 'center', marginBottom: 24 }}>
        <div style={{ width: 64, height: 64, borderRadius: '50%', background: '#fee2e2', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#dc2626" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="10" /><line x1="15" y1="9" x2="9" y2="15" /><line x1="9" y1="9" x2="15" y2="15" /></svg>
        </div>
        <h3 style={{ margin: '0 0 8px', fontSize: 18, fontWeight: 600, color: '#0f172a' }}>Cancel {order.name}?</h3>
        <p style={{ color: '#64748b', margin: 0, fontSize: 14, lineHeight: 1.6 }}>This action cannot be undone. A full refund will be initiated if payment was collected.</p>
      </div>
      <div style={{ marginBottom: 20 }}>
        <label style={labelStyle}>Reason (optional)</label>
        <select value={reason} onChange={e => setReason(e.target.value)} style={inputStyle}>
          <option value="">Select a reason</option>
          <option value="Ordered by mistake">Ordered by mistake</option>
          <option value="Found a better deal elsewhere">Found a better deal elsewhere</option>
          <option value="Delivery taking too long">Delivery taking too long</option>
          <option value="Changed my mind">Changed my mind</option>
          <option value="Other">Other</option>
        </select>
      </div>
      {error && <p style={{ color: '#dc2626', fontSize: 13, marginBottom: 12, fontWeight: 500 }}>{error}</p>}
      <div style={{ display: 'flex', gap: 10 }}>
        <button onClick={onClose} style={{ flex: 1, padding: '13px', background: '#f1f5f9', border: 'none', borderRadius: 12, fontWeight: 600, cursor: 'pointer', color: '#374151', fontSize: 15 }}>Keep Order</button>
        <button onClick={confirm} disabled={loading} style={{ flex: 1, padding: '13px', background: '#dc2626', border: 'none', borderRadius: 12, fontWeight: 600, cursor: 'pointer', color: '#fff', fontSize: 15, opacity: loading ? 0.7 : 1 }}>
          {loading ? <span style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'center' }}><Spinner />Cancelling...</span> : 'Confirm Cancel'}
        </button>
      </div>
    </Modal>
  )
}

// ─── Tracking Modal ───────────────────────────────────────────────────────────

function TrackingModal({ order, onClose }: { order: Order; onClose: () => void }) {
  const fulfillment = order.fulfillments?.[0]
  const tracking = fulfillment?.trackingInfo?.[0]
  return (
    <Modal title="Track Package" onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingBottom: 8 }}>
        <div style={{ padding: 20, background: '#f0f9ff', borderRadius: 12, border: '1px solid #bae6fd' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
            <div style={{ width: 40, height: 40, borderRadius: '50%', background: '#2563eb', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><TruckIcon size={18} /></div>
            <div>
              <p style={{ margin: 0, fontWeight: 600, color: '#0f172a', fontSize: 15 }}>{fulfillment?.status ?? 'In Transit'}</p>
              {fulfillment?.estimatedDeliveryAt && <p style={{ margin: 0, color: '#64748b', fontSize: 13 }}>Est. delivery: {fmtDateLong(fulfillment.estimatedDeliveryAt)}</p>}
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748b', fontSize: 13 }}>Tracking Number</span>
              <span style={{ fontWeight: 600, color: '#0f172a', fontSize: 13, fontFamily: 'monospace' }}>{tracking?.number ?? 'N/A'}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748b', fontSize: 13 }}>Last Update</span>
              <span style={{ fontWeight: 500, color: '#0f172a', fontSize: 13 }}>{fulfillment ? fmtDate(fulfillment.updatedAt) : 'N/A'}</span>
            </div>
          </div>
        </div>
        {tracking?.url && (
          <a href={tracking.url} target="_blank" rel="noopener noreferrer" style={{ ...btnPrimary, textDecoration: 'none', textAlign: 'center', display: 'block' }}>
            Open Tracking Page ↗
          </a>
        )}
        {order.statusUrl && (
          <a href={order.statusUrl} target="_blank" rel="noopener noreferrer" style={{ ...btnSecondary, textDecoration: 'none', textAlign: 'center', display: 'block' }}>
            View Order Status Page
          </a>
        )}
      </div>
    </Modal>
  )
}

// ─── Shared Styles ────────────────────────────────────────────────────────────

const labelStyle: React.CSSProperties = { display: 'block', fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 6 }
const inputStyle: React.CSSProperties = { width: '100%', padding: '11px 14px', border: '1.5px solid #e2e8f0', borderRadius: 10, fontSize: 15, color: '#0f172a', outline: 'none', boxSizing: 'border-box', background: '#fff', transition: 'border-color 0.2s', fontFamily: 'inherit' }
const btnPrimary: React.CSSProperties = { width: '100%', padding: '14px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: 12, fontWeight: 600, cursor: 'pointer', fontSize: 15, fontFamily: 'inherit', transition: 'background 0.2s' }
const btnSecondary: React.CSSProperties = { width: '100%', padding: '13px', background: '#f8fafc', color: '#374151', border: '1.5px solid #e2e8f0', borderRadius: 12, fontWeight: 600, cursor: 'pointer', fontSize: 15, fontFamily: 'inherit' }

// ─── Order Card ───────────────────────────────────────────────────────────────

function OrderCard({ order, onAction }: { order: Order; onAction: (type: ModalType, order: Order) => void }) {
  const actions = getOrderActions(order)
  const status = getStatusConfig(order)
  const items = order.lineItems.edges
  const currency = order.currentTotalPriceSet.shopMoney.currencyCode

  return (
    <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 16, overflow: 'hidden', marginBottom: 16, transition: 'box-shadow 0.2s' }} onMouseEnter={e => (e.currentTarget.style.boxShadow = '0 4px 24px rgba(0,0,0,0.07)')} onMouseLeave={e => (e.currentTarget.style.boxShadow = 'none')}>
      {/* Card Header */}
      <div style={{ padding: '14px 20px', background: '#f8fafc', borderBottom: '1px solid #f1f5f9', display: 'flex', flexWrap: 'wrap', gap: '8px 24px', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'center' }}>
          <div><p style={{ margin: 0, fontSize: 11, color: '#94a3b8', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.05em' }}>ORDER PLACED</p><p style={{ margin: 0, fontSize: 13, color: '#0f172a', fontWeight: 600 }}>{fmtDate(order.createdAt)}</p></div>
          <div><p style={{ margin: 0, fontSize: 11, color: '#94a3b8', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.05em' }}>TOTAL</p><p style={{ margin: 0, fontSize: 13, color: '#0f172a', fontWeight: 600 }}>{fmt(order.currentTotalPriceSet.shopMoney.amount, currency)}</p></div>
          {order.shippingAddress && <div><p style={{ margin: 0, fontSize: 11, color: '#94a3b8', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.05em' }}>SHIP TO</p><p style={{ margin: 0, fontSize: 13, color: '#0f172a', fontWeight: 600 }}>{order.shippingAddress.name.split(' ')[0]}</p></div>}
        </div>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, color: '#64748b', fontWeight: 500 }}>{order.name}</span>
          <span style={{ padding: '4px 10px', borderRadius: 20, fontSize: 12, fontWeight: 600, color: status.color, background: status.bg, display: 'flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: status.dot, flexShrink: 0 }} />
            {status.label}
          </span>
        </div>
      </div>

      {/* Line Items */}
      <div style={{ padding: '16px 20px' }}>
        {items.map(({ node: item }, idx) => (
          <div key={item.id} style={{ display: 'flex', gap: 16, alignItems: 'flex-start', paddingBottom: idx < items.length - 1 ? 16 : 0, marginBottom: idx < items.length - 1 ? 16 : 0, borderBottom: idx < items.length - 1 ? '1px solid #f1f5f9' : 'none' }}>
            <div style={{ width: 80, height: 80, borderRadius: 12, overflow: 'hidden', flexShrink: 0, border: '1px solid #f1f5f9', background: '#f8fafc' }}>
              <img src={getProductImage(item)} alt={item.title} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <p style={{ margin: '0 0 4px', fontWeight: 600, fontSize: 15, color: '#0f172a', lineHeight: 1.3 }}>{item.title}</p>
              {item.variant?.title && item.variant.title !== 'Default Title' && <p style={{ margin: '0 0 4px', color: '#64748b', fontSize: 13 }}>{item.variant.title}</p>}
              <p style={{ margin: 0, color: '#64748b', fontSize: 13 }}>{fmt(item.originalUnitPriceSet.shopMoney.amount, currency)} &times; {item.quantity}</p>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flexShrink: 0, alignItems: 'flex-end' }}>
              {actions.canTrack && (
                <button onClick={() => onAction('tracking', order)} style={{ padding: '8px 14px', background: '#eff6ff', color: '#2563eb', border: '1px solid #bfdbfe', borderRadius: 8, fontWeight: 600, cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap', fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <TruckIcon size={13} />Track
                </button>
              )}
              {order.statusUrl && (
                <a href={order.statusUrl} target="_blank" rel="noopener noreferrer" style={{ padding: '8px 14px', background: '#f8fafc', color: '#374151', border: '1px solid #e5e7eb', borderRadius: 8, fontWeight: 500, cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap', textDecoration: 'none', display: 'block' }}>
                  Invoice ↗
                </a>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Actions Footer */}
      {(actions.canBuyAgain || actions.canReturn || actions.canReplace || actions.canCancel) && (
        <div style={{ padding: '12px 20px', borderTop: '1px solid #f1f5f9', display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {actions.canBuyAgain && items[0]?.node.variant?.product?.handle && (
            <a href={`${process.env.NEXT_PUBLIC_SITE_URL}/products/${items[0].node.variant.product.handle}`} target="_blank" rel="noopener noreferrer" style={{ padding: '9px 16px', background: '#0f172a', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 600, cursor: 'pointer', fontSize: 13, textDecoration: 'none', fontFamily: 'inherit' }}>Buy Again</a>
          )}
          {actions.canReturn && (
            <button onClick={() => onAction('return', order)} style={{ padding: '9px 16px', background: '#fff', color: '#374151', border: '1.5px solid #e5e7eb', borderRadius: 8, fontWeight: 600, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>Return Item</button>
          )}
          {actions.canReplace && (
            <button onClick={() => onAction('replace', order)} style={{ padding: '9px 16px', background: '#fff', color: '#374151', border: '1.5px solid #e5e7eb', borderRadius: 8, fontWeight: 600, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>Replace Item</button>
          )}
          {actions.canCancel && (
            <button onClick={() => onAction('cancel', order)} style={{ padding: '9px 16px', background: '#fff', color: '#dc2626', border: '1.5px solid #fecaca', borderRadius: 8, fontWeight: 600, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>Cancel Order</button>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function OrdersPage() {
  const [view, setView] = useState<View>('loading')
  const [orderId, setOrderId] = useState('')
  const [phone, setPhone] = useState('')
  const [otp, setOtp] = useState(['', '', '', '', '', ''])
  const [sessionId, setSessionId] = useState('')
  const [orders, setOrders] = useState<Order[]>([])
  const [requests, setRequests] = useState<OrderRequest[]>([])
  const [tab, setTab] = useState<Tab>('all')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest')
  const [modal, setModal] = useState<ModalType>(null)
  const [activeOrder, setActiveOrder] = useState<Order | null>(null)
  const [loginLoading, setLoginLoading] = useState(false)
  const [otpLoading, setOtpLoading] = useState(false)
  const [ordersLoading, setOrdersLoading] = useState(false)
  const [loginError, setLoginError] = useState('')
  const [otpError, setOtpError] = useState('')
  const [countdown, setCountdown] = useState(0)
  const otpRefs = useRef<(HTMLInputElement | null)[]>([])
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Check existing session on load
  useEffect(() => {
    fetch('/api/orders')
      .then(async r => {
        if (r.ok) {
          const data = await r.json()
          setOrders(data.orders ?? [])
          return fetch('/api/request').then(r2 => r2.ok ? r2.json() : { requests: [] }).then(d => setRequests(d.requests ?? []))
        }
      })
      .catch(() => {})
      .finally(() => setView(prev => prev === 'loading' ? 'login' : prev))
    const t = setTimeout(() => setView(prev => prev === 'loading' ? 'login' : prev), 1500)
    return () => clearTimeout(t)
  }, [])

  // Once orders loaded, decide view
  useEffect(() => {
    if (orders.length > 0) setView('orders')
  }, [orders])

  function startCountdown(secs = 30) {
    setCountdown(secs)
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = setInterval(() => {
      setCountdown(c => { if (c <= 1) { clearInterval(timerRef.current!); return 0 } return c - 1 })
    }, 1000)
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault()
    setLoginError('')
    if (!orderId.trim()) { setLoginError('Please enter your Order ID.'); return }
    if (!phone.trim()) { setLoginError('Please enter your phone number.'); return }
    setLoginLoading(true)
    try {
      const res = await fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'send_otp', orderId: orderId.trim(), phone: phone.trim() }) })
      const data = await res.json()
      if (!res.ok) { setLoginError(data.error || 'Something went wrong.'); setLoginLoading(false); return }
      setSessionId(data.sessionId)
      setView('otp')
      startCountdown(30)
    } catch { setLoginError('Network error. Please try again.') }
    setLoginLoading(false)
  }

  function handleOtpKey(idx: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace') {
      const next = [...otp]; next[idx] = ''
      setOtp(next)
      if (idx > 0) otpRefs.current[idx - 1]?.focus()
    }
  }

  function handleOtpChange(idx: number, val: string) {
    if (val.length > 1) {
      const digits = val.replace(/\D/g, '').slice(0, 6).split('')
      const next = ['', '', '', '', '', '']
      digits.forEach((d, i) => { if (i < 6) next[i] = d })
      setOtp(next)
      otpRefs.current[Math.min(digits.length, 5)]?.focus()
      return
    }
    const clean = val.replace(/\D/g, '')
    const next = [...otp]; next[idx] = clean
    setOtp(next)
    if (clean && idx < 5) otpRefs.current[idx + 1]?.focus()
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault()
    setOtpError('')
    const code = otp.join('')
    if (code.length < 6) { setOtpError('Please enter the complete 6-digit OTP.'); return }
    setOtpLoading(true)
    try {
      const res = await fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'verify_otp', sessionId, otp: code }) })
      const data = await res.json()
      if (!res.ok) { setOtpError(data.error || 'Invalid OTP.'); setOtpLoading(false); return }
      setOrdersLoading(true)
      const ordRes = await fetch('/api/orders')
      const ordData = await ordRes.json()
      setOrders(ordData.orders ?? [])
      const reqRes = await fetch('/api/request')
      const reqData = await reqRes.json()
      setRequests(reqData.requests ?? [])
      setView('orders')
    } catch { setOtpError('Something went wrong. Please try again.') }
    setOtpLoading(false); setOrdersLoading(false)
  }

  async function handleResendOtp() {
    await fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'resend_otp', sessionId }) })
    setOtp(['', '', '', '', '', ''])
    setOtpError('')
    startCountdown(30)
    otpRefs.current[0]?.focus()
  }

  async function handleLogout() {
    await fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'logout' }) })
    setOrders([]); setRequests([]); setView('login'); setOtp(['', '', '', '', '', ''])
  }

  function openModal(type: ModalType, order: Order) { setModal(type); setActiveOrder(order) }
  function closeModal() { setModal(null); setActiveOrder(null) }

  async function handleCancelled() {
    closeModal()
    setOrdersLoading(true)
    const res = await fetch('/api/orders')
    const data = await res.json()
    setOrders(data.orders ?? [])
    setOrdersLoading(false)
  }

  const activeShipment = orders.find(o => !o.cancelledAt && o.fulfillments?.some(f => f.trackingInfo?.length > 0) && !['FULFILLED'].includes(o.displayFulfillmentStatus))
  const etaDate = activeShipment?.fulfillments?.[0]?.estimatedDeliveryAt

  const displayed = filterOrders(orders, tab, search, requests)
    .slice()
    .sort((a, b) => sort === 'newest' ? new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() : new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())

  // ── Loading State ────────────────────────────────────────────────────────────
  if (view === 'loading') return (
    <div className={dm.className} style={{ minHeight: '100vh', background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ textAlign: 'center' }}>
        <div style={{ width: 48, height: 48, margin: '0 auto 16px', borderRadius: '50%', border: '3px solid #e5e7eb', borderTopColor: '#2563eb', animation: 'spin 0.8s linear infinite' }} />
        <p style={{ color: '#64748b', fontSize: 15, margin: 0 }}>Loading your orders…</p>
      </div>
    </div>
  )

  // ── Login & OTP Views ─────────────────────────────────────────────────────────
  if (view === 'login' || view === 'otp') return (
    <div className={dm.className} style={{ minHeight: '100vh', background: '#f8fafc' }}>
      <style>{`
        @keyframes spin { to { transform: rotate(360deg) } }
        @keyframes pulse { 0%,100% { opacity:1 } 50% { opacity:0.5 } }
        @keyframes slideUp { from { transform:translateY(40px); opacity:0 } to { transform:translateY(0); opacity:1 } }
        @keyframes fadeIn { from { opacity:0; transform:translateY(8px) } to { opacity:1; transform:translateY(0) } }
        input:focus, select:focus, textarea:focus { outline:none; border-color:#2563eb !important; box-shadow: 0 0 0 3px rgba(37,99,235,0.1) }
        button:hover:not(:disabled) { opacity:0.9 }
      `}</style>

      {/* Top Nav */}
      <nav style={{ background: '#fff', borderBottom: '1px solid #f1f5f9', padding: '0 24px', height: 60, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <a href="/" style={{ fontWeight: 700, fontSize: 18, color: '#0f172a', textDecoration: 'none', letterSpacing: '-0.02em' }}>☕ Breakfastclub</a>
      </nav>

      {/* Hero */}
      <div style={{ background: 'linear-gradient(135deg, #eff6ff 0%, #f0fdf4 100%)', padding: '48px 24px 32px', textAlign: 'center' }}>
        <div style={{ width: 72, height: 72, borderRadius: '50%', background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 20px', boxShadow: '0 4px 20px rgba(37,99,235,0.12)' }}>
          <PackageIcon size={36} />
        </div>
        <h1 style={{ margin: '0 0 8px', fontSize: 'clamp(22px, 5vw, 30px)', fontWeight: 700, color: '#0f172a', letterSpacing: '-0.02em' }}>Manage Your Orders</h1>
        <p style={{ margin: 0, color: '#64748b', fontSize: 16, maxWidth: 400, marginInline: 'auto' }}>Track packages, request returns, manage replacements — all in one place.</p>
      </div>

      {/* Form Card */}
      <div style={{ padding: '24px 16px 48px', display: 'flex', justifyContent: 'center' }}>
        <div style={{ width: '100%', maxWidth: 440, background: '#fff', borderRadius: 20, padding: '32px 28px', boxShadow: '0 4px 32px rgba(0,0,0,0.07)', border: '1px solid #f1f5f9', animation: 'fadeIn 0.4s ease' }}>

          {view === 'login' && (
            <form onSubmit={handleLogin}>
              <h2 style={{ margin: '0 0 4px', fontSize: 20, fontWeight: 700, color: '#0f172a' }}>Find Your Order</h2>
              <p style={{ margin: '0 0 28px', color: '#64748b', fontSize: 14 }}>Enter the details used when placing your order</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                <div>
                  <label style={labelStyle}>Order ID</label>
                  <input value={orderId} onChange={e => setOrderId(e.target.value)} placeholder="BC12345" style={inputStyle} autoComplete="off" spellCheck="false" />
                </div>
                <div>
                  <label style={labelStyle}>Phone Number</label>
                  <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="+91XXXXXXXXXX" type="tel" style={inputStyle} autoComplete="tel" />
                </div>
                {loginError && (
                  <div style={{ padding: '12px 16px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 10, color: '#dc2626', fontSize: 13, fontWeight: 500 }}>
                    {loginError}
                  </div>
                )}
                <button type="submit" disabled={loginLoading} style={{ ...btnPrimary, marginTop: 4, opacity: loginLoading ? 0.75 : 1 }}>
                  {loginLoading ? <span style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'center' }}><Spinner />Verifying…</span> : 'Continue'}
                </button>
              </div>
              <div style={{ marginTop: 24, paddingTop: 20, borderTop: '1px solid #f1f5f9', display: 'flex', flexDirection: 'column', gap: 10 }}>
                {[['🔒', 'Secure OTP Verification'], ['💬', 'Order updates via WhatsApp'], ['⚡', 'Fast returns & replacements']].map(([icon, text]) => (
                  <div key={text} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ fontSize: 16 }}>{icon}</span>
                    <span style={{ fontSize: 13, color: '#64748b' }}>{text}</span>
                  </div>
                ))}
              </div>
            </form>
          )}

          {view === 'otp' && (
            <form onSubmit={handleVerifyOtp}>
              <button type="button" onClick={() => setView('login')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#2563eb', fontWeight: 500, padding: '0 0 16px', fontSize: 14, fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: 4 }}>
                ← Back
              </button>
              <h2 style={{ margin: '0 0 4px', fontSize: 20, fontWeight: 700, color: '#0f172a' }}>Enter OTP</h2>
              <p style={{ margin: '0 0 28px', color: '#64748b', fontSize: 14 }}>A 6-digit code was sent to your WhatsApp at <strong style={{ color: '#0f172a' }}>{phone}</strong></p>
              <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginBottom: 24 }}>
                {otp.map((digit, i) => (
                  <input
                    key={i}
                    ref={el => { otpRefs.current[i] = el }}
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={digit}
                    onChange={e => handleOtpChange(i, e.target.value)}
                    onKeyDown={e => handleOtpKey(i, e)}
                    style={{ width: 48, height: 56, textAlign: 'center', fontSize: 22, fontWeight: 700, border: `2px solid ${digit ? '#2563eb' : '#e2e8f0'}`, borderRadius: 12, color: '#0f172a', background: digit ? '#eff6ff' : '#fff', outline: 'none', transition: 'all 0.15s', caretColor: 'transparent' }}
                    onFocus={e => { e.target.style.borderColor = '#2563eb'; e.target.style.boxShadow = '0 0 0 3px rgba(37,99,235,0.1)' }}
                    onBlur={e => { e.target.style.borderColor = digit ? '#2563eb' : '#e2e8f0'; e.target.style.boxShadow = 'none' }}
                  />
                ))}
              </div>
              {otpError && (
                <div style={{ padding: '12px 16px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 10, color: '#dc2626', fontSize: 13, fontWeight: 500, marginBottom: 16 }}>
                  {otpError}
                </div>
              )}
              <button type="submit" disabled={otpLoading || otp.join('').length < 6} style={{ ...btnPrimary, opacity: (otpLoading || otp.join('').length < 6) ? 0.6 : 1 }}>
                {otpLoading ? <span style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'center' }}><Spinner />Verifying…</span> : 'Verify OTP'}
              </button>
              <div style={{ marginTop: 16, textAlign: 'center' }}>
                {countdown > 0
                  ? <p style={{ color: '#94a3b8', fontSize: 13, margin: 0 }}>Resend code in <strong style={{ color: '#374151' }}>{countdown}s</strong></p>
                  : <button type="button" onClick={handleResendOtp} style={{ background: 'none', border: 'none', color: '#2563eb', fontWeight: 600, cursor: 'pointer', fontSize: 14, fontFamily: 'inherit' }}>Resend OTP</button>
                }
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )

  // ── Orders Dashboard ──────────────────────────────────────────────────────────
  return (
    <div className={dm.className} style={{ minHeight: '100vh', background: '#f8fafc' }}>
      <style>{`
        @keyframes spin { to { transform: rotate(360deg) } }
        @keyframes pulse { 0%,100% { opacity:1 } 50% { opacity:0.5 } }
        @keyframes slideUp { from { transform:translateY(40px); opacity:0 } to { transform:translateY(0); opacity:1 } }
        @keyframes slideDown { from { transform:translateY(-8px); opacity:0 } to { transform:translateY(0); opacity:1 } }
        @keyframes fadeIn { from { opacity:0; transform:translateY(8px) } to { opacity:1; transform:translateY(0) } }
        input:focus, select:focus, textarea:focus { outline:none; border-color:#2563eb !important; box-shadow: 0 0 0 3px rgba(37,99,235,0.1) }
        button:hover:not(:disabled) { opacity:0.88 }
        .tab-btn { transition: all 0.15s }
        .tab-btn:hover { background: #f1f5f9 !important }
        * { box-sizing: border-box }
        @media (max-width: 640px) {
          .order-card-header { flex-direction: column !important; align-items: flex-start !important }
          .order-card-actions { flex-direction: column !important }
          .order-card-actions button, .order-card-actions a { width: 100% !important; text-align: center !important }
        }
      `}</style>

      {/* Active shipment strip */}
      {activeShipment && (
        <div style={{ background: 'linear-gradient(90deg, #1d4ed8, #2563eb)', color: '#fff', padding: '10px 20px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, animation: 'slideDown 0.3s ease' }}>
          <TruckIcon size={16} />
          <span style={{ fontWeight: 500, fontSize: 14 }}>
            Package en route{etaDate ? ` · Arriving ${fmtDateLong(etaDate)}` : ''}
          </span>
          <button onClick={() => openModal('tracking', activeShipment)} style={{ padding: '5px 14px', background: 'rgba(255,255,255,0.2)', border: '1px solid rgba(255,255,255,0.3)', borderRadius: 20, color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>Track</button>
        </div>
      )}

      {/* Header */}
      <header style={{ background: '#fff', borderBottom: '1px solid #f1f5f9', padding: '0 24px', height: 60, display: 'flex', alignItems: 'center', justifyContent: 'space-between', position: 'sticky', top: 0, zIndex: 10 }}>
        <a href="/" style={{ fontWeight: 700, fontSize: 18, color: '#0f172a', textDecoration: 'none', letterSpacing: '-0.02em' }}>☕ Breakfastclub</a>
        <button onClick={handleLogout} style={{ padding: '8px 16px', background: '#f8fafc', border: '1.5px solid #e2e8f0', borderRadius: 10, color: '#374151', fontWeight: 500, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>Sign Out</button>
      </header>

      {/* Hero */}
      <div style={{ background: 'linear-gradient(135deg, #eff6ff 0%, #f0fdf4 100%)', padding: '36px 24px', textAlign: 'center' }}>
        {etaDate ? (
          <>
            <p style={{ margin: '0 0 4px', color: '#2563eb', fontWeight: 600, fontSize: 13, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Your Latest Package</p>
            <h1 style={{ margin: '0 0 8px', fontSize: 'clamp(20px, 4vw, 28px)', fontWeight: 700, color: '#0f172a', letterSpacing: '-0.02em' }}>Arriving {fmtDateLong(etaDate)}</h1>
            <p style={{ margin: 0, color: '#64748b', fontSize: 15 }}>Track your package, request returns, manage replacements — all here.</p>
          </>
        ) : (
          <>
            <p style={{ margin: '0 0 4px', color: '#2563eb', fontWeight: 600, fontSize: 13, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Order History</p>
            <h1 style={{ margin: '0 0 8px', fontSize: 'clamp(20px, 4vw, 28px)', fontWeight: 700, color: '#0f172a', letterSpacing: '-0.02em' }}>Your Orders</h1>
            <p style={{ margin: 0, color: '#64748b', fontSize: 15 }}>Track, return, replace — everything you need is right here.</p>
          </>
        )}
      </div>

      {/* Main content */}
      <div style={{ maxWidth: 860, margin: '0 auto', padding: '24px 16px 48px' }}>

        {/* Filters row */}
        <div style={{ background: '#fff', borderRadius: 16, border: '1px solid #e5e7eb', padding: '16px 16px 0', marginBottom: 20 }}>
          {/* Tabs */}
          <div style={{ display: 'flex', gap: 4, overflowX: 'auto', paddingBottom: 16, scrollbarWidth: 'none' }}>
            {([['all', 'All Orders'], ['active', 'Active'], ['delivered', 'Delivered'], ['cancelled', 'Cancelled'], ['returns', 'Returns']] as [Tab, string][]).map(([t, label]) => (
              <button key={t} className="tab-btn" onClick={() => setTab(t)} style={{ padding: '8px 16px', borderRadius: 10, border: 'none', fontWeight: tab === t ? 600 : 500, fontSize: 14, cursor: 'pointer', whiteSpace: 'nowrap', fontFamily: 'inherit', background: tab === t ? '#eff6ff' : 'transparent', color: tab === t ? '#2563eb' : '#64748b', transition: 'all 0.15s' }}>
                {label}
                {t === 'all' && orders.length > 0 && <span style={{ marginLeft: 6, padding: '2px 7px', borderRadius: 20, background: tab === t ? '#dbeafe' : '#f1f5f9', fontSize: 12, fontWeight: 600 }}>{orders.length}</span>}
              </button>
            ))}
          </div>
          {/* Search + Sort */}
          <div style={{ display: 'flex', gap: 10, paddingBottom: 16, borderTop: '1px solid #f1f5f9', paddingTop: 12 }}>
            <div style={{ flex: 1, position: 'relative' }}>
              <svg style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by product or order ID…" style={{ ...inputStyle, paddingLeft: 40, fontSize: 14 }} />
            </div>
            <select value={sort} onChange={e => setSort(e.target.value as 'newest' | 'oldest')} style={{ ...inputStyle, width: 130, flexShrink: 0, fontSize: 14 }}>
              <option value="newest">Newest</option>
              <option value="oldest">Oldest</option>
            </select>
          </div>
        </div>

        {/* Orders list */}
        {ordersLoading ? (
          <>{[1,2,3].map(i => <SkeletonCard key={i} />)}</>
        ) : displayed.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '64px 24px', background: '#fff', borderRadius: 16, border: '1px solid #e5e7eb' }}>
            <div style={{ fontSize: 48, marginBottom: 16 }}>📦</div>
            <h3 style={{ margin: '0 0 8px', color: '#0f172a', fontSize: 18, fontWeight: 600 }}>
              {orders.length === 0 ? 'No orders found' : 'No orders match this filter'}
            </h3>
            <p style={{ margin: 0, color: '#94a3b8', fontSize: 15 }}>
              {orders.length === 0 ? 'Your order history will appear here.' : 'Try a different tab or clear your search.'}
            </p>
          </div>
        ) : (
          <div style={{ animation: 'fadeIn 0.3s ease' }}>
            {displayed.map(order => <OrderCard key={order.id} order={order} onAction={openModal} />)}
          </div>
        )}
      </div>

      {/* Modals */}
      {modal === 'return' && activeOrder && <ReturnModal order={activeOrder} onClose={closeModal} />}
      {modal === 'replace' && activeOrder && <ReplaceModal order={activeOrder} onClose={closeModal} />}
      {modal === 'cancel' && activeOrder && <CancelModal order={activeOrder} onClose={closeModal} onCancelled={handleCancelled} />}
      {modal === 'tracking' && activeOrder && <TrackingModal order={activeOrder} onClose={closeModal} />}
    </div>
  )
}
