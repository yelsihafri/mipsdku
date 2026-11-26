import cors from 'cors'
import express from 'express'
import { createProxyMiddleware } from 'http-proxy-middleware'

const defaultUrls = {
  productUrl: 'http://localhost:3000',
  cartUrl: 'http://localhost:3001',
  reviewUrl: 'http://localhost:3002',
}

function serviceUrl(baseUrl, path) {
  return `${baseUrl.replace(/\/+$/, '')}${path}`
}

export function createApp({
  productUrl = process.env.PRODUCT_URL ?? defaultUrls.productUrl,
  cartUrl = process.env.CART_URL ?? defaultUrls.cartUrl,
  reviewUrl = process.env.REVIEW_URL ?? defaultUrls.reviewUrl,
} = {}) {
  const app = express()

  app.use(cors())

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

  const routes = {
    '/products': productUrl,
    '/carts': cartUrl,
    '/reviews': reviewUrl,
  }

  for (const [path, target] of Object.entries(routes)) {
    app.use(
      createProxyMiddleware({
        target,
        changeOrigin: true,
        pathFilter: path,
      }),
    )
  }

  return app
}
