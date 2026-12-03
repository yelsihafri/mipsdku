import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createServer } from 'node:http'
import jwt from 'jsonwebtoken'

const TEST_SECRET = 'test-secret-yang-cukup-panjang-32-byte-0123456789abcdef'

const productRequests = []
const cartRequests = []
const reviewRequests = []
const orderRequests = []

let productReply
let reviewStatusById
let gatewayServer
let productServer
let cartServer
let reviewServer
let orderServer
let gatewayUrl

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve(`http://127.0.0.1:${server.address().port}`)
    })
  })
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

function jsonResponse(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(payload))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => resolve(body))
    req.on('error', reject)
  })
}

async function loginAs(username, password = 'rahasia123') {
  const response = await fetch(`${gatewayUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  const payload = await response.json()
  return { status: response.status, payload }
}

before(async () => {
  process.env.JWT_SECRET = TEST_SECRET
  const { createApp } = await import('../app.js')

  productServer = createServer(async (req, res) => {
    const body = await readBody(req)

    if (req.url === '/products' && req.method === 'GET') {
      productRequests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      })
      return jsonResponse(res, productReply.status, productReply.payload)
    }

    productRequests.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body,
    })
    return jsonResponse(res, 200, { service: 'product', method: req.method, url: req.url, body })
  })

  cartServer = createServer(async (req, res) => {
    const body = await readBody(req)
    cartRequests.push({ method: req.method, url: req.url, headers: req.headers, body })
    return jsonResponse(res, 200, { service: 'cart', method: req.method, url: req.url, body })
  })

  reviewServer = createServer(async (req, res) => {
    const body = await readBody(req)
    reviewRequests.push({ method: req.method, url: req.url, headers: req.headers, body })

    const productId = req.url.match(/^\/reviews\/product\/(\d+)$/)?.[1]
    if (productId && reviewStatusById.has(Number(productId))) {
      const status = reviewStatusById.get(Number(productId))
      if (status !== 200) {
        return jsonResponse(res, status, { message: 'Review service error' })
      }

      return jsonResponse(res, 200, {
        data: { summary: { average_rating: 4.5, total_reviews: 2 } },
      })
    }

    return jsonResponse(res, 200, { service: 'review', method: req.method, url: req.url, body })
  })

  orderServer = createServer(async (req, res) => {
    const body = await readBody(req)
    orderRequests.push({ method: req.method, url: req.url, headers: req.headers, body })
    return jsonResponse(res, 200, { service: 'order', method: req.method, url: req.url, body })
  })

  const [productUrl, cartUrl, reviewUrl, orderUrl] = await Promise.all([
    listen(productServer),
    listen(cartServer),
    listen(reviewServer),
    listen(orderServer),
  ])

  gatewayServer = createApp({
    productUrl,
    cartUrl,
    reviewUrl,
    orderUrl,
    loginLimit: 50,
  }).listen(0, '127.0.0.1')

  await new Promise((resolve, reject) => {
    gatewayServer.once('error', reject)
    gatewayServer.once('listening', resolve)
  })

  gatewayUrl = `http://127.0.0.1:${gatewayServer.address().port}`
})

beforeEach(() => {
  productRequests.length = 0
  cartRequests.length = 0
  reviewRequests.length = 0
  orderRequests.length = 0
  productReply = {
    status: 200,
    payload: {
      data: [
        { id: 7, name: 'Produk satu' },
        { id: 8, name: 'Produk dua' },
      ],
    },
  }
  reviewStatusById = new Map([
    [7, 200],
    [8, 503],
  ])
})

after(async () => {
  await Promise.all([
    close(gatewayServer),
    close(productServer),
    close(cartServer),
    close(reviewServer),
    close(orderServer),
  ])
})

test('answers CORS preflight before proxying the request', async () => {
  const response = await fetch(`${gatewayUrl}/carts`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://localhost:5173',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Authorization, Content-Type',
    },
  })

  assert.equal(response.status, 204)
  assert.equal(response.headers.get('access-control-allow-origin'), '*')
  assert.deepEqual(cartRequests, [])
})

test('aggregates ratings and keeps products when the review service fails', async () => {
  const response = await fetch(`${gatewayUrl}/catalog`)

  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    message: 'Berhasil mengambil katalog',
    data: [
      {
        id: 7,
        name: 'Produk satu',
        rating: { average_rating: 4.5, total_reviews: 2 },
      },
      { id: 8, name: 'Produk dua', rating: null },
    ],
  })
  assert.deepEqual(
    reviewRequests.map((request) => request.url).sort(),
    ['/reviews/product/7', '/reviews/product/8'],
  )
})

test('returns a gateway error when the product service responds unsuccessfully', async () => {
  productReply = { status: 500, payload: { message: 'Product service error' } }

  const response = await fetch(`${gatewayUrl}/catalog`)

  assert.equal(response.status, 502)
  assert.deepEqual(await response.json(), {
    message: 'Product service mengembalikan error',
  })
  assert.deepEqual(reviewRequests, [])
})

test('login returns JWT and user profile, and rejects bad credentials', async () => {
  const ok = await loginAs('budi', 'rahasia123')
  assert.equal(ok.status, 200)
  assert.equal(ok.payload.message, 'Login berhasil')
  assert.deepEqual(ok.payload.data.user, { id: 1, name: 'Budi Santoso', role: 'customer' })
  assert.equal(typeof ok.payload.data.token, 'string')

  const wrongPass = await loginAs('budi', 'salah')
  assert.equal(wrongPass.status, 401)
  assert.deepEqual(wrongPass.payload, { message: 'Username atau password salah' })

  const unknownUser = await loginAs('tidakada', 'salah')
  assert.equal(unknownUser.status, 401)
  assert.deepEqual(unknownUser.payload, { message: 'Username atau password salah' })
})

test('/auth/me validates token, expired token, and malformed token', async () => {
  const noToken = await fetch(`${gatewayUrl}/auth/me`)
  assert.equal(noToken.status, 401)
  assert.equal(noToken.headers.get('www-authenticate'), 'Bearer')
  assert.deepEqual(await noToken.json(), { message: 'Silakan login terlebih dahulu' })

  const badToken = await fetch(`${gatewayUrl}/auth/me`, {
    headers: { Authorization: 'Bearer sampah' },
  })
  assert.equal(badToken.status, 401)
  assert.deepEqual(await badToken.json(), { message: 'Token tidak valid' })

  const expiredToken = jwt.sign({ role: 'customer', name: 'Budi Santoso' }, TEST_SECRET, {
    algorithm: 'HS256',
    subject: '1',
    issuer: 'toko-gateway',
    expiresIn: '-10s',
  })
  const expiredRes = await fetch(`${gatewayUrl}/auth/me`, {
    headers: { Authorization: `Bearer ${expiredToken}` },
  })
  assert.equal(expiredRes.status, 401)
  assert.deepEqual(await expiredRes.json(), { message: 'Sesi sudah berakhir, silakan login lagi' })

  const { payload } = await loginAs('budi')
  const okRes = await fetch(`${gatewayUrl}/auth/me`, {
    headers: { Authorization: `Bearer ${payload.data.token}` },
  })
  assert.equal(okRes.status, 200)
  assert.deepEqual(await okRes.json(), {
    message: 'Berhasil mengambil profil',
    data: { id: 1, role: 'customer', name: 'Budi Santoso' },
  })
})

test('strips spoofed identity headers and forwards verified headers', async () => {
  const spoofRes = await fetch(`${gatewayUrl}/products`, {
    headers: { 'X-User-Id': '99', 'X-User-Role': 'admin' },
  })
  assert.equal(spoofRes.status, 200)
  assert.equal(productRequests[0].headers['x-user-id'], undefined)
  assert.equal(productRequests[0].headers['x-user-role'], undefined)

  const { payload } = await loginAs('budi')
  const authedRes = await fetch(`${gatewayUrl}/products`, {
    headers: {
      Authorization: `Bearer ${payload.data.token}`,
      'X-User-Id': '99',
      'X-User-Role': 'admin',
    },
  })
  assert.equal(authedRes.status, 200)
  assert.equal(productRequests[1].headers['x-user-id'], '1')
  assert.equal(productRequests[1].headers['x-user-role'], 'customer')
  assert.equal(productRequests[1].headers['authorization'], undefined)
})

test('enforces access rules, ownership, admin privileges, and default deny', async () => {
  const { payload: budiLogin } = await loginAs('budi')
  const { payload: adminLogin } = await loginAs('admin')
  const budiToken = budiLogin.data.token
  const adminToken = adminLogin.data.token

  // Public route works even with expired token
  const expiredToken = jwt.sign({ role: 'customer', name: 'Budi' }, TEST_SECRET, {
    algorithm: 'HS256',
    subject: '1',
    issuer: 'toko-gateway',
    expiresIn: '-5s',
  })
  const pubRes = await fetch(`${gatewayUrl}/products`, {
    headers: { Authorization: `Bearer ${expiredToken}` },
  })
  assert.equal(pubRes.status, 200)

  // Unauthenticated access to protected route -> 401
  const noAuthCart = await fetch(`${gatewayUrl}/carts/1`)
  assert.equal(noAuthCart.status, 401)

  // Customer reading own cart -> 200
  const ownCart = await fetch(`${gatewayUrl}/carts/1`, {
    headers: { Authorization: `Bearer ${budiToken}` },
  })
  assert.equal(ownCart.status, 200)

  // Customer reading someone else's cart -> 403
  const otherCart = await fetch(`${gatewayUrl}/carts/2`, {
    headers: { Authorization: `Bearer ${budiToken}` },
  })
  assert.equal(otherCart.status, 403)
  assert.deepEqual(await otherCart.json(), {
    message: 'Kamu tidak boleh mengakses data milik user lain',
  })

  // Customer posting to someone else's cart -> 403
  const otherCartPost = await fetch(`${gatewayUrl}/carts`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${budiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ user_id: 2, product_id: 1, quantity: 1 }),
  })
  assert.equal(otherCartPost.status, 403)

  // Customer posting to own cart -> 200 and body forwarded intact
  const ownCartPost = await fetch(`${gatewayUrl}/carts`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${budiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ user_id: 1, product_id: 1, quantity: 2 }),
  })
  assert.equal(ownCartPost.status, 200)
  assert.equal(cartRequests.at(-1).body, '{"user_id":1,"product_id":1,"quantity":2}')

  // Customer deleting product -> 403
  const budiDelete = await fetch(`${gatewayUrl}/products/1`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${budiToken}` },
  })
  assert.equal(budiDelete.status, 403)
  assert.deepEqual(await budiDelete.json(), {
    message: 'Hanya admin yang boleh melakukan ini',
  })

  // Admin deleting product -> 200
  const adminDelete = await fetch(`${gatewayUrl}/products/1`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  })
  assert.equal(adminDelete.status, 200)

  // Admin reading any cart -> 200
  const adminCart = await fetch(`${gatewayUrl}/carts/2`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  })
  assert.equal(adminCart.status, 200)

  // Order routes protected & proxied
  const ownOrderPost = await fetch(`${gatewayUrl}/orders`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${budiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ user_id: 1 }),
  })
  assert.equal(ownOrderPost.status, 200)
  assert.equal(orderRequests.at(-1).url, '/orders')

  // Unknown route -> 404 (default deny)
  const unknown = await fetch(`${gatewayUrl}/admin`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  })
  assert.equal(unknown.status, 404)
  assert.deepEqual(await unknown.json(), { message: 'Rute tidak ditemukan' })

  // Path traversal attempt -> 404
  const tamperedToken = (() => {
    const [h, p, s] = budiToken.split('.')
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString())
    payload.role = 'admin'
    return [h, Buffer.from(JSON.stringify(payload)).toString('base64url'), s].join('.')
  })()
  const tamperedRes = await fetch(`${gatewayUrl}/products/1`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${tamperedToken}` },
  })
  assert.equal(tamperedRes.status, 401)

  // Token signed with wrong secret -> 401
  const wrongSecretToken = jwt.sign(
    { role: 'admin' },
    'secret-lain-yang-cukup-panjang-123456',
    { subject: '3', issuer: 'toko-gateway', expiresIn: '5m' },
  )
  const wrongSecretRes = await fetch(`${gatewayUrl}/products/1`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${wrongSecretToken}` },
  })
  assert.equal(wrongSecretRes.status, 401)

  // Token signed with HS512 -> 401 (only HS256 allowed)
  const hs512Token = jwt.sign(
    { role: 'admin', name: 'Admin Palsu' },
    TEST_SECRET,
    { algorithm: 'HS512', subject: '3', issuer: 'toko-gateway', expiresIn: '5m' },
  )
  const hs512Res = await fetch(`${gatewayUrl}/products/1`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${hs512Token}` },
  })
  assert.equal(hs512Res.status, 401)
})

test('rate limits repeated login attempts with 429', async () => {
  const { createApp } = await import('../app.js')
  const limitedServer = createApp({ loginLimit: 2 }).listen(0, '127.0.0.1')
  await new Promise((resolve) => limitedServer.once('listening', resolve))
  const limitedUrl = `http://127.0.0.1:${limitedServer.address().port}`

  try {
    for (let i = 0; i < 2; i++) {
      const res = await fetch(`${limitedUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'budi', password: 'salah' }),
      })
      assert.equal(res.status, 401)
    }

    const blocked = await fetch(`${limitedUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'budi', password: 'salah' }),
    })
    assert.equal(blocked.status, 429)
    assert.deepEqual(await blocked.json(), {
      message: 'Terlalu banyak percobaan login, coba lagi sebentar lagi',
    })
  } finally {
    await close(limitedServer)
  }
})
