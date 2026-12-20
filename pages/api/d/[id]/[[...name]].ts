import type { NextApiRequest, NextApiResponse } from 'next';
import { trackMediaUrl } from '../../../../lib/track-media';

export const config = {
  api: { bodyParser: false },
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    const id = String(req.query.id || '').trim();

    if (!/^\d+$/.test(id)) {
      return res.status(400).json({ ok: false, error: 'bad_id' });
    }

    const cdnUrl = await trackMediaUrl(id);

    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, cdnUrl);
  } catch (e: any) {
    return res.status(500).json({ ok: false, error: e?.message || 'server_error' });
  }
}
