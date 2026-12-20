export function approvedMediaBase() {
  const configured = process.env.NASHIDONA_APPROVED_MEDIA_BASE;
  if (!configured) return null;
  try {
    const url = new URL(configured);
    if (url.protocol === 'https:' && !url.username && !url.password &&
        !url.search && !url.hash && url.pathname.endsWith('/approved/')) {
      return url.href;
    }
  } catch {
    return null;
  }
  return null;
}
