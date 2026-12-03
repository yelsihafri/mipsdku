import { request } from './http'

const BASE_URL =
  import.meta.env.VITE_ORDER_URL ?? 'http://localhost:3003/api'

export const login = (credentials) =>
  request(BASE_URL, '/login', {
    method: 'POST',
    body: credentials,
  })

export const register = (details) =>
  request(BASE_URL, '/register', {
    method: 'POST',
    body: details,
  })

export const checkout = (userId, token) =>
  request(BASE_URL, '/orders', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: { user_id: userId },
  })
