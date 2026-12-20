import { createClient } from '@supabase/supabase-js';
import { approvedMediaBase } from './approved-media';

export async function trackMediaUrl(id: string) {
  const legacy = `https://media.nashidona.net/file/nashidona/tracks/${id}.mp3`;
  const { NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  const base = approvedMediaBase();
  if (!base || !NEXT_PUBLIC_SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || Number(id) > 2147483647) return legacy;
  const db = createClient(NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  try {
    const { data } = await db.from('tracks').select('cdn_url').eq('id', Number(id))
      .abortSignal(AbortSignal.timeout(2500)).maybeSingle();
    const url = data?.cdn_url;
    if (typeof url === 'string' && url.startsWith(base) &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.mp3$/.test(url.slice(base.length))) {
      return url;
    }
  } catch {
    // Keep legacy media available when the database is temporarily unreachable.
  }
  return legacy;
}
