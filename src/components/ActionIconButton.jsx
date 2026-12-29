const icons = {
  edit: <><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/></>,
  delete: <><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 14H6L5 6"/><path d="M10 11v5M14 11v5"/></>,
  details: <><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></>,
  timetable: <><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M8 14h2M14 14h2M8 17h2M14 17h2"/></>,
  enable: <><path d="M12 3a9 9 0 1 0 9 9"/><path d="M12 7v5l3 2"/><path d="m16 4 2 2 4-4"/></>,
  disable: <><path d="M12 3a9 9 0 1 0 9 9"/><path d="M12 7v5l3 2"/><path d="m16 4 5 5"/><path d="m21 4-5 5"/></>,
}

export function ActionIconButton({ action, label, className = '', ...props }) {
  return <button
    type="button"
    className={`action-icon-button action-icon-${action} ${className}`.trim()}
    aria-label={label}
    title={label}
    {...props}
  >
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{icons[action]}</svg>
  </button>
}
