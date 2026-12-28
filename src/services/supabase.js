import { createClient } from '@supabase/supabase-js'

const viteEnv = import.meta.env ?? {}
const runtimeEnv = globalThis.process?.env ?? {}
const supabaseUrl = (viteEnv.VITE_SUPABASE_URL ?? runtimeEnv.VITE_SUPABASE_URL)?.trim()
const supabasePublishableKey = (viteEnv.VITE_SUPABASE_PUBLISHABLE_KEY ?? runtimeEnv.VITE_SUPABASE_PUBLISHABLE_KEY)?.trim()

const missingVariables = [
  ['VITE_SUPABASE_URL', supabaseUrl],
  ['VITE_SUPABASE_PUBLISHABLE_KEY', supabasePublishableKey],
]
  .filter(([, value]) => !value)
  .map(([name]) => name)

if (missingVariables.length > 0) {
  throw new Error(
    `Missing required Supabase environment variable(s): ${missingVariables.join(', ')}. ` +
      'Add them to the root .env file and restart the Vite development server.',
  )
}

let parsedUrl
try {
  parsedUrl = new URL(supabaseUrl)
} catch {
  throw new Error('VITE_SUPABASE_URL must be a valid absolute URL.')
}

if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
  throw new Error('VITE_SUPABASE_URL must use the http:// or https:// protocol.')
}

export const supabase = createClient(supabaseUrl, supabasePublishableKey)
