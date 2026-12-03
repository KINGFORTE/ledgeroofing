import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  AlertCircle, CheckCircle2, Heart, ImagePlus, LoaderCircle, MessageCircle, MessageSquare,
  Send, Share2, Trash2, Users, X,
} from 'lucide-react';
import { API_BASE, apiRequest } from '../utils/api';
import { availabilityLabel, initialsFor } from '../utils/staffProfile';
import './staff-dashboard.css';

const API_ORIGIN = API_BASE.replace(/\/api$/, '');

const STATUS_OPTIONS = [
  { value: 'on_track', label: 'On track', tone: 'bg-green-50 text-green-700 ring-green-600/20', dot: 'bg-green-500' },
  { value: 'at_risk', label: 'At risk', tone: 'bg-amber-50 text-amber-700 ring-amber-600/20', dot: 'bg-amber-500' },
  { value: 'blocked', label: 'Blocked', tone: 'bg-red-50 text-red-700 ring-red-600/20', dot: 'bg-red-500' },
  { value: 'completed', label: 'Completed', tone: 'bg-blue-50 text-blue-700 ring-blue-600/20', dot: 'bg-blue-500' },
];

const FILTERS = [
  { value: 'all', label: 'All updates' },
  { value: 'mine', label: 'My updates' },
  { value: 'on_track', label: 'On track' },
  { value: 'at_risk', label: 'At risk' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'completed', label: 'Completed' },
];

function statusOption(value) {
  return STATUS_OPTIONS.find((item) => item.value === value) || STATUS_OPTIONS[0];
}

function imageUrl(value) {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  return `${API_ORIGIN}${value}`;
}

function timeAgo(value) {
  if (!value) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return new Date(value).toLocaleDateString();
}

function Avatar({ name, src, size = 'h-10 w-10' }) {
  return <span className={`flex ${size} shrink-0 items-center justify-center overflow-hidden rounded-xl bg-green-50 text-xs font-bold text-green-800`}>
    {src ? <img crossOrigin="use-credentials" src={imageUrl(src)} alt="" className="h-full w-full object-cover" /> : initialsFor(name)}
  </span>;
}

function ShareDialog({ post, user, navigate, onClose, onShared }) {
  const [targets, setTargets] = useState([]);
  const [selected, setSelected] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sharedTo, setSharedTo] = useState(null);

  useEffect(() => {
    let alive = true;
    Promise.all([
      apiRequest('/workspace/direct-messages'),
      apiRequest('/workspace/staff'),
    ]).then(([dmResult, staffResult]) => {
      if (!alive) return;
      const dms = (dmResult.conversations || []).map((item) => ({
        id: `dm-${item.conversation_id}`,
        conversationId: item.conversation_id,
        userId: item.user_id,
        name: item.name || 'Teammate',
        subtitle: 'Existing conversation',
      }));
      const existing = new Set(dms.map((item) => item.userId).filter(Boolean));
      const people = (staffResult.staff || [])
        .filter((person) => person.id !== user.id && !existing.has(person.id))
        .map((person) => ({
          id: `user-${person.id}`,
          userId: person.id,
          name: person.name,
          subtitle: person.jobTitle || person.department || availabilityLabel(person.availabilityStatus),
        }));
      setTargets([...dms, ...people]);
    }).catch((requestError) => { if (alive) setError(requestError.message || 'Could not load conversations.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [user.id]);

  async function share() {
    const target = targets.find((item) => item.id === selected);
    if (!target) return setError('Choose someone to share this with.');
    setBusy(true); setError('');
    try {
      let conversationId = target.conversationId;
      if (!conversationId) {
        const dm = await apiRequest('/workspace/direct-messages', { method: 'POST', body: JSON.stringify({ userId: target.userId }) });
        conversationId = dm.conversationId;
      }
      await apiRequest(`/workspace/feed/${post.id}/share`, { method: 'POST', body: JSON.stringify({ conversationId }) });
      setSharedTo(conversationId);
      onShared?.();
    } catch (requestError) {
      setError(requestError.message || 'Could not share this update.');
    } finally { setBusy(false); }
  }

  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onClick={onClose}>
    <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl" onClick={(event) => event.stopPropagation()}>
      <div className="flex items-start justify-between border-b border-slate-100 px-5 py-4">
        <div><h3 className="font-display text-lg font-bold text-slate-900">Share project update</h3><p className="mt-0.5 text-xs text-slate-500">Send it to an existing DM or start a new one.</p></div>
        <button onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-slate-100" aria-label="Close"><X className="h-4 w-4" /></button>
      </div>
      <div className="max-h-80 overflow-y-auto p-4">
        {loading ? <p className="py-8 text-center text-sm text-slate-400"><LoaderCircle className="mr-2 inline h-4 w-4 animate-spin" />Loading conversations…</p>
          : !targets.length ? <p className="py-8 text-center text-sm text-slate-400">No teammates available yet.</p>
            : <div className="space-y-2">{targets.map((target) => <button key={target.id} onClick={() => setSelected(target.id)} className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition ${selected === target.id ? 'border-green-300 bg-green-50' : 'border-slate-200 hover:bg-slate-50'}`}>
              <Avatar name={target.name} size="h-9 w-9" />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold text-slate-800">{target.name}</span><span className="block truncate text-xs text-slate-500">{target.subtitle}</span></span>
              {selected === target.id && <CheckCircle2 className="h-4 w-4 text-green-600" />}
            </button>)}</div>}
        {error && <p role="alert" className="mt-3 flex items-center gap-2 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700"><AlertCircle className="h-4 w-4" />{error}</p>}
        {sharedTo && <p role="status" className="mt-3 flex items-center gap-2 rounded-xl bg-green-50 px-3 py-2 text-xs text-green-800"><CheckCircle2 className="h-4 w-4" />Shared to your conversation.</p>}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-5 py-4">
        {sharedTo
          ? <button onClick={() => { onClose(); navigate(`/staff/messages/${sharedTo}`); }} className="text-xs font-bold text-green-700 hover:underline">Open conversation →</button>
          : <span className="text-[11px] text-slate-400">Sharing sends a workspace message.</span>}
        <div className="flex gap-2">
          <button onClick={onClose} className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600">Close</button>
          {!sharedTo && <button disabled={busy || !selected} onClick={share} className="inline-flex items-center gap-2 rounded-xl bg-green-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">{busy && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}<Share2 className="h-3.5 w-3.5" />Share</button>}
        </div>
      </div>
    </div>
  </div>;
}

function FeedCard({ post, user, highlighted, onLike, onComment, onDeleteComment, onDeletePost, onShare, onMessage }) {
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const status = statusOption(post.status);
  const canDeletePost = post.authorId === user.id || ['owner', 'admin'].includes(user.role);

  async function submitComment(event) {
    event.preventDefault();
    if (!comment.trim()) return;
    setBusy(true); setError('');
    try {
      await onComment(post.id, comment.trim());
      setComment('');
    } catch (requestError) { setError(requestError.message || 'Could not add your comment.'); }
    finally { setBusy(false); }
  }

  return <article id={`feed-${post.id}`} className={`overflow-hidden rounded-2xl border bg-white shadow-sm transition ${highlighted ? 'border-green-300 ring-2 ring-green-200' : 'border-slate-200 hover:shadow-md'}`}>
    <div className="flex items-start gap-3 px-4 py-4 sm:px-5">
      <Avatar name={post.authorName} src={post.authorAvatarUrl} size="h-11 w-11" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-sm font-bold text-slate-900">{post.authorName}</p>
          {post.authorPreferredName && post.authorPreferredName !== post.authorName && <span className="text-xs text-slate-400">({post.authorPreferredName})</span>}
          <span className="text-xs text-slate-400">· {timeAgo(post.createdAt)}</span>
        </div>
        <p className="truncate text-xs text-slate-500">{[post.authorJobTitle, post.authorDepartment].filter(Boolean).join(' · ') || 'Team member'}</p>
      </div>
      <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold ring-1 ring-inset ${status.tone}`}><span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />{status.label}</span>
      {canDeletePost && <button onClick={() => onDeletePost(post.id)} className="rounded-lg p-1.5 text-slate-300 hover:bg-red-50 hover:text-red-600" aria-label="Delete update"><Trash2 className="h-4 w-4" /></button>}
    </div>
    {post.projectTitle && <div className="px-4 sm:px-5"><span className="inline-flex items-center gap-2 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-700"><MessageSquare className="h-3.5 w-3.5" />{post.projectTitle}</span></div>}
    {post.body && <p className="whitespace-pre-wrap px-4 py-3 text-sm leading-7 text-slate-700 sm:px-5">{post.body}</p>}
    {post.imageUrl && <div className="border-y border-slate-100 bg-slate-50"><img crossOrigin="use-credentials" src={imageUrl(post.imageUrl)} alt="Project update" className="max-h-[32rem] w-full object-contain" /></div>}
    <div className="flex flex-wrap items-center gap-4 px-4 py-2.5 text-xs text-slate-500 sm:px-5">
      <span>{post.likeCount} {post.likeCount === 1 ? 'like' : 'likes'}</span>
      <span>{post.commentCount} {post.commentCount === 1 ? 'comment' : 'comments'}</span>
      <span>{post.shareCount} {post.shareCount === 1 ? 'share' : 'shares'}</span>
    </div>
    <div className="grid grid-cols-2 gap-2 border-y border-slate-100 px-4 py-2 sm:grid-cols-4 sm:px-5">
      <button onClick={() => onLike(post)} className={`inline-flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-bold transition ${post.likedByViewer ? 'bg-green-50 text-green-700' : 'text-slate-600 hover:bg-slate-50'}`}><Heart className={`h-4 w-4 ${post.likedByViewer ? 'fill-current' : ''}`} />Like</button>
      <button onClick={() => document.getElementById(`comment-${post.id}`)?.focus()} className="inline-flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"><MessageCircle className="h-4 w-4" />Comment</button>
      <button onClick={() => onShare(post)} className="inline-flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"><Share2 className="h-4 w-4" />Share to DM</button>
      {post.authorId !== user.id && <button onClick={() => onMessage(post.authorId)} className="inline-flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"><Users className="h-4 w-4" />Ask for update</button>}
    </div>
    {post.recentComments?.length > 0 && <div className="space-y-2 px-4 py-3 sm:px-5">
      {post.recentComments.map((item) => <div key={item.id} className="flex items-start gap-2.5">
        <Avatar name={item.authorName} src={item.authorAvatarUrl} size="h-8 w-8" />
        <div className="min-w-0 flex-1 rounded-xl bg-slate-50 px-3 py-2">
          <div className="flex items-center justify-between gap-2"><p className="text-xs font-bold text-slate-800">{item.authorName}</p><span className="text-[10px] text-slate-400">{timeAgo(item.createdAt)}</span></div>
          <p className="mt-0.5 whitespace-pre-wrap text-xs leading-5 text-slate-600">{item.body}</p>
        </div>
        {(item.authorId === user.id || ['owner', 'admin'].includes(user.role)) && <button onClick={() => onDeleteComment(item.id, post.id)} className="rounded-lg p-1.5 text-slate-300 hover:bg-red-50 hover:text-red-600" aria-label="Delete comment"><X className="h-3.5 w-3.5" /></button>}
      </div>)}
    </div>}
    <form onSubmit={submitComment} className="flex items-center gap-2 border-t border-slate-100 px-4 py-3 sm:px-5">
      <input id={`comment-${post.id}`} value={comment} maxLength={1000} onChange={(event) => setComment(event.target.value)} placeholder="Write a comment…" className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm" />
      <button disabled={busy || !comment.trim()} className="inline-flex items-center gap-2 rounded-xl bg-green-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">{busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}Post</button>
    </form>
    {error && <p role="alert" className="px-4 pb-3 text-xs text-red-700 sm:px-5">{error}</p>}
  </article>;
}

export default function ProjectFeed({ user, navigate, onMessage }) {
  const location = useLocation();
  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [body, setBody] = useState('');
  const [projectTitle, setProjectTitle] = useState('');
  const [status, setStatus] = useState('on_track');
  const [image, setImage] = useState(null);
  const [notifyTeam, setNotifyTeam] = useState(true);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('all');
  const [sharePost, setSharePost] = useState(null);
  const highlightedId = new URLSearchParams(location.search).get('post');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const result = await apiRequest('/workspace/feed?limit=30');
      setPosts(result.posts || []);
    } catch (requestError) { setError(requestError.message || 'Could not load project updates.'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!highlightedId) return;
    const timer = window.setTimeout(() => document.getElementById(`feed-${highlightedId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 200);
    return () => window.clearTimeout(timer);
  }, [highlightedId, posts.length]);

  const visiblePosts = useMemo(() => posts.filter((post) => {
    if (filter === 'mine') return post.authorId === user.id;
    if (filter === 'all') return true;
    return post.status === filter;
  }), [posts, filter, user.id]);

  async function createPost(event) {
    event.preventDefault();
    if (!body.trim() && !image) return;
    setBusy(true); setError(''); setNotice('');
    const form = new FormData();
    form.append('body', body);
    form.append('projectTitle', projectTitle);
    form.append('status', status);
    form.append('notifyTeam', String(notifyTeam));
    if (image) form.append('image', image);
    try {
      const result = await apiRequest('/workspace/feed', { method: 'POST', body: form });
      setPosts((items) => [result.post, ...items]);
      setBody(''); setProjectTitle(''); setStatus('on_track'); setImage(null); setNotifyTeam(true);
      setNotice('Project update shared with the team.');
    } catch (requestError) { setError(requestError.message || 'Could not share this update.'); }
    finally { setBusy(false); }
  }

  async function toggleLike(post) {
    setPosts((items) => items.map((item) => item.id === post.id
      ? { ...item, likedByViewer: !post.likedByViewer, likeCount: Math.max(0, item.likeCount + (post.likedByViewer ? -1 : 1)) }
      : item));
    try {
      const result = await apiRequest(`/workspace/feed/${post.id}/like`, { method: post.likedByViewer ? 'DELETE' : 'POST' });
      setPosts((items) => items.map((item) => item.id === post.id ? { ...item, likedByViewer: !post.likedByViewer, likeCount: result.likeCount } : item));
    } catch (requestError) { setError(requestError.message || 'Could not update your reaction.'); void load(); }
  }

  async function addComment(postId, text) {
    await apiRequest(`/workspace/feed/${postId}/comments`, { method: 'POST', body: JSON.stringify({ body: text }) });
    await load();
  }

  async function deleteComment(commentId) {
    try {
      await apiRequest(`/workspace/feed/comments/${commentId}`, { method: 'DELETE' });
      await load();
    } catch (requestError) { setError(requestError.message || 'Could not delete this comment.'); }
  }

  async function deletePost(postId) {
    if (!window.confirm('Delete this project update? Comments, likes and shares will also be removed.')) return;
    try {
      await apiRequest(`/workspace/feed/${postId}`, { method: 'DELETE' });
      setPosts((items) => items.filter((item) => item.id !== postId));
      setNotice('Project update deleted.');
    } catch (requestError) { setError(requestError.message || 'Could not delete this update.'); }
  }

  return <div className="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><p className="text-xs font-bold uppercase tracking-widest text-green-700">Internal feed</p><h1 className="mt-1 font-display text-2xl font-bold text-slate-900">Project updates</h1><p className="mt-1 text-sm text-slate-500">Share progress, react, comment, and move the conversation into DMs.</p></div>
    </div>

    <form onSubmit={createPost} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex gap-3">
        <Avatar name={user.name} src={user.avatarUrl} />
        <div className="min-w-0 flex-1">
          <textarea value={body} maxLength={2000} rows={3} onChange={(event) => setBody(event.target.value)} placeholder="What is happening on your project?" className="w-full resize-y rounded-xl border border-slate-200 px-3 py-2.5 text-sm" />
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <input value={projectTitle} maxLength={120} onChange={(event) => setProjectTitle(event.target.value)} placeholder="Project name (optional)" aria-label="Project name" className="rounded-xl border border-slate-200 px-3 py-2 text-sm" />
            <select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="Project status" className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm">{STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 hover:border-green-300 hover:text-green-700"><ImagePlus className="h-4 w-4" />{image ? image.name.slice(0, 18) : 'Add photo'}<input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(event) => setImage(event.target.files?.[0] || null)} /></label>
              <label className="flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={notifyTeam} onChange={(event) => setNotifyTeam(event.target.checked)} className="h-3.5 w-3.5" />Notify the team</label>
            </div>
            <button disabled={busy || (!body.trim() && !image)} className="inline-flex items-center gap-2 rounded-xl bg-green-600 px-4 py-2 text-xs font-bold text-white hover:bg-green-700 disabled:opacity-50">{busy && <LoaderCircle className="h-4 w-4 animate-spin" />}<Send className="h-4 w-4" />Share update</button>
          </div>
        </div>
      </div>
      {error && <p role="alert" className="mt-3 flex items-center gap-2 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700"><AlertCircle className="h-4 w-4" />{error}</p>}
      {notice && <p role="status" className="mt-3 flex items-center gap-2 rounded-xl bg-green-50 px-3 py-2 text-xs text-green-800"><CheckCircle2 className="h-4 w-4" />{notice}</p>}
    </form>

    <div className="flex flex-wrap gap-2">
      {FILTERS.map((option) => <button key={option.value} onClick={() => setFilter(option.value)} className={`rounded-full px-3 py-1.5 text-xs font-bold transition ${filter === option.value ? 'bg-green-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'}`}>{option.label}</button>)}
    </div>

    {loading ? <div className="rounded-2xl border border-slate-200 bg-white py-16 text-center text-sm text-slate-400"><LoaderCircle className="mr-2 inline h-4 w-4 animate-spin" />Loading project updates…</div>
      : !visiblePosts.length ? <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-16 text-center"><MessageSquare className="mx-auto h-8 w-8 text-slate-300" /><p className="mt-3 text-sm font-semibold text-slate-600">No project updates here yet.</p><p className="mt-1 text-xs text-slate-400">Share the first update using the composer above.</p></div>
        : <div className="space-y-5">{visiblePosts.map((post) => <FeedCard key={post.id} post={post} user={user} highlighted={highlightedId === post.id} onLike={toggleLike} onComment={addComment} onDeleteComment={deleteComment} onDeletePost={deletePost} onShare={setSharePost} onMessage={onMessage} />)}</div>}
    {sharePost && <ShareDialog post={sharePost} user={user} navigate={navigate} onClose={() => setSharePost(null)} onShared={() => setNotice('Project update shared to your conversation.')} />}
  </div>;
}
