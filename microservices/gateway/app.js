import cors from 'cors'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import { createProxyMiddleware, fixRequestBody } from 'http-proxy-middleware'
import { authenticate, login, rejectUnauthenticated } from './auth.js'
import { authorize } from './policy.js'

const defaultUrls = {
  productUrl: 'http://localhost:3000',
  cartUrl: 'http://localhost:3001',
  reviewUrl: 'http://localhost:3002',
  orderUrl: 'http://localhost:3003',
}

function serviceUrl(baseUrl, path) {
  return `${baseUrl.replace(/\/+$/, '')}${path}`
}

// Sebelum diteruskan, buang header identitas dari client, lalu isi dengan
// identitas yang sudah diverifikasi gateway.
function forwardIdentity(proxyReq, req) {
  proxyReq.removeHeader('authorization')
  proxyReq.removeHeader('x-user-id')
  proxyReq.removeHeader('x-user-role')

  if (req.user) {
    proxyReq.setHeader('X-User-Id', String(req.user.id))
    proxyReq.setHeader('X-User-Role', req.user.role)
  }

  // Kalau body sudah dibaca gateway, kirim ulang ke service.
  fixRequestBody(proxyReq, req)
}

export function createApp({
  productUrl = process.env.PRODUCT_URL ?? defaultUrls.productUrl,
  cartUrl = process.env.CART_URL ?? defaultUrls.cartUrl,
  reviewUrl = process.env.REVIEW_URL ?? defaultUrls.reviewUrl,
  orderUrl = process.env.ORDER_URL ?? defaultUrls.orderUrl,
  loginLimit = Number(process.env.LOGIN_LIMIT ?? 10),
} = {}) {
  const app = express()

  app.use(cors())

  // Endpoint katalog dari panduan sebelumnya, terbuka untuk umum.
  app.get('/catalog', async (_req, res) => {
    let productResponse

    try {
      productResponse = await fetch(serviceUrl(productUrl, '/products'))
    } catch (error) {
      console.error('Product service tidak dapat dihubungi:', error)
      return res.status(503).json({
        message: 'Product service tidak dapat dihubungi, coba lagi nanti',
      })
    }

    if (!productResponse.ok) {
      return res.status(502).json({
        message: 'Product service mengembalikan error',
      })
    }

    let products

    try {
      const payload = await productResponse.json()
      products = payload.data
    } catch {
      return res.status(502).json({
        message: 'Product service mengembalikan respons tidak valid',
      })
    }

    if (!Array.isArray(products)) {
      return res.status(502).json({
        message: 'Product service mengembalikan respons tidak valid',
      })
    }

    const catalog = await Promise.all(
      products.map(async (product) => {
        try {
          const reviewResponse = await fetch(
            serviceUrl(reviewUrl, `/reviews/product/${product.id}`),
          )

          if (!reviewResponse.ok) {
            throw new Error(`Review service merespons ${reviewResponse.status}`)
          }

          const payload = await reviewResponse.json()

          return {
            ...product,
            rating: payload.data?.summary ?? null,
          }
        } catch (error) {
          console.warn(
            `Rating untuk produk ${product.id} tidak tersedia:`,
            error,
          )

          return {
            ...product,
            rating: null,
          }
        }
      }),
    )

    return res.json({
      message: 'Berhasil mengambil katalog',
      data: catalog,
    })
  })

  // Login dan profil dijawab oleh gateway sendiri, bukan diteruskan ke service.
  const loginLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: loginLimit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { message: 'Terlalu banyak percobaan login, coba lagi sebentar lagi' },
  })

  app.post('/auth/login', loginLimiter, express.json(), login)

  app.get('/auth/me', authenticate, (req, res) => {
    if (!req.user) return rejectUnauthenticated(req, res)
    res.json({ message: 'Berhasil mengambil profil', data: req.user })
  })

  // Semua request lainnya: baca token, lalu periksa aturan akses.
  app.use(authenticate)
  app.use(authorize)

  const routes = {
    '/products': productUrl,
    '/carts': cartUrl,
    '/reviews': reviewUrl,
    '/orders': orderUrl,
  }

  for (const [path, target] of Object.entries(routes)) {
    app.use(
      createProxyMiddleware({
        target,
        changeOrigin: true,
        pathFilter: path,
        on: { proxyReq: forwardIdentity },
      }),
    )
  }

  app.use((error, req, res, next) => {
    if (error.type === 'entity.parse.failed') {
      return res.status(400).json({ message: 'Body request harus berupa JSON yang valid' })
    }
    console.error(error)
    res.status(500).json({ message: 'Terjadi kesalahan di gateway' })
  })

  return app
}
