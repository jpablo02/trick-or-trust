import type { JSX } from 'react';

export type TabIconName = 'home' | 'scan' | 'requests' | 'agents' | 'settings' | 'shop';

/** Line art for each tab, drawn on a 24 by 24 grid. All shapes share one stroke so the bar reads as one set. */
const SHAPES: Record<TabIconName, JSX.Element> = {
  shop: (
    <>
      <path d="M4 9.5 5.5 4.5h13L20 9.5" />
      <path d="M4 9.5h16" />
      <path d="M5.5 9.5v10h13v-10" />
      <path d="M10 19.5v-4.5h4v4.5" />
    </>
  ),
  home: (
    <>
      <path d="M3.5 11 12 4l8.5 7" />
      <path d="M6 10v9.5h12V10" />
      <path d="M10 19.5v-5h4v5" />
    </>
  ),
  scan: (
    <>
      <path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8" />
      <path d="M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8" />
      <path d="M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16" />
      <path d="M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16" />
      <path d="M7.5 12h9" />
    </>
  ),
  requests: (
    <>
      <rect x="6" y="4.5" width="12" height="16" rx="2" />
      <path d="M9.5 3.5h5v3h-5z" />
      <path d="M9.5 13 11 14.5l3.5-3.5" />
    </>
  ),
  agents: (
    <>
      <path d="M12 4v3" />
      <rect x="5.5" y="7" width="13" height="11" rx="3" />
      <path d="M9.5 12.5v1" />
      <path d="M14.5 12.5v1" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h9" />
      <path d="M17 7h3" />
      <circle cx="15" cy="7" r="2" />
      <path d="M4 17h3" />
      <path d="M11 17h9" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
};

/** A decorative line icon for one tab. The tab label is the accessible name, so the icon is hidden from assistive tech. */
export function TabIcon({ name }: { name: TabIconName }): JSX.Element {
  return (
    <svg
      className="tab-icon"
      viewBox="0 0 24 24"
      stroke="currentColor"
      fill="none"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {SHAPES[name]}
    </svg>
  );
}
