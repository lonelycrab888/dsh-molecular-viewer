import React from 'react'

export const zh = navigator.language.toLowerCase().startsWith('zh')
export const t = (chinese, english) => zh ? chinese : english

const paths = {
  sidebar: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM14 4v16',
  chat: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2ZM8 9h8M8 13h5',
  expand: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
  shrink: 'M10 4v6H4m16 0h-6V4M4 14h6v6m4 0v-6h6',
  up: 'm6 15 6-6 6 6',
  down: 'm6 9 6 6 6-6',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  close: 'M6 6l12 12M6 18 18 6',
  measure: 'm3 15 12-12a1.4 1.4 0 0 1 2 0l4 4a1.4 1.4 0 0 1 0 2L9 21a1.4 1.4 0 0 1-2 0l-4-4a1.4 1.4 0 0 1 0-2ZM7 11l3 3m1-7 2 2m2-6 3 3',
  examples: 'M4 3.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Zm11 0h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Zm-11 10h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Zm11 0h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1Z',
  send: 'M12 20V4m-7 7 7-7 7 7',
  retry: 'M3 4v6h6M3.5 10A8.7 8.7 0 1 1 6 18.5',
  upload: 'M12 15V3m-5 5 5-5 5 5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  copy: 'M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Zm-6 8a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2',
  check: 'm4 12 5 5 11-11',
  alert: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18ZM12 7.5v5M12 16h.01',
  pointer: 'M4 3.5 20 10l-7 2.5L10.5 20Zm9 10 7 7',
  mouse: 'M12 2.5c-4.5 0-7 3.2-7 7v5c0 3.8 2.5 7 7 7s7-3.2 7-7v-5c0-3.8-2.5-7-7-7Zm0 4V10',
  reset: 'M4 9h11a5 5 0 0 1 0 10H9M9 4 4 9l5 5',
  loader: 'M12 3a9 9 0 1 1-9 9',
}

export function Icon({ name, size = 16 }) {
  return <svg className={`mv-glyph mv-glyph-${name}`} width={size} height={size} viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>
}

export function MoleculeMark() {
  return <span className="mv-mark" aria-hidden="true">
    <svg width="24" height="24" viewBox="0 0 28 28" fill="none">
      <path d="m6 8 8 7 7-10m-7 10 9 5m-9-5-6 8" stroke="currentColor" strokeWidth="2" />
      <g fill="currentColor">
        <circle cx="6" cy="8" r="3.4" /><circle cx="14" cy="15" r="4.6" /><circle cx="8" cy="23" r="2.6" />
      </g>
      <g fill="var(--mv-mint)"><circle cx="21" cy="5" r="3.2" /><circle cx="23" cy="20" r="2.7" /></g>
    </svg>
  </span>
}

export function IconButton({ icon, label, className = '', ...props }) {
  return <button type="button" className={`mv-btn mv-icon-btn ${className}`} title={label} aria-label={label} {...props}>
    <Icon name={icon} size={17} />
  </button>
}

export function Feedback({ children, onClear, error, className = '' }) {
  return <div className={`mv-note ${error ? 'mv-note-error' : ''} ${className}`} role={error ? 'alert' : 'status'}>
    <Icon name={error ? 'alert' : 'check'} /><div>{children}</div>
    {onClear && <IconButton icon="close" label={t('关闭提示', 'Dismiss')} onClick={onClear} />}
  </div>
}

export function displayName(title) {
  if (zh && title === 'Green fluorescent protein (1EMA)') return '绿色荧光蛋白 (1EMA)'
  return title || t('分子结构工作台', 'Molecular Structure Workbench')
}
