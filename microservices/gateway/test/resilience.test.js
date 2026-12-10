import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CircuitOpenError, UpstreamError, describeFailure } from '../failures.js'
import { backoffDelay, createBreaker, retry } from '../resilience.js'
import { isRetryable, isServiceFailure } from '../upstream.js'

const failing = (times, errorFactory = (n) => new Error(`fail #${n}`)) => {
  let count = 0
  return {
    calls: () => count,
    task: async () => {
      count++
      if (count <= times) throw errorFactory(count)
      return `ok-${count}`
    },
  }
}

const base = {
  retries: 2,
  baseMs: 100,
  capMs: 1000,
  random: () => 0.5,
}

describe('backoffDelay', () => {
  it('menghitung full jitter dalam rentang [0, ceiling)', () => {
    assert.equal(backoffDelay(0, { baseMs: 100, capMs: 1000 }, () => 0.5), 50)
    assert.equal(backoffDelay(1, { baseMs: 100, capMs: 1000 }, () => 0.5), 100)
    assert.equal(backoffDelay(2, { baseMs: 100, capMs: 1000 }, () => 0.5), 200)
  })

  it('membatasi ceiling sesuai capMs', () => {
    assert.equal(backoffDelay(5, { baseMs: 100, capMs: 1000 }, () => 0.5), 500)
    assert.equal(backoffDelay(10, { baseMs: 100, capMs: 400 }, () => 0.99), 396)
  })

  it('mengembalikan 0 ketika random() menghasilkan 0', () => {
    assert.equal(backoffDelay(3, { baseMs: 100, capMs: 1000 }, () => 0), 0)
  })
})

describe('retry', () => {
  it('langsung mengembalikan hasil tanpa menunggu kalau percobaan pertama berhasil', async () => {
    const waits = []
    const result = await retry(async () => 'ok', {
      ...base,
      wait: async (ms) => waits.push(ms),
    })
    assert.equal(result, 'ok')
    assert.deepEqual(waits, [])
  })

  it('mengulang kegagalan sementara lalu berhasil', async () => {
    const waits = []
    const { task, calls } = failing(2)
    const result = await retry(task, {
      ...base,
      wait: async (ms) => waits.push(ms),
    })
    assert.equal(result, 'ok-3')
    assert.equal(calls(), 3)
    assert.deepEqual(waits, [50, 100])
  })

  it('melempar error terakhir setelah jatah percobaan habis', async () => {
    const waits = []
    const { task, calls } = failing(10)
    await assert.rejects(
      retry(task, {
        ...base,
        wait: async (ms) => waits.push(ms),
      }),
      /fail #3/,
    )
    assert.equal(calls(), 3)
    assert.deepEqual(waits, [50, 100])
  })

  it('tidak mengulang kalau shouldRetry mengembalikan false', async () => {
    const waits = []
    const { task, calls } = failing(5)
    await assert.rejects(
      retry(task, {
        ...base,
        shouldRetry: () => false,
        wait: async (ms) => waits.push(ms),
      }),
      /fail #1/,
    )
    assert.equal(calls(), 1)
    assert.deepEqual(waits, [])
  })

  it('menghormati Retry-After ketika lebih besar dari backoff', async () => {
    const waits = []
    const err = new UpstreamError('rate limited', { service: 'review-service', status: 429, code: 'HTTP', retryAfterMs: 300 })
    const { task } = failing(1, () => err)
    await retry(task, {
      ...base,
      wait: async (ms) => waits.push(ms),
    })
    assert.deepEqual(waits, [300])
  })

  it('memakai backoff ketika lebih besar dari Retry-After', async () => {
    const waits = []
    const err = new UpstreamError('rate limited', { service: 'review-service', status: 429, code: 'HTTP', retryAfterMs: 10 })
    const { task } = failing(1, () => err)
    await retry(task, {
      ...base,
      wait: async (ms) => waits.push(ms),
    })
    assert.deepEqual(waits, [50])
  })

  it('berhenti lebih awal kalau sisa anggaran tidak cukup untuk menunggu', async () => {
    let clock = 0
    const waits = []
    const { task, calls } = failing(10)
    await assert.rejects(
      retry(task, {
        ...base,
        budgetMs: 40,
        now: () => clock,
        wait: async (ms) => {
          waits.push(ms)
          clock += ms
        },
      }),
    )
    assert.equal(calls(), 1)
    assert.deepEqual(waits, [])
  })

  it('meneruskan attempt dan remainingMs yang akurat ke task', async () => {
    let clock = 1000
    const seen = []
    await assert.rejects(
      retry(
        async ({ attempt, remainingMs }) => {
          seen.push({ attempt, remainingMs })
          clock += 20
          throw new Error('boom')
        },
        {
          ...base,
          budgetMs: 250,
          now: () => clock,
          wait: async (ms) => {
            clock += ms
          },
        },
      ),
    )
    assert.deepEqual(seen, [
      { attempt: 0, remainingMs: 250 },
      { attempt: 1, remainingMs: 180 },
      { attempt: 2, remainingMs: 60 },
    ])
  })
})

describe('createBreaker', () => {
  it('mulai dalam keadaan closed dan menghapus hitungan gagal setelah berhasil', async () => {
    const breaker = createBreaker({ name: 'product-service', failureThreshold: 3 })
    assert.deepEqual(breaker.snapshot(), { name: 'product-service', state: 'closed', failures: 0, retryAfterMs: 0 })

    await assert.rejects(breaker.execute(async () => { throw new Error('err') }))
    await assert.rejects(breaker.execute(async () => { throw new Error('err') }))
    assert.equal(breaker.snapshot().failures, 2)

    await breaker.execute(async () => 'ok')
    assert.deepEqual(breaker.snapshot(), { name: 'product-service', state: 'closed', failures: 0, retryAfterMs: 0 })
  })

  it('terbuka setelah mencapai failureThreshold dan menolak langsung tanpa memanggil task', async () => {
    let clock = 1000
    const breaker = createBreaker({ name: 'product-service', failureThreshold: 3, resetMs: 5000, now: () => clock })

    for (let i = 0; i < 3; i++) {
      await assert.rejects(breaker.execute(async () => { throw new Error('down') }))
    }
    assert.deepEqual(breaker.snapshot(), { name: 'product-service', state: 'open', failures: 3, retryAfterMs: 5000 })

    let called = false
    await assert.rejects(
      breaker.execute(async () => {
        called = true
      }),
      (err) => err instanceof CircuitOpenError && err.service === 'product-service' && err.retryAfterMs === 5000,
    )
    assert.equal(called, false)
  })

  it('tidak menghitung error bukan salah service sebagai kegagalan', async () => {
    const breaker = createBreaker({
      name: 'product-service',
      failureThreshold: 2,
      isFailure: isServiceFailure,
    })

    const notFound = new UpstreamError('not found', { service: 'product-service', status: 404, code: 'HTTP' })
    for (let i = 0; i < 5; i++) {
      await assert.rejects(breaker.execute(async () => { throw notFound }))
    }
    assert.equal(breaker.snapshot().state, 'closed')
    assert.equal(breaker.snapshot().failures, 0)
  })

  it('pindah ke half-open setelah resetMs lalu menutup kembali kalau percobaan berhasil', async () => {
    let clock = 0
    const breaker = createBreaker({ name: 'review-service', failureThreshold: 2, resetMs: 1000, now: () => clock })

    for (let i = 0; i < 2; i++) {
      await assert.rejects(breaker.execute(async () => { throw new Error('down') }))
    }
    assert.equal(breaker.snapshot().state, 'open')

    clock = 1000
    const result = await breaker.execute(async () => 'recovered')
    assert.equal(result, 'recovered')
    assert.deepEqual(breaker.snapshot(), { name: 'review-service', state: 'closed', failures: 0, retryAfterMs: 0 })
  })

  it('hanya mengizinkan satu request percobaan di half-open', async () => {
    let clock = 0
    const breaker = createBreaker({ name: 'review-service', failureThreshold: 1, resetMs: 1000, now: () => clock })

    await assert.rejects(breaker.execute(async () => { throw new Error('down') }))
    clock = 1000

    assert.equal(breaker.tryAcquire(), true)
    assert.equal(breaker.tryAcquire(), false)
    breaker.recordSuccess()
    assert.equal(breaker.snapshot().state, 'closed')
  })

  it('kembali ke open dengan jeda baru kalau percobaan half-open gagal', async () => {
    let clock = 0
    const breaker = createBreaker({ name: 'review-service', failureThreshold: 1, resetMs: 1000, now: () => clock })

    await assert.rejects(breaker.execute(async () => { throw new Error('down') }))
    clock = 1000
    await assert.rejects(breaker.execute(async () => { throw new Error('still down') }))
    assert.deepEqual(breaker.snapshot(), { name: 'review-service', state: 'open', failures: 1, retryAfterMs: 1000 })

    clock = 1500
    await assert.rejects(breaker.execute(async () => 'never'), CircuitOpenError)
  })

  it('mengembalikan jatah percobaan ketika release() dipanggil saat half-open', () => {
    let clock = 0
    const breaker = createBreaker({ name: 'product-service', failureThreshold: 1, resetMs: 1000, now: () => clock })

    assert.equal(breaker.tryAcquire(), true)
    breaker.recordFailure()
    clock = 1000

    assert.equal(breaker.tryAcquire(), true)
    assert.equal(breaker.tryAcquire(), false)
    breaker.release()
    assert.equal(breaker.tryAcquire(), true)
  })

  it('mengabaikan recordSuccess terlambat ketika breaker sudah open', () => {
    let clock = 0
    const breaker = createBreaker({ name: 'product-service', failureThreshold: 1, resetMs: 1000, now: () => clock })

    breaker.recordFailure()
    assert.equal(breaker.snapshot().state, 'open')
    breaker.recordSuccess()
    assert.equal(breaker.snapshot().state, 'open')
  })
})

describe('failures and upstream helpers', () => {
  it('describeFailure memetakan CircuitOpenError menjadi 503 dengan header Retry-After', () => {
    const desc = describeFailure(new CircuitOpenError('review-service', 1200))
    assert.deepEqual(desc, {
      status: 503,
      headers: { 'Retry-After': '2' },
      message: 'review-service sedang tidak tersedia, coba lagi sebentar lagi',
    })
  })

  it('describeFailure memetakan UpstreamError TIMEOUT ke 504 dan selain itu ke 502', () => {
    const timeoutDesc = describeFailure(new UpstreamError('timeout', { service: 'product-service', code: 'TIMEOUT' }))
    assert.equal(timeoutDesc.status, 504)
    assert.match(timeoutDesc.message, /terlalu lama menjawab/)

    const netDesc = describeFailure(new UpstreamError('drop', { service: 'cart-service', code: 'NETWORK' }))
    assert.equal(netDesc.status, 502)
    assert.match(netDesc.message, /sedang bermasalah/)
  })

  it('describeFailure mengembalikan null untuk error biasa', () => {
    assert.equal(describeFailure(new Error('lainnya')), null)
  })

  it('isServiceFailure hanya menghitung status 0 dan 5xx', () => {
    assert.equal(isServiceFailure(new UpstreamError('net', { service: 'p', status: 0 })), true)
    assert.equal(isServiceFailure(new UpstreamError('500', { service: 'p', status: 500 })), true)
    assert.equal(isServiceFailure(new UpstreamError('503', { service: 'p', status: 503 })), true)
    assert.equal(isServiceFailure(new UpstreamError('404', { service: 'p', status: 404 })), false)
    assert.equal(isServiceFailure(new UpstreamError('429', { service: 'p', status: 429 })), false)
  })

  it('isRetryable hanya mengulang kegagalan jaringan dan status sementara', () => {
    for (const status of [0, 408, 429, 502, 503, 504]) {
      assert.equal(isRetryable(new UpstreamError('err', { service: 'p', status })), true)
    }
    for (const status of [400, 404, 422, 500]) {
      assert.equal(isRetryable(new UpstreamError('err', { service: 'p', status })), false)
    }
  })
})
