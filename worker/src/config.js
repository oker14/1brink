export const BASE = '1brink.me';
export const ENTRY = 'notes';
export const GALAXY_LABEL = 'gx';
export const GALAXY_HOST = 'galaxy.click';
export const GAME_PREFIX = 'h-';
export const ALLOW_SUFFIXES = [
  'github.io', 'glitch.me', 'netlify.app', 'vercel.app', 'pages.dev',
  'itch.zone', 'itch.io', 'codeberg.page', 'surge.sh', 'neocities.org',
  'jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com',
  'fonts.googleapis.com', 'fonts.gstatic.com',
];
export const COOKIE_NAME = '__Secure-1b';
export const COOKIE_MAX_AGE = 7776000;
export const UP_COOKIE_PREFIX = '__Host-g_';
// Public CDNs whose subresources load without the gate (browsers fetch some of
// them without cookies). Exact hosts only; never navigations.
export const PUBLIC_CDN_HOSTS = [
  'fonts.gstatic.com', 'fonts.googleapis.com', 'cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com',
];
