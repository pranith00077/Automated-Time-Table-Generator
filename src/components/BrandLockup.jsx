import { BRAND_LOGO, BRAND_NAME, BRAND_SUBTITLE } from '../branding.js'

export function BrandLockup({ className = '' }) {
  return <span className={`brand-lockup ${className}`.trim()}>
    <img className="brand-lockup-logo" src={BRAND_LOGO} alt="" aria-hidden="true" />
    <span className="brand-lockup-copy">
      <strong>{BRAND_NAME}</strong>
      <small>{BRAND_SUBTITLE}</small>
    </span>
  </span>
}
