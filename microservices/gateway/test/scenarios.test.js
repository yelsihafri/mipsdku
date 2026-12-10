import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { after, before, beforeEach, describe, it } from 'node:test'
import { createChaos } from '../tools/chaos.js'
import { startStubs } from '../tools/stubs.js'

const GATEWAY_PORT = 18080
const PRODUCT_STUB_PORT = 4000
const REVIEW_STUB_PORT = 4002
const PRODUCT_CHAOS_PORT = 4100
const REVIEW_CHAOS_PORT = 4102
const TEST_SECRET = 'test-secret-yang-cukup-panjang-32-byte-0123456789abcdef'

let stubs
let productChaos
let reviewChaos

before(async () => {
  stubs = startStubs({ productPort: PRODUCT_STUB_PORT, reviewPort: REVIEW_STUB_PORT })
  productChaos = createChaos({ target: `http://127.0.0.1:${PRODUCT_STUB_PORT}`, port: PRODUCT_CHAOS_PORT })
  reviewChaos = createChaos({ target: `http://127.0.0.1:${REVIEW_STUB_PORT}`, port: REVIEW_CHAOS_PORT })
  await Promise.all([productChaos.start(), reviewChaos.start()])
})

beforeEach(() => {
  productChaos.set({ mode: 'ok' })
  reviewChaos.set({ mode: 'ok' })
})

after(async () => {
  await Promise.all([productChaos.stop(), reviewChaos.stop(), stubs.stop()])
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForGateway(baseUrl, child) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Gateway keluar lebih awal dengan kode ${child.exitCode}`)
    try {
      await fetch(`${baseUrl}/auth/me`)
      return
    } catch {
      await sleep(50)
    }
  }
  throw new Error('Gateway tidak siap tepat waktu')
}

async function withGateway(fn, envOverrides = {}) {
  const baseUrl = `http://127.0.0.1:${GATEWAY_PORT}`
  const child = spawn(process.execPath, ['index.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      PORT: String(GATEWAY_PORT),
      JWT_SECRET: TEST_SECRET,
      PRODUCT_URL: `http://127.0.0.1:${PRODUCT_CHAOS_PORT}`,
      REVIEW_URL: `http://127.0.0.1:${REVIEW_CHAOS_PORT}`,
      CART_URL: 'http://127.0.0.1:4199',
      ORDER_URL: 'http://127.0.0.1:4198',
      PROXY_TIMEOUT_MS: '500',
      UPSTREAM_TIMEOUT_MS: '200',
      UPSTREAM_RETRIES: '2',
      RETRY_BASE_MS: '30',
      RETRY_CAP_MS: '100',
      REQUEST_BUDGET_MS: '700',
      BREAKER_THRESHOLD: '3',
      BREAKER_RESET_MS: '700',
      STALE_MAX_MS: '5000',
      LOGIN_LIMIT: '50',
      ...envOverrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const api = {
    async request(path, options = {}) {
      const res = await fetch(`${baseUrl}${path}`, options)
      const body = await res.json().catch(() => null)
      return { status: res.status, headers: res.headers, body }
    },
    get(path, headers = {}) {
      return api.request(path, { headers })
    },
    async login(username, password = 'rahasia123') {
      const res = await api.request('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      })
      return res.body.data.token
    },
  }

  try {
    await waitForGateway(baseUrl, child)
    return await fn(api)
  } finally {
    child.kill()
    await new Promise((resolve) => child.once('exit', resolve))
  }
}

describe('proxy timeout and error handling', () => {
  it('meneruskan request normal dengan status 200', () =>
    withGateway(async (api) => {
      const res = await api.get('/products/1')
      assert.equal(res.status, 200)
      assert.equal(res.body.data.name, 'Kopi Arabika 250g')
    }))

  it('menjawab 504 ketika service diam melewati batas proxyTimeoutMs', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'slow', delayMs: 1200 })
      const res = await api.get('/products/1')
      assert.equal(res.status, 504)
      assert.deepEqual(res.body, { message: 'product-service terlalu lama menjawab' })
    }))

  it('menjawab 502 seketika ketika koneksi diputus oleh service', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'drop' })
      const res = await api.get('/products/1')
      assert.equal(res.status, 502)
      assert.deepEqual(res.body, { message: 'product-service sedang bermasalah' })
    }))

  it('menjawab 502 ketika service tujuan tidak ada yang mendengarkan', () =>
    withGateway(async (api) => {
      const token = await api.login('admin')
      const res = await api.get('/carts/1', { Authorization: `Bearer ${token}` })
      assert.equal(res.status, 502)
      assert.deepEqual(res.body, { message: 'cart-service sedang bermasalah' })
    }))
})

describe('circuit breaker via gateway', () => {
  it('terbuka setelah gagal berturut-turut, lalu menolak tanpa menyentuh service', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'drop' })
      for (let i = 0; i < 3; i++) assert.equal((await api.get('/products/1')).status, 502)
      assert.equal(productChaos.hits(), 3)

      const res = await api.get('/products/1')
      assert.equal(res.status, 503)
      assert.ok(Number(res.headers.get('retry-after')) >= 1)
      assert.match(res.body.message, /sedang tidak tersedia/)

      for (let i = 0; i < 5; i++) await api.get('/products/1')
      assert.equal(productChaos.hits(), 3)
    }))

  it('pulih kembali ke closed setelah resetMs lewat dan percobaan half-open berhasil', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'drop' })
      for (let i = 0; i < 3; i++) assert.equal((await api.get('/products/1')).status, 502)
      assert.equal((await api.get('/products/1')).status, 503)

      productChaos.set({ mode: 'ok' })
      await sleep(750)

      assert.equal((await api.get('/products/1')).status, 200)
      assert.equal((await api.get('/products/1')).status, 200)
    }))

  it('tidak membuka circuit breaker karena jawaban 404', () =>
    withGateway(async (api) => {
      for (let i = 0; i < 6; i++) {
        assert.equal((await api.get('/products/999')).status, 404)
      }
      assert.equal((await api.get('/products/1')).status, 200)
    }))

  it('/health/circuits hanya boleh diakses oleh admin dan menampilkan keadaan breaker', () =>
    withGateway(async (api) => {
      assert.equal((await api.get('/health/circuits')).status, 401)
      const budiToken = await api.login('budi')
      assert.equal((await api.get('/health/circuits', { Authorization: `Bearer ${budiToken}` })).status, 403)

      productChaos.set({ mode: 'drop' })
      for (let i = 0; i < 3; i++) await api.get('/products/1')

      const adminToken = await api.login('admin')
      const res = await api.get('/health/circuits', { Authorization: `Bearer ${adminToken}` })
      assert.equal(res.status, 200)
      const productState = res.body.data.find((item) => item.name === 'product-service')
      assert.equal(productState.state, 'open')
      assert.equal(productState.failures, 3)
      assert.ok(productState.retryAfterMs > 0)
    }))
})

describe('/catalog retry and fallback', () => {
  it('menggabungkan produk dan rating saat semua service sehat', () =>
    withGateway(async (api) => {
      const res = await api.get('/catalog')
      assert.equal(res.status, 200)
      assert.equal(res.body.data.length, 3)
      assert.deepEqual(res.body.data[0].rating, { average_rating: 4.5, total_reviews: 2 })
      assert.deepEqual(res.body.meta, { stale: false, degraded: [] })
    }))

  it('mengulang kegagalan sementara 503 pada review-service dan tetap berhasil', () =>
    withGateway(async (api) => {
      reviewChaos.set({ mode: 'failFirst', count: 2, status: 503 })
      const res = await api.get('/catalog')
      assert.equal(res.status, 200)
      assert.deepEqual(res.body.meta, { stale: false, degraded: [] })
      assert.equal(reviewChaos.hits(), 5)
    }))

  it('tidak mengulang status 500 dari product-service', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'fail', status: 500 })
      const res = await api.get('/catalog')
      assert.equal(res.status, 502)
      assert.equal(productChaos.hits(), 1)
    }))

  it('menghormati header Retry-After pada jawaban 429', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'failFirst', count: 1, status: 429, retryAfter: 1 })
      const started = Date.now()
      const res = await api.get('/catalog', {}, )
      const elapsed = Date.now() - started
      assert.equal(res.status, 200)
      assert.ok(elapsed >= 900, `Expected >= 900ms, got ${elapsed}ms`)
      assert.equal(productChaos.hits(), 2)
    }, { REQUEST_BUDGET_MS: '2000', UPSTREAM_TIMEOUT_MS: '500' }))

  it('melakukan degradasi anggun ketika review-service gagal dengan rating null dan meta.degraded', () =>
    withGateway(async (api) => {
      reviewChaos.set({ mode: 'fail', status: 503 })
      const first = await api.get('/catalog')
      assert.equal(first.status, 200)
      assert.equal(first.body.data.length, 3)
      assert.ok(first.body.data.every((p) => p.rating === null))
      assert.deepEqual(first.body.meta, { stale: false, degraded: ['review-service'] })
      const hitsAfterFirst = reviewChaos.hits()
      assert.ok(hitsAfterFirst <= 5)

      const second = await api.get('/catalog')
      assert.equal(second.status, 200)
      assert.equal(reviewChaos.hits(), hitsAfterFirst)
    }))

  it('memakai data cadangan (stale-while-error) saat product-service mati setelah pernah dimuat', () =>
    withGateway(async (api) => {
      assert.equal((await api.get('/catalog')).status, 200)

      productChaos.set({ mode: 'drop' })
      const res = await api.get('/catalog')
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('x-cache'), 'stale')
      assert.equal(res.body.data.length, 3)
      assert.deepEqual(res.body.meta, { stale: true, degraded: [] })
    }))

  it('mengembalikan 502 jika product-service mati sebelum ada data cadangan', () =>
    withGateway(async (api) => {
      productChaos.set({ mode: 'drop' })
      const res = await api.get('/catalog')
      assert.equal(res.status, 502)
      assert.deepEqual(res.body, { message: 'product-service sedang bermasalah' })
    }))

  it('mengembalikan 502 jika umur data cadangan sudah melewati STALE_MAX_MS', () =>
    withGateway(async (api) => {
      assert.equal((await api.get('/catalog')).status, 200)
      await sleep(150)

      productChaos.set({ mode: 'drop' })
      const res = await api.get('/catalog')
      assert.equal(res.status, 502)
    }, { STALE_MAX_MS: '80' }))
})
