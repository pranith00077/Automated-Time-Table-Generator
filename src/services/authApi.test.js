import assert from 'node:assert/strict'
import test from 'node:test'
import { getVerifiedApplicationIdentity } from './authApi.js'

test('application role is loaded from the authenticated backend identity endpoint', async () => {
  const originalFetch = globalThis.fetch
  let request
  globalThis.fetch = async (url, options) => {
    request = { url, options }
    return { ok: true, json: async () => ({ user_id: 'auth-user', role: 'faculty', faculty_id: 'faculty-row' }) }
  }
  try {
    const identity = await getVerifiedApplicationIdentity('supabase-access-token')
    assert.equal(identity.role, 'faculty')
    assert.equal(identity.faculty_id, 'faculty-row')
    assert.equal(request.url, 'http://localhost:8000/api/auth/me')
    assert.equal(request.options.headers.Authorization, 'Bearer supabase-access-token')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('unsupported and incomplete faculty identity responses are rejected', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ user_id: 'auth-user', role: 'faculty' }) })
  try {
    await assert.rejects(getVerifiedApplicationIdentity('token'), /verified faculty mapping/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('unmapped account access denial preserves HTTP 403 for clear login messaging', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: false, status: 403, json: async () => ({ detail: 'No mapping' }) })
  try {
    await assert.rejects(getVerifiedApplicationIdentity('token'), (error) => error.status === 403)
  } finally {
    globalThis.fetch = originalFetch
  }
})
