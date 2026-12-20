import type { NextApiRequest, NextApiResponse } from 'next';
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { confirmAudio, maxAudioBytes, publishAudio, signPreview, signUpload } from '../../../lib/admin-audio';

const trackFields = 'title,album_id,artist_id,year,track_no,lyrics,cdn_url';
const roles = ['admin', 'publisher', 'editor'];
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

class RequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function fields(input: Record<string, unknown>) {
  function value(name: string, limit: number) {
    const item = input[name];
    if (item == null) return null;
    if (typeof item !== 'string' || item.length > limit) throw new RequestError(400, 'invalid_fields');
    return item.trim() || null;
  }
  function reference(name: string) {
    const item = input[name];
    if (item == null || item === '') return null;
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 1 || item > 2147483647) {
      throw new RequestError(400, 'invalid_fields');
    }
    return item;
  }
  const title = value('title', 500);
  if (!title) throw new RequestError(400, 'title_required');
  return {
    title, album_id: reference('album_id'), artist_id: reference('artist_id'),
    year: value('year', 32), track_no: value('track_no', 32), lyrics: value('lyrics', 40000),
  };
}

function checked<T>(result: { data: T; error: { code?: string; message: string } | null }): T {
  if (result.error) {
    if (['23505', '40001'].includes(result.error.code || '')) {
      throw new RequestError(409, 'record_changed');
    }
    if (result.error.code === '23503') throw new RequestError(400, 'invalid_reference');
    if (['account_not_found', 'cannot_change_own_role'].includes(result.error.message)) {
      throw new RequestError(400, result.error.message);
    }
    throw result.error;
  }
  return result.data;
}

export const config = { api: { bodyParser: { sizeLimit: '512kb' } } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'method_not_allowed' });
  }

  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !secret) throw new RequestError(503, 'admin_not_configured');
    const token = req.headers.authorization?.match(/^Bearer ([^ ]+)$/i)?.[1];
    if (!token) throw new RequestError(401, 'login_required');
    const db = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: { user }, error } = await db.auth.getUser(token);
    if (error || !user) throw new RequestError(401, 'login_required');

    const member = checked(await db.from('track_admin_members').select('role').eq('user_id', user.id).maybeSingle());
    if (!member || !roles.includes(member.role)) throw new RequestError(403, 'access_denied');
    const reviewer = member.role !== 'editor';

    if (req.method === 'GET') {
      const kind = String(req.query.kind || 'dashboard');
      if (kind === 'dashboard') {
        let query = db.from('track_submissions').select('*').order('created_at', { ascending: false }).limit(60);
        if (req.query.scope === 'review' && reviewer) query = query.eq('status', 'pending');
        else query = query.eq('author_id', user.id);
        return res.json({ role: member.role, items: checked(await query) });
      }
      if (kind === 'members' && member.role === 'admin') {
        const members = checked(await db.from('track_admin_members').select('user_id,role'));
        return res.json({ items: members });
      }
      const catalogs: Record<string, [string, string]> = {
        tracks: ['tracks', 'title'], albums: ['albums', 'title'], artists: ['artists', 'name'],
      };
      if (!Object.hasOwnProperty.call(catalogs, kind)) throw new RequestError(400, 'invalid_request');
      const [table, label] = catalogs[kind];
      const term = String(req.query.q || '').trim().slice(0, 160);
      let query = db.from(table).select(`id,${label}`).order(label).limit(40);
      if (/^\d{1,10}$/.test(term) && Number(term) <= 2147483647) query = query.eq('id', Number(term));
      else if (term) query = query.ilike(label, `%${term.replace(/[\\%_]/g, '\\$&')}%`);
      return res.json({ items: checked(await query) });
    }

    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RequestError(400, 'invalid_request');

    if (body.action === 'role') {
      if (member.role !== 'admin') throw new RequestError(403, 'access_denied');
      if (typeof body.email !== 'string' || body.email.length > 320 || !body.email.includes('@') ||
          (body.role !== null && !roles.includes(body.role))) {
        throw new RequestError(400, 'invalid_fields');
      }
      checked(await db.rpc('track_admin_set_role', {
        actor: user.id, account_email: body.email, new_role: body.role,
      }));
      return res.json({ ok: true });
    }

    const drafts = () => db.from('track_submissions');
    if (body.action === 'create') {
      const entry = { author_id: user.id };
      if (body.track_id != null) {
        if (!Number.isInteger(body.track_id) || body.track_id < 1 || body.track_id > 2147483647) {
          throw new RequestError(400, 'invalid_reference');
        }
        const baseline = checked(await db.from('tracks').select(trackFields).eq('id', body.track_id).maybeSingle());
        if (!baseline) throw new RequestError(404, 'not_found');
        const { cdn_url, ...publishedFields } = baseline;
        return res.status(201).json(checked(await drafts().insert({
          ...entry, ...publishedFields, track_id: body.track_id, baseline,
          title: baseline.title?.trim() || 'أنشودة',
        }).select().single()));
      }
      return res.status(201).json(checked(await drafts().insert({ ...entry, ...fields(body.fields || {}) }).select().single()));
    }

    if (typeof body.id !== 'string' || !uuid.test(body.id)) throw new RequestError(400, 'invalid_request');
    const draft = checked(await drafts().select('*').eq('id', body.id).maybeSingle());
    if (!draft || (draft.author_id !== user.id && !reviewer)) throw new RequestError(404, 'not_found');
    if (body.revision !== draft.revision) throw new RequestError(409, 'record_changed');
    const editable = draft.author_id === user.id && ['draft', 'returned'].includes(draft.status);
    const pending = reviewer && draft.status === 'pending';

    async function change(values: Record<string, unknown>) {
      const updated = checked(await drafts().update({ ...values, revision: draft.revision + 1 })
        .eq('id', draft.id).eq('revision', draft.revision).select().maybeSingle());
      if (!updated) throw new RequestError(409, 'record_changed');
      return updated;
    }

    if (body.action === 'preview') {
      if (draft.upload_key && draft.audio_version) {
        return res.json({ url: await signPreview(draft.upload_key, draft.audio_version) });
      }
      if (draft.track_id) return res.json({ url: `/api/stream/${draft.track_id}` });
      throw new RequestError(400, 'audio_required');
    }

    if (editable && body.action === 'save') return res.json(await change(fields(body.fields || {})));
    if (editable && body.action === 'discard') return res.json(await change({ status: 'discarded' }));

    if (editable && body.action === 'upload') {
      if (!Number.isInteger(body.size) || body.size < 10 || body.size > maxAudioBytes) {
        throw new RequestError(400, 'invalid_audio_upload');
      }
      const key = `drafts/${draft.id}/${randomUUID()}.mp3`;
      const url = await signUpload(key, body.size);
      await change({ pending_upload_key: key, pending_upload_size: body.size });
      return res.json({ url, revision: draft.revision + 1 });
    }

    if (editable && body.action === 'confirm') {
      if (!draft.pending_upload_key) throw new RequestError(400, 'audio_required');
      const version = await confirmAudio(draft.pending_upload_key, draft.pending_upload_size);
      return res.json(await change({
        upload_key: draft.pending_upload_key, audio_version: version,
        pending_upload_key: null, pending_upload_size: null,
      }));
    }

    if (editable && body.action === 'submit') {
      if (draft.pending_upload_key) throw new RequestError(400, 'upload_pending');
      if (!draft.track_id && !draft.audio_version) throw new RequestError(400, 'audio_required');
      return res.json(await change({ status: 'pending', review_note: null, reviewer_id: null }));
    }

    if (editable && body.action === 'cancel_upload') {
      return res.json(await change({ pending_upload_key: null, pending_upload_size: null }));
    }

    if (pending && body.action === 'return') {
      const note = typeof body.note === 'string' ? body.note.trim() : '';
      if (!note || note.length > 2000) throw new RequestError(400, 'note_required');
      return res.json(await change({ status: 'returned', review_note: note, reviewer_id: user.id }));
    }

    if (pending && body.action === 'publish') {
      const approvedUrl = draft.audio_version ? await publishAudio(draft.upload_key, draft.audio_version) : null;
      const trackId = checked(await db.rpc('track_admin_publish', {
        submission_id: draft.id, expected_revision: draft.revision, actor: user.id, approved_url: approvedUrl,
      }));
      return res.json({ trackId });
    }

    throw new RequestError(403, 'action_unavailable');
  } catch (error) {
    if (error instanceof RequestError) return res.status(error.status).json({ error: error.message });
    const message = error instanceof Error ? error.message : '';
    if (['invalid_audio_upload', 'storage_not_configured'].includes(message)) {
      return res.status(message === 'storage_not_configured' ? 503 : 400).json({ error: message });
    }
    console.error('Nashidona admin request failed', {
      action: req.method === 'POST' ? String(req.body?.action ?? '').slice(0, 40) : 'read',
      code: (error as { code?: string })?.code,
    });
    return res.status(500).json({ error: 'operation_failed' });
  }
}
