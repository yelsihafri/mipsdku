import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createServer } from 'node:http'
import { createApp } from '../app.js'

const productRequests = []
const cartRequests = []
const reviewRequests = []

let productReply
let reviewStatusById
let gatewayServer
let productServer
let cartServer
let reviewServer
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

before(async () => {
  productServer = createServer(async (req, res) => {
    const body = await readBody(req)

    if (req.url === '/products') {
      return jsonResponse(res, productReply.status, productReply.payload)
    }

    productRequests.push({ method: req.method, url: req.url, body })
    return jsonResponse(res, 200, { service: 'product', method: req.method, url: req.url, body })
  })

  cartServer = createServer(async (req, res) => {
    const body = await readBody(req)
    cartRequests.push({ method: req.method, url: req.url, body })
    return jsonResponse(res, 200, { service: 'cart', method: req.method, url: req.url, body })
  })

  reviewServer = createServer(async (req, res) => {
    const body = await readBody(req)
    reviewRequests.push({ method: req.method, url: req.url, body })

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

  const [productUrl, cartUrl, reviewUrl] = await Promise.all([
    listen(productServer),
    listen(cartServer),
    listen(reviewServer),
  ])

  gatewayServer = createApp({ productUrl, cartUrl, reviewUrl }).listen(
    0,
    '127.0.0.1',
  )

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
  ])
})

test('proxies requests without changing their paths, methods, or bodies', async () => {
  const response = await fetch(`${gatewayUrl}/products/42?details=true`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:5173',
    },
    body: JSON.stringify({ name: 'Mouse' }),
  })

  assert.equal(response.status, 200)
  assert.equal(response.headers.get('access-control-allow-origin'), '*')
  assert.deepEqual(await response.json(), {
    service: 'product',
    method: 'POST',
    url: '/products/42?details=true',
    body: '{"name":"Mouse"}',
  })
  assert.deepEqual(productRequests, [
    { method: 'POST', url: '/products/42?details=true', body: '{"name":"Mouse"}' },
  ])

  const cartResponse = await fetch(`${gatewayUrl}/carts/3`)
  assert.equal((await cartResponse.json()).service, 'cart')
  assert.equal(cartRequests[0].url, '/carts/3')

  const reviewResponse = await fetch(`${gatewayUrl}/reviews/abc`)
  assert.equal((await reviewResponse.json()).service, 'review')
  assert.equal(reviewRequests[0].url, '/reviews/abc')
})

test('answers CORS preflight before proxying the request', async () => {
  const response = await fetch(`${gatewayUrl}/carts`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'http://localhost:5173',
      'Access-Control-Request-Method': 'POST',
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
