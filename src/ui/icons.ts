/**
 * APEX HORIZON v10 — Bespoke Motorsport Geometric Vector Icon System (Zero Emojis).
 * Crisp 1.75px stroke precision icons engineered for luxury automotive HUDs & 3D showroom UI.
 */

export type UiIconName =
  | 'crown'
  | 'car'
  | 'grid'
  | 'paint'
  | 'wheel'
  | 'bolt'
  | 'driver'
  | 'sliders'
  | 'trophy'
  | 'globe'
  | 'compass'
  | 'play'
  | 'flag'
  | 'camera'
  | 'reset'
  | 'soundOn'
  | 'soundOff'
  | 'fullscreen'
  | 'sunrise'
  | 'sun'
  | 'sunset'
  | 'moon'
  | 'cloudRain'
  | 'shield'
  | 'gauge'
  | 'key'
  | 'share'
  | 'copy'
  | 'check'
  | 'lock'
  | 'unlock'
  | 'eye'
  | 'wrench'
  | 'trash'
  | 'refresh'
  | 'close'
  | 'layers'
  | 'users'
  | 'spark'
  | 'save'
  | 'phone'
  | 'map';

const PATHS: Record<UiIconName, string> = {
  crown:
    '<path d="M3 18h18M4 15l1.5-8 4.5 3.8L12 5l2 5.8L18.5 7 20 15H4Z"/>',
  car:
    '<path d="M3 14.5V12l2.4-4.2A2 2 0 0 1 7.1 6.8h9.8a2 2 0 0 1 1.7 1L21 12v2.5a1.5 1.5 0 0 1-1.5 1.5H18"/><path d="M6 16h12"/><circle cx="6.5" cy="16" r="2"/><circle cx="17.5" cy="16" r="2"/><path d="M5.5 11.5h13"/>',
  grid:
    '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  paint:
    '<path d="M12 3a9 9 0 0 0 0 18 2 2 0 0 0 2-2v-.8a1.8 1.8 0 0 1 1.8-1.8H17a4 4 0 0 0 4-4c0-5-4-9.4-9-9.4Z"/><circle cx="8" cy="10" r="1.1" fill="currentColor"/><circle cx="12" cy="7.5" r="1.1" fill="currentColor"/><circle cx="16" cy="10" r="1.1" fill="currentColor"/>',
  wheel:
    '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.3"/><path d="M12 3.5v6.2M19.4 7.8l-5.4 3.1M19.4 16.2l-5.4-3.1M12 20.5v-6.2M4.6 16.2l5.4-3.1M4.6 7.8l5.4 3.1"/>',
  bolt:
    '<path d="M13 2.5 5.5 13h5.6L10 21.5 18.5 11h-5.6L13 2.5Z"/>',
  driver:
    '<path d="M12 3.5a6.5 6.5 0 0 1 6.5 6.5v2.8a4.2 4.2 0 0 1-3 4l-3.5 1.2-3.5-1.2a4.2 4.2 0 0 1-3-4V10A6.5 6.5 0 0 1 12 3.5Z"/><path d="M6.5 10.2h11v2.6l-5.5 1.4-5.5-1.4v-2.6Z"/><path d="M5 20.5c1.8-1.6 4.2-2.5 7-2.5s5.2.9 7 2.5"/>',
  sliders:
    '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2" fill="#0b101b"/><circle cx="15" cy="12" r="2" fill="#0b101b"/><circle cx="10" cy="18" r="2" fill="#0b101b"/>',
  trophy:
    '<path d="M7 4h10v4.5a5 5 0 0 1-10 0V4Z"/><path d="M7 6H4.5a2 2 0 0 0 0 4H7M17 6h2.5a2 2 0 0 1 0 4H17"/><path d="M12 13.5V18M8.5 20h7M9.5 18h5"/>',
  globe:
    '<circle cx="12" cy="12" r="8.5"/><path d="M3.6 12h16.8M12 3.5c2.4 2.4 3.7 5.4 3.7 8.5s-1.3 6.1-3.7 8.5c-2.4-2.4-3.7-5.4-3.7-8.5s1.3-6.1 3.7-8.5Z"/>',
  compass:
    '<circle cx="12" cy="12" r="8.5"/><polygon points="15.8,8.2 13.6,13.6 8.2,15.8 10.4,10.4"/>',
  play:
    '<polygon points="7,5 19,12 7,19" fill="currentColor" stroke="none"/>',
  flag:
    '<path d="M5 21V4"/><path d="M5 4.5h13l-2.4 3.8L18 12H5"/>',
  camera:
    '<path d="M4 8.5A2 2 0 0 1 6 6.5h2l1.4-1.8h5.2L16 6.5h2a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8Z"/><circle cx="12" cy="12.5" r="3.2"/>',
  reset:
    '<path d="M4.5 10.5A7.5 7.5 0 1 1 6.7 17"/><polyline points="4,6 4.4,10.8 9.2,10.4"/>',
  soundOn:
    '<polygon points="4.5,9.5 8.5,9.5 13,5.5 13,18.5 8.5,14.5 4.5,14.5"/><path d="M16 9.2a4.2 4.2 0 0 1 0 5.6M18.6 6.8a7.6 7.6 0 0 1 0 10.4"/>',
  soundOff:
    '<polygon points="4.5,9.5 8.5,9.5 13,5.5 13,18.5 8.5,14.5 4.5,14.5"/><path d="M16.5 9.5l4.5 5M21 9.5l-4.5 5"/>',
  fullscreen:
    '<polyline points="4,9 4,4 9,4"/><polyline points="15,4 20,4 20,9"/><polyline points="20,15 20,20 15,20"/><polyline points="9,20 4,20 4,15"/>',
  sunrise:
    '<path d="M3.5 17.5h17"/><path d="M7 17.5a5 5 0 0 1 10 0"/><path d="M12 4.5v3.5M5.8 9.3l2 2M18.2 9.3l-2 2"/><polyline points="9.5,6.8 12,4.3 14.5,6.8"/>',
  sun:
    '<circle cx="12" cy="12" r="4.2"/><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6"/>',
  sunset:
    '<path d="M3.5 17.5h17"/><path d="M7 17.5a5 5 0 0 1 10 0"/><path d="M12 4.5v4M5.8 10.3l2 2M18.2 10.3l-2 2"/><polyline points="9.5,6.5 12,9 14.5,6.5"/>',
  moon:
    '<path d="M20.2 14.8A8.5 8.5 0 0 1 9.2 3.8a8.5 8.5 0 1 0 11 11Z"/>',
  cloudRain:
    '<path d="M7 15.5a4 4 0 0 1-.6-7.95A5.5 5.5 0 0 1 17.2 9a3.5 3.5 0 0 1 .3 6.98H7Z"/><path d="M9 18.2l-1 2.6M13 18.2l-1 2.6M17 18.2l-1 2.6"/>',
  shield:
    '<path d="M12 3.2 19 6v5.4c0 4.5-3 7.9-7 9.4-4-1.5-7-4.9-7-9.4V6l7-2.8Z"/><polyline points="9,12.2 11.2,14.4 15.4,9.8"/>',
  gauge:
    '<path d="M4.2 17.5a8.5 8.5 0 1 1 15.6 0"/><path d="M12 13l4.2-4.2"/><circle cx="12" cy="13.5" r="1.5" fill="currentColor"/>',
  key:
    '<circle cx="8.2" cy="12" r="4.2"/><path d="M12.4 12H21M18 12v3M20.5 12v2.4"/>',
  share:
    '<circle cx="18" cy="5.5" r="2.4"/><circle cx="6" cy="12" r="2.4"/><circle cx="18" cy="18.5" r="2.4"/><path d="M8.2 10.8l7.6-4.1M8.2 13.2l7.6 4.1"/>',
  copy:
    '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5"/>',
  check:
    '<polyline points="4.5,12.5 9.5,17.5 19.5,6.5"/>',
  lock:
    '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  unlock:
    '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.2a4 4 0 0 1 7.6-1.6"/>',
  eye:
    '<path d="M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.8"/>',
  wrench:
    '<path d="M14.7 6.3a4.5 4.5 0 0 0-5.8 5.8L4 17l3 3 4.9-4.9a4.5 4.5 0 0 0 5.8-5.8l-2.6 2.6-2-2 2.6-2.6Z"/>',
  trash:
    '<path d="M4.5 6.5h15M9.5 6.5V4.5h5v2M6.5 6.5l.9 13a1.6 1.6 0 0 0 1.6 1.5h6a1.6 1.6 0 0 0 1.6-1.5l.9-13"/>',
  refresh:
    '<path d="M20 11a8 8 0 0 0-14.4-4.8M4 13a8 8 0 0 0 14.4 4.8"/><polyline points="5.5,2.8 5.6,6.8 9.6,6.6"/><polyline points="18.5,21.2 18.4,17.2 14.4,17.4"/>',
  close:
    '<path d="M6 6l12 12M18 6 6 18"/>',
  layers:
    '<polygon points="12,3.5 20.5,8 12,12.5 3.5,8"/><polyline points="3.5,12.5 12,17 20.5,12.5"/><polyline points="3.5,16.5 12,21 20.5,16.5"/>',
  users:
    '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19c.6-3 2.8-5 5.5-5s4.9 2 5.5 5"/><circle cx="16.5" cy="9.2" r="2.4"/><path d="M16.5 14.5c2.2.2 3.7 1.8 4.2 4.3"/>',
  spark:
    '<path d="M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9L12 3Z"/>',
  save:
    '<path d="M5 4h11l3 3v12a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 4 19V5.5A1.5 1.5 0 0 1 5.5 4Z"/><path d="M8 4v5h7V4M7.5 20.5v-6h9v6"/>',
  phone:
    '<rect x="7" y="3" width="10" height="18" rx="2.2"/><circle cx="12" cy="17.8" r="0.9" fill="currentColor"/>',
  map:
    '<polygon points="3.5,6 9,4 15,6 20.5,4 20.5,18 15,20 9,18 3.5,20"/><path d="M9 4v14M15 6v14"/>'
};

export function uiIcon(name: UiIconName, size = 16, extraClass = ''): string {
  const cls = extraClass ? `ui-svg-icon ${extraClass}` : 'ui-svg-icon';
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`;
}
