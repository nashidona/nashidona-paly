import Head from 'next/head';
import { createClient, Session } from '@supabase/supabase-js';
import { FormEvent, useEffect, useState } from 'react';

type Fields = {
  title: string; album_id: number | null; artist_id: number | null;
  year: string | null; track_no: string | null; lyrics: string | null;
};
type Draft = Fields & {
  id: string; revision: number; status: string; track_id: number | null;
  published_track_id: number | null; review_note: string | null;
  pending_upload_key: string | null; audio_version: string | null;
};
type Option = { id: number; title?: string; name?: string };
type Role = 'admin' | 'publisher' | 'editor';
type Scope = 'mine' | 'review' | 'tracks' | 'members';
const empty: Fields = { title: '', album_id: null, artist_id: null, year: '', track_no: '', lyrics: '' };
const statusNames: Record<string, string> = {
  draft: 'مسودة', pending: 'قيد المراجعة', returned: 'أُعيدت للتعديل', published: 'منشورة', discarded: 'أُلغيت',
};
const roleNames: Record<Role, string> = { admin: 'مدير', publisher: 'مخوّل بالنشر', editor: 'مشرف' };
const messages: Record<string, string> = {
  access_denied: 'هذا الحساب لا يملك صلاحية إدارة نشيدنا.',
  login_required: 'انتهت الجلسة. سجّل الدخول من جديد.',
  invalid_fields: 'تحقق من البيانات المدخلة.',
  title_required: 'أدخل عنوان الأنشودة.',
  invalid_reference: 'الألبوم أو المنشد غير موجود.',
  action_unavailable: 'الإجراء غير متاح لهذه المسودة.',
  record_changed: 'تغيّر السجل أو توجد مسودة نشطة لهذه الأنشودة. حدّث القائمة وحاول مجدداً.',
  not_found: 'السجل غير متاح.',
  audio_required: 'أضف ملف الصوت أولاً.',
  upload_pending: 'أكّد رفع الملف أو ألغِ محاولة الرفع قبل إرسال المسودة.',
  invalid_audio_upload: 'تحقق من أن الملف بصيغة MP3 وبحجم لا يتجاوز 100 ميغابايت.',
  storage_not_configured: 'إعدادات تخزين الصوت غير مكتملة.',
  upload_failed: 'تعذّر رفع الملف. تحقق من إعدادات التخزين وحاول مرة أخرى.',
  note_required: 'اكتب ملاحظة للمشرف قبل إعادة المسودة.',
  account_not_found: 'لا يوجد حساب مؤكد بهذا البريد.',
  cannot_change_own_role: 'تعديل صلاحية حسابك يتطلب مديراً آخر.',
  admin_not_configured: 'إعدادات الاتصال بـ Supabase غير مكتملة.',
  invalid_credentials: 'تعذّر تسجيل الدخول. تحقق من البريد وكلمة المرور.',
};

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const auth = url && key ? createClient(url, key) : null;

export default function Admin() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [role, setRole] = useState<Role | null>(null);
  const [scope, setScope] = useState<Scope>('mine');
  const [items, setItems] = useState<Draft[]>([]);
  const [tracks, setTracks] = useState<Option[]>([]);
  const [members, setMembers] = useState<{ user_id: string; role: Role }[]>([]);
  const [selected, setSelected] = useState<Draft | null>(null);
  const [form, setForm] = useState<Fields>(empty);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [problem, setProblem] = useState('');
  const [lookup, setLookup] = useState<{ kind: 'albums' | 'artists'; options: Option[] } | null>(null);

  useEffect(() => {
    if (!auth) { setReady(true); return; }
    const { data: { subscription } } = auth.auth.onAuthStateChange((_event, value) => {
      setSession(value);
      setReady(true);
    });
    return () => subscription.unsubscribe();
  }, []);

  async function api(path = '', body?: Record<string, unknown>) {
    const token = (await auth?.auth.getSession())?.data.session?.access_token;
    if (!token) throw new Error('login_required');
    const response = await fetch('/api/admin' + path, {
      method: body ? 'POST' : 'GET', cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }

  useEffect(() => {
    if (!session) return;
    let active = true;
    api().then(data => {
      if (active) { setRole(data.role); setItems(data.items); }
    }).catch(error => {
      if (active) setProblem(messages[error.message] || 'تعذّر تحميل لوحة الإدارة.');
    });
    return () => { active = false; };
  }, [session?.user.id]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setProblem('');
    setFeedback('');
    try { await work(); }
    catch (error) {
      setProblem(messages[(error as Error).message] || 'تعذّر إتمام العملية. حاول مرة أخرى.');
    } finally { setBusy(false); }
  }

  function open(draft: Draft | null, isNew = false) {
    setSelected(draft);
    setCreating(isNew);
    setForm(draft || empty);
    setNote('');
    setPreview('');
    setFile(null);
    setLookup(null);
  }

  async function refresh(target: Scope = scope) {
    if (target === 'tracks') {
      const data = await api(`?kind=tracks&q=${encodeURIComponent(query)}`);
      setTracks(data.items);
    } else if (target === 'members') {
      const data = await api('?kind=members');
      setMembers(data.items);
    } else {
      const data = await api(`?scope=${target}`);
      setItems(data.items);
    }
  }

  async function navigate(target: Scope) {
    await run(async () => {
      await refresh(target);
      setScope(target);
      open(null);
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    await run(async () => {
      const { title, album_id, artist_id, year, track_no, lyrics } = form;
      const updated = await api('', {
        action: selected ? 'save' : 'create', id: selected?.id, revision: selected?.revision,
        fields: { title, album_id, artist_id, year, track_no, lyrics },
      });
      open(updated);
      await refresh();
      setFeedback('حُفظت المسودة.');
    });
  }

  async function perform(action: string) {
    if (!selected) return;
    await run(async () => {
      const data = await api('', { action, id: selected.id, revision: selected.revision, note });
      if (action === 'preview') { setPreview(data.url); return; }
      open(action === 'publish' ? null : data);
      await refresh();
      setFeedback(action === 'publish' ? `نُشرت الأنشودة رقم ${data.trackId}.` : 'حُدّثت حالة المسودة.');
    });
  }

  async function upload() {
    if (!selected || !file) return;
    await run(async () => {
      if (!/\.mp3$/i.test(file.name) || file.size < 10 || file.size > 100 * 1024 * 1024) {
        throw new Error('invalid_audio_upload');
      }
      const { url: uploadUrl, revision } = await api('', {
        action: 'upload', id: selected.id, revision: selected.revision, size: file.size,
      });
      setSelected({ ...selected, revision, pending_upload_key: 'pending' });
      const response = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'audio/mpeg' }, body: file })
        .catch(() => { throw new Error('upload_failed'); });
      if (!response.ok) throw new Error('upload_failed');
      const updated = await api('', { action: 'confirm', id: selected.id, revision });
      setSelected(updated);
      setFile(null);
      setPreview('');
      await refresh();
      setFeedback('رُفع الملف وأصبح متاحاً للمعاينة.');
    });
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    await run(async () => {
      if (!auth) throw new Error('admin_not_configured');
      const { error } = await auth.auth.signInWithPassword({
        email: String(data.get('email')), password: String(data.get('password')),
      });
      if (error) throw new Error('invalid_credentials');
    });
  }

  const editable = creating || (scope === 'mine' && selected && ['draft', 'returned'].includes(selected.status));
  const reviewing = scope === 'review' && selected?.status === 'pending';
  const inputs = [
    ['title', 'عنوان الأنشودة', 500], ['year', 'السنة', 32], ['track_no', 'رقم المسار', 32],
  ] as const;

  return (
    <div dir="rtl" lang="ar" className="shell">
      <Head><title>إدارة نشيدنا</title><meta name="robots" content="noindex, nofollow" /></Head>
      <header><div><a href="/">نشيدنا</a><h1>إدارة الأناشيد</h1></div>
        {session && <button onClick={() => run(async () => {
          await auth?.auth.signOut();
          setRole(null); setItems([]); setMembers([]); setScope('mine'); open(null);
        })}>تسجيل الخروج</button>}
      </header>
      {problem && <p role="alert" className="problem">{problem}</p>}
      {feedback && <p role="status" className="feedback">{feedback}</p>}
      {!ready && <p role="status">جارٍ تحميل الجلسة…</p>}
      {ready && !auth && <p className="problem">أضف إعدادات Supabase لتفعيل تسجيل الدخول.</p>}
      {ready && auth && !session && <form className="panel login" onSubmit={signIn}>
        <h2>دخول المشرفين</h2>
        <label>البريد الإلكتروني<input dir="ltr" name="email" type="email" autoComplete="username" required /></label>
        <label>كلمة المرور<input dir="ltr" name="password" type="password" autoComplete="current-password" required /></label>
        <button className="primary" disabled={busy}>تسجيل الدخول</button>
      </form>}
      {session && role && <fieldset disabled={busy}>
        <nav aria-label="إدارة الأناشيد">
          <button aria-pressed={scope === 'mine'} onClick={() => navigate('mine')}>مسوداتي</button>
          <button aria-pressed={scope === 'tracks'} onClick={() => navigate('tracks')}>الأناشيد المنشورة</button>
          {role !== 'editor' && <button aria-pressed={scope === 'review'} onClick={() => navigate('review')}>طلبات المراجعة</button>}
          {role === 'admin' && <button aria-pressed={scope === 'members'} onClick={() => navigate('members')}>المشرفون</button>}
          <button className="primary" onClick={() => run(async () => {
            await refresh('mine'); setScope('mine'); open(null, true);
          })}>إضافة أنشودة</button>
        </nav>
        {scope === 'members' ? <section className="panel">
          <h2>صلاحيات المشرفين</h2>
          <form onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            run(async () => {
              await api('', { action: 'role', email: data.get('email'), role: data.get('role') || null });
              await refresh();
              setFeedback('حُدّثت الصلاحية.');
            });
          }}>
            <label>بريد حساب Supabase المؤكد<input name="email" type="email" dir="ltr" required /></label>
            <label>الصلاحية<select name="role">{Object.entries(roleNames).map(([id, name]) =>
              <option key={id} value={id}>{name}</option>)}<option value="">إلغاء الصلاحية</option></select></label>
            <button className="primary">حفظ الصلاحية</button>
          </form>
          <ul>{members.map(member => <li key={member.user_id}>{roleNames[member.role]} <bdi>{member.user_id}</bdi></li>)}</ul>
        </section> : <div className="columns">
          <section className="panel">
            <h2>{scope === 'tracks' ? 'الأناشيد المنشورة' : scope === 'review' ? 'طلبات المراجعة' : 'مسوداتي'}</h2>
            {scope === 'tracks' ? <>
              <form className="inline" onSubmit={event => { event.preventDefault(); run(() => refresh()); }}>
                <input aria-label="العنوان أو رقم الأنشودة" placeholder="العنوان أو رقم الأنشودة" value={query} onChange={event => setQuery(event.target.value)} />
                <button>بحث</button>
              </form>
              {tracks.length === 0 && <p>لا توجد نتائج مطابقة.</p>}
              <ul>{tracks.map(track => <li key={track.id}><button onClick={() => run(async () => {
                const draft = await api('', { action: 'create', track_id: track.id });
                await refresh('mine'); setScope('mine'); open(draft);
              })}>{track.title || 'أنشودة'} <bdi>#{track.id}</bdi> · تعديل</button></li>)}</ul>
            </> : <>
              {items.length === 0 && <p>القائمة فارغة.</p>}
              <ul>{items.map(draft => <li key={draft.id}><button aria-pressed={selected?.id === draft.id} onClick={() => open(draft)}>
                {draft.title} <small>{statusNames[draft.status]}</small>
              </button></li>)}</ul>
            </>}
          </section>
          {(selected || creating) && <section className="panel">
            <h2>{creating ? 'إضافة أنشودة' : selected?.title}</h2>
            {selected?.review_note && <p className="feedback">ملاحظة المراجعة · {selected.review_note}</p>}
            <form onSubmit={save}>
              {inputs.map(([name, label, limit]) => <label key={name}>{label}<input
                value={form[name] || ''} maxLength={limit} required={name === 'title'} readOnly={!editable}
                onChange={event => setForm({ ...form, [name]: event.target.value })}
              /></label>)}
              {(['albums', 'artists'] as const).map(kind => {
                const field = kind === 'albums' ? 'album_id' : 'artist_id';
                const label = kind === 'albums' ? 'الألبوم' : 'المنشد';
                return <label key={kind}>{label}<span className="inline">
                  <input type="number" min="1" max="2147483647" value={form[field] ?? ''} readOnly={!editable}
                    onChange={event => setForm({ ...form, [field]: event.target.value ? Number(event.target.value) : null })} />
                  {editable && <button type="button" onClick={() => run(async () => {
                    setLookup({ kind, options: (await api(`?kind=${kind}`)).items });
                  })}>اختيار {label}</button>}
                </span></label>;
              })}
              <label>الكلمات<textarea value={form.lyrics || ''} maxLength={40000} readOnly={!editable}
                onChange={event => setForm({ ...form, lyrics: event.target.value })} /></label>
              {editable && <button className="primary">حفظ المسودة</button>}
            </form>
            {lookup && <section className="lookup">
              <form className="inline" onSubmit={event => {
                event.preventDefault();
                const term = new FormData(event.currentTarget).get('term');
                run(async () => setLookup({
                  ...lookup, options: (await api(`?kind=${lookup.kind}&q=${encodeURIComponent(String(term))}`)).items,
                }));
              }}>
                <input aria-label="الاسم أو الرقم" name="term" placeholder="الاسم أو الرقم" /><button>بحث</button>
                <button type="button" onClick={() => setLookup(null)}>إغلاق</button>
              </form>
              <ul>{lookup.options.map(option => <li key={option.id}><button onClick={() => {
                setForm({ ...form, [lookup.kind === 'albums' ? 'album_id' : 'artist_id']: option.id });
                setLookup(null);
              }}>{option.name || option.title} <bdi>#{option.id}</bdi></button></li>)}</ul>
            </section>}
            {selected && <>
              {editable && <div className="actions">
                <label>ملف الصوت MP3<input key={selected.id + String(selected.audio_version)} type="file" accept=".mp3,audio/mpeg"
                  onChange={event => setFile(event.target.files?.[0] || null)} /></label>
                <button disabled={!file} onClick={upload}>رفع الملف</button>
                {selected.pending_upload_key && <>
                  <button onClick={() => perform('confirm')}>التحقق من الرفع</button>
                  <button onClick={() => perform('cancel_upload')}>إلغاء محاولة الرفع</button>
                </>}
              </div>}
              {(selected.audio_version || selected.track_id) && <button onClick={() => perform('preview')}>معاينة الصوت</button>}
              {preview && <audio src={preview} controls preload="none" />}
              {editable && <div className="actions">
                <button className="primary" onClick={() => run(async () => {
                  const { title, album_id, artist_id, year, track_no, lyrics } = form;
                  const saved = await api('', { action: 'save', id: selected.id, revision: selected.revision,
                    fields: { title, album_id, artist_id, year, track_no, lyrics } });
                  setSelected(saved);
                  const submitted = await api('', { action: 'submit', id: saved.id, revision: saved.revision });
                  open(submitted); await refresh(); setFeedback('أُرسلت المسودة للمراجعة.');
                })}>إرسال للمراجعة</button>
                <button onClick={() => perform('discard')}>إلغاء المسودة</button>
              </div>}
              {reviewing && <div className="actions">
                <label>ملاحظة الإعادة<textarea value={note} onChange={event => setNote(event.target.value)} maxLength={2000} /></label>
                <button onClick={() => perform('return')}>إعادة للتعديل</button>
                <button className="primary" onClick={() => perform('publish')}>اعتماد ونشر</button>
              </div>}
            </>}
          </section>}
        </div>}
      </fieldset>}
      <style jsx>{`
        .shell { min-height: 100vh; padding: 24px max(18px, calc((100vw - 1120px) / 2)) 48px;
          background: #101916; color: #f7f6ee; font: 1rem/1.65 Tahoma, Arial, sans-serif; box-sizing: border-box; }
        header, nav, .inline, .actions { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
        header { justify-content: space-between; margin-bottom: 24px; }
        header a { color: #f0ce87; text-decoration: none; }
        h1, h2 { margin: 0 0 12px; line-height: 1.35; }
        nav { margin-bottom: 16px; }
        fieldset { padding: 0; margin: 0; border: 0; min-width: 0; }
        .columns { display: grid; grid-template-columns: minmax(255px, 1fr) minmax(0, 2fr); gap: 16px; align-items: start; }
        .panel { padding: 20px; background: #17241f; border: 1px solid #43564b; border-radius: 14px; }
        .login { max-width: 415px; }
        button, input, textarea, select { color: inherit; font: inherit; border: 1px solid #526457;
          border-radius: 8px; background: #101916; padding: 8px 12px; box-sizing: border-box; min-width: 0; }
        button { cursor: pointer; }
        button:disabled { opacity: .6; cursor: default; }
        button[aria-pressed=true] { border-color: #f0ce87; }
        .primary { background: #f0ce87; color: #211e13; border-color: #f0ce87; font-weight: 700; }
        label { display: grid; gap: 4px; margin-bottom: 12px; }
        input, textarea, select, audio { max-width: 100%; }
        textarea { min-height: 125px; }
        .inline input { flex: 1; }
        .actions { margin-block: 14px; }
        .actions label { flex: 1 1 100%; }
        ul { list-style: none; padding: 0; margin: 12px 0 0; }
        li { margin-block: 6px; overflow-wrap: anywhere; }
        li button { text-align: start; width: 100%; }
        small { display: block; color: #c3d2c8; }
        .lookup { margin-block: 12px; padding: 12px; border: 1px solid #526457; border-radius: 8px; }
        .lookup ul { max-height: 220px; overflow: auto; }
        audio { display: block; margin-top: 12px; width: 100%; }
        .problem, .feedback { padding: 10px; border-radius: 8px; background: #293d31; }
        .problem { background: #5c2929; }
        :focus-visible { outline: 2px solid #f0ce87; outline-offset: 3px; }
        @media(max-width: 700px) { .columns { grid-template-columns: 1fr; } }
      `}</style>
    </div>
  );
}
