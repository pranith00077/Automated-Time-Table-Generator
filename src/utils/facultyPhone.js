export function normalizeFacultyPhone(value) {
  const phone = String(value ?? '').trim()
  if (!phone) return null
  if (!/^\+?[0-9\s().-]+$/.test(phone)) {
    throw new Error('Enter a phone number using digits and optional +, spaces, parentheses, dots, or hyphens.')
  }
  const digitCount = phone.replace(/\D/g, '').length
  if (digitCount < 7 || digitCount > 15) {
    throw new Error('Phone number must contain between 7 and 15 digits.')
  }
  return phone
}
