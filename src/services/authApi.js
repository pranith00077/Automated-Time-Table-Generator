const apiBaseUrl = (import.meta.env?.VITE_API_BASE_URL || 'http://localhost:8000').replace(/\/$/, '')

export async function getVerifiedApplicationIdentity(accessToken) {
  if (!accessToken) throw new Error('Sign in to continue.')
  const response = await fetch(`${apiBaseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  let identity
  try {
    identity = await response.json()
  } catch {
    throw new Error(`Identity API returned an unreadable response (HTTP ${response.status}).`)
  }
  if (!response.ok) {
    const error = new Error(typeof identity.detail === 'string' ? identity.detail : `Identity verification failed (HTTP ${response.status}).`)
    error.status = response.status
    throw error
  }
  if (!['administrator', 'faculty'].includes(identity.role) || !identity.user_id) {
    throw new Error('The identity service returned an unsupported application role.')
  }
  if (identity.role === 'faculty' && !identity.faculty_id) {
    throw new Error('The identity service did not return the verified faculty mapping.')
  }
  return identity
}
