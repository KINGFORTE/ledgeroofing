import { Router } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { query } from '../db.js';
import { requireAuth } from '../auth.js';
import { notifyUsers } from '../notifications.js';
import { logAudit } from '../audit.js';
import { requireUuid, safeText } from '../validation.js';
import { privateUploadPath } from './uploads.js';
import { canReadConversation, createMessage } from './workspace.js';

const router = Router();
const imageDir = path.join(privateUploadPath, 'feed');
await fs.mkdir(imageDir, { recursive: true });

const STATUSES = new Set(['on_track', 'at_risk', 'blocked', 'completed']);
const FILENAME_RE = /^[0-9a-f-]{36}\.webp$/i;
const allowedImages = new Map([['image/jpeg', '.jpg'], ['image/png', '.png'], ['image/webp', '.webp']]);

const feedUpload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    if (!allowedImages.has(file.mimetype)) return callback(new Error('Use a JPG, PNG, or WebP image.'));
    callback(null, true);
  },
});

function uploadImage(req, res, next) {
  feedUpload.single('image')(req, res, (error) => {
    if (error) return res.status(400).json({ error: error.message });
    next();
  });
}

function isManager(role) {
  return role === 'owner' || role === 'admin';
}

function cleanText(value, maxLength = 2000) {
  return Array.from(String(value ?? ''))
    .filter((character) => {
      const code = character.codePointAt(0);
      return code === 10 || (code >= 32 && code !== 127);
    })
    .join('')
    .trim()
    .slice(0, maxLength);
}

function wantsTeamNotification(value) {
  if (value === false) return false;
  return String(value ?? '').toLowerCase() !== 'false';
}

const POST_SELECT = `
  SELECT p.id, p.author_id, p.body, p.project_title, p.status, p.image_url, p.created_at, p.updated_at,
         u.name AS author_name, u.preferred_name AS author_preferred_name,
         u.avatar_url AS author_avatar_url, u.job_title AS author_job_title, u.department AS author_department,
         (SELECT COUNT(*)::int FROM project_feed_likes l WHERE l.post_id = p.id) AS like_count,
         (SELECT COUNT(*)::int FROM project_feed_comments c WHERE c.post_id = p.id) AS comment_count,
         (SELECT COUNT(*)::int FROM project_feed_shares s WHERE s.post_id = p.id) AS share_count,
         EXISTS (SELECT 1 FROM project_feed_likes l WHERE l.post_id = p.id AND l.user_id = $1) AS liked_by_viewer,
         (SELECT jsonb_agg(jsonb_build_object(
            'id', x.id, 'authorId', x.author_id, 'authorName', x.author_name,
            'authorAvatarUrl', CASE WHEN x.avatar_url IS NULL THEN NULL
              ELSE '/api/workspace/profile/avatar/' || x.author_id::text END,
            'body', x.body, 'createdAt', x.created_at
          ) ORDER BY x.created_at)
          FROM (
            SELECT c.id, c.author_id, c.body, c.created_at, cu.name AS author_name, cu.avatar_url
            FROM project_feed_comments c
            JOIN staff_users cu ON cu.id = c.author_id
            WHERE c.post_id = p.id
            ORDER BY c.created_at ASC
            LIMIT 3
          ) x) AS recent_comments
  FROM project_feed_posts p
  JOIN staff_users u ON u.id = p.author_id AND u.active = TRUE
`;

function formatPost(row) {
  return {
    id: row.id,
    authorId: row.author_id,
    authorName: row.author_name,
    authorPreferredName: row.author_preferred_name || '',
    authorAvatarUrl: row.author_avatar_url ? `/api/workspace/profile/avatar/${row.author_id}` : null,
    authorJobTitle: row.author_job_title || '',
    authorDepartment: row.author_department || '',
    body: row.body,
    projectTitle: row.project_title || '',
    status: row.status,
    imageUrl: row.image_url ? `/api/workspace/feed/image/${row.image_url}` : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    likeCount: Number(row.like_count || 0),
    commentCount: Number(row.comment_count || 0),
    shareCount: Number(row.share_count || 0),
    likedByViewer: Boolean(row.liked_by_viewer),
    recentComments: row.recent_comments || [],
  };
}

async function loadPosts(viewerId, limit = 30, before = null) {
  const { rows } = await query(
    `${POST_SELECT}
     WHERE ($2::timestamptz IS NULL OR p.created_at < $2::timestamptz)
     ORDER BY p.created_at DESC
     LIMIT LEAST($3::int, 50)`,
    [viewerId, before, limit]
  );
  return rows.map(formatPost);
}

async function loadPost(viewerId, postId) {
  const { rows } = await query(`${POST_SELECT} WHERE p.id = $2`, [viewerId, postId]);
  return rows[0] ? formatPost(rows[0]) : null;
}

async function saveImage(file) {
  const filename = `${randomUUID()}.webp`;
  const destination = path.join(imageDir, filename);
  try {
    await sharp(file.buffer)
      .rotate()
      .resize(1200, 900, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78, effort: 4 })
      .toFile(destination);
    return filename;
  } catch (error) {
    await fs.unlink(destination).catch(() => {});
    throw error;
  }
}

async function notifyTeamAboutPost(req, post, body) {
  try {
    const { rows: recipients } = await query('SELECT id FROM staff_users WHERE active = TRUE AND id <> $1', [post.authorId]);
    const { rows: authorRows } = await query('SELECT name FROM staff_users WHERE id = $1', [post.authorId]);
    const authorName = authorRows[0]?.name || 'A teammate';
    await notifyUsers(req.app.get('io'), recipients.map((row) => row.id), {
      kind: 'project_feed_post',
      title: `${authorName} posted a project update`,
      body: safeText(body, 160) || (post.projectTitle ? `Project: ${post.projectTitle}` : 'Open the feed to see the update.'),
      href: `/staff/feed?post=${post.id}`,
      eventKey: `feed-post:${post.id}`,
      senderId: post.authorId,
      email: false,
    });
  } catch (error) {
    console.error('Project feed notification failed:', error.message);
  }
}

router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const limit = Math.max(1, Math.min(50, Number(req.query.limit) || 30));
    let before = null;
    if (req.query.before) {
      const date = new Date(req.query.before);
      if (Number.isNaN(date.getTime())) return res.status(400).json({ error: 'Invalid before timestamp.' });
      before = date.toISOString();
    }
    res.json({ posts: await loadPosts(req.auth.sub, limit, before) });
  } catch (error) { next(error); }
});

router.get('/image/:filename', async (req, res, next) => {
  try {
    const filename = path.basename(req.params.filename);
    if (!FILENAME_RE.test(filename)) return res.status(404).end();
    res.set('Cache-Control', 'private, max-age=300');
    res.sendFile(path.join(imageDir, filename), { dotfiles: 'deny' }, (error) => {
      if (error && !res.headersSent) res.status(error.statusCode || 404).end();
    });
  } catch (error) { next(error); }
});

router.post('/', uploadImage, async (req, res, next) => {
  let savedImage = null;
  try {
    const payload = req.body || {};
    const body = cleanText(payload.body, 2000);
    if (!body && !req.file) return res.status(400).json({ error: 'Write an update or attach an image.' });
    const projectTitle = safeText(payload.projectTitle, 120);
    const status = safeText(payload.status || 'on_track', 30);
    if (!STATUSES.has(status)) return res.status(400).json({ error: 'Choose a valid project status.' });

    if (req.file) savedImage = await saveImage(req.file);
    const { rows } = await query(
      `INSERT INTO project_feed_posts (author_id, body, project_title, status, image_url)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, author_id, body, project_title, status, image_url, created_at, updated_at`,
      [req.auth.sub, body, projectTitle, status, savedImage]
    );
    const post = await loadPost(req.auth.sub, rows[0].id);
    void logAudit({ actorId: req.auth.sub, action: 'feed.post_create', entityType: 'project_feed_post', entityId: post.id, details: { status, hasImage: Boolean(savedImage) } });
    if (wantsTeamNotification(payload.notifyTeam)) await notifyTeamAboutPost(req, post, body);
    res.status(201).json({ post });
  } catch (error) {
    if (savedImage) await fs.unlink(path.join(imageDir, savedImage)).catch(() => {});
    next(error);
  }
});

router.get('/:postId', async (req, res, next) => {
  try {
    const postId = requireUuid(req.params.postId, 'post');
    const post = await loadPost(req.auth.sub, postId);
    if (!post) return res.status(404).json({ error: 'Project update not found.' });
    res.json({ post });
  } catch (error) { next(error); }
});

router.post('/:postId/like', async (req, res, next) => {
  try {
    const postId = requireUuid(req.params.postId, 'post');
    const { rows: targets } = await query(
      `SELECT p.author_id, p.project_title FROM project_feed_posts p
       JOIN staff_users u ON u.id = p.author_id AND u.active = TRUE WHERE p.id = $1`,
      [postId]
    );
    if (!targets[0]) return res.status(404).json({ error: 'Project update not found.' });
    const { rows } = await query(
      `INSERT INTO project_feed_likes (post_id, user_id) VALUES ($1, $2)
       ON CONFLICT (post_id, user_id) DO NOTHING RETURNING post_id`,
      [postId, req.auth.sub]
    );
    if (rows[0] && targets[0].author_id !== req.auth.sub) {
      const { rows: actor } = await query('SELECT name FROM staff_users WHERE id = $1', [req.auth.sub]);
      await notifyUsers(req.app.get('io'), [targets[0].author_id], {
        kind: 'project_feed_like',
        title: `${actor[0]?.name || 'A teammate'} liked your project update`,
        body: targets[0].project_title || 'Your project update got a reaction.',
        href: `/staff/feed?post=${postId}`,
        eventKey: `feed-like:${postId}:${req.auth.sub}`,
        email: false,
        senderId: req.auth.sub,
      });
    }
    const count = await query('SELECT COUNT(*)::int AS count FROM project_feed_likes WHERE post_id = $1', [postId]);
    void logAudit({ actorId: req.auth.sub, action: 'feed.like', entityType: 'project_feed_post', entityId: postId });
    res.status(rows[0] ? 201 : 200).json({ liked: true, likeCount: count.rows[0].count });
  } catch (error) { next(error); }
});

router.delete('/:postId/like', async (req, res, next) => {
  try {
    const postId = requireUuid(req.params.postId, 'post');
    await query('DELETE FROM project_feed_likes WHERE post_id = $1 AND user_id = $2', [postId, req.auth.sub]);
    const count = await query('SELECT COUNT(*)::int AS count FROM project_feed_likes WHERE post_id = $1', [postId]);
    res.json({ liked: false, likeCount: count.rows[0].count });
  } catch (error) { next(error); }
});

router.post('/:postId/comments', async (req, res, next) => {
  try {
    const postId = requireUuid(req.params.postId, 'post');
    const body = cleanText(req.body?.body, 1000);
    if (!body) return res.status(400).json({ error: 'Write a comment first.' });
    const { rows: targets } = await query(
      `SELECT p.author_id, p.project_title FROM project_feed_posts p
       JOIN staff_users u ON u.id = p.author_id AND u.active = TRUE WHERE p.id = $1`,
      [postId]
    );
    if (!targets[0]) return res.status(404).json({ error: 'Project update not found.' });
    const { rows } = await query(
      `INSERT INTO project_feed_comments (post_id, author_id, body) VALUES ($1, $2, $3)
       RETURNING id, post_id, author_id, body, created_at`,
      [postId, req.auth.sub, body]
    );
    const { rows: actorRows } = await query(
      `SELECT id, name, avatar_url FROM staff_users WHERE id = $1`,
      [req.auth.sub]
    );
    const actor = actorRows[0] || {};
    const comment = {
      ...rows[0],
      authorName: actor.name || 'You',
      authorAvatarUrl: actor.avatar_url ? `/api/workspace/profile/avatar/${actor.id}` : null,
    };
    const { rows: recipients } = await query(
      `SELECT DISTINCT user_id FROM (
         SELECT $1::uuid AS user_id
         UNION SELECT author_id FROM project_feed_comments WHERE post_id = $2
       ) ids WHERE user_id <> $3 AND user_id IS NOT NULL`,
      [targets[0].author_id, postId, req.auth.sub]
    );
    await notifyUsers(req.app.get('io'), recipients.map((row) => row.user_id), {
      kind: 'project_feed_comment',
      title: `${actor.name || 'A teammate'} commented on your project update`,
      body: safeText(body, 160),
      href: `/staff/feed?post=${postId}`,
      eventKey: `feed-comment:${rows[0].id}`,
      email: false,
      senderId: req.auth.sub,
    });
    void logAudit({ actorId: req.auth.sub, action: 'feed.comment_create', entityType: 'project_feed_comment', entityId: rows[0].id, details: { postId } });
    res.status(201).json({ comment });
  } catch (error) { next(error); }
});

router.delete('/comments/:commentId', async (req, res, next) => {
  try {
    const commentId = requireUuid(req.params.commentId, 'comment');
    const { rows } = await query('SELECT id, post_id, author_id FROM project_feed_comments WHERE id = $1', [commentId]);
    if (!rows[0]) return res.status(404).json({ error: 'Comment not found.' });
    if (!isManager(req.auth.role) && rows[0].author_id !== req.auth.sub) {
      return res.status(403).json({ error: 'You can only remove your own comments.' });
    }
    await query('DELETE FROM project_feed_comments WHERE id = $1', [commentId]);
    void logAudit({ actorId: req.auth.sub, action: 'feed.comment_delete', entityType: 'project_feed_comment', entityId: commentId });
    res.status(204).end();
  } catch (error) { next(error); }
});

router.post('/:postId/share', async (req, res, next) => {
  try {
    const postId = requireUuid(req.params.postId, 'post');
    const conversationId = requireUuid(req.body?.conversationId, 'conversation');
    if (!(await canReadConversation(conversationId, req.auth.sub))) {
      return res.status(403).json({ error: 'You do not have access to that conversation.' });
    }
    const { rows: posts } = await query(
      `SELECT p.id, p.author_id, p.body, p.project_title FROM project_feed_posts p
       JOIN staff_users u ON u.id = p.author_id AND u.active = TRUE WHERE p.id = $1`,
      [postId]
    );
    if (!posts[0]) return res.status(404).json({ error: 'Project update not found.' });
    const post = posts[0];
    const href = `/staff/feed?post=${postId}`;
    const title = post.project_title || 'Project update';
    const messageBody = `Shared a project update: ${title}\n\n${safeText(post.body, 400)}\n\n${href}`;
    const { rows: shared } = await query(
      `INSERT INTO project_feed_shares (post_id, shared_by, conversation_id) VALUES ($1, $2, $3)
       RETURNING id, post_id, shared_by, conversation_id, created_at`,
      [postId, req.auth.sub, conversationId]
    );
    const message = await createMessage({ conversationId, senderId: req.auth.sub, body: messageBody });
    const io = req.app.get('io');
    if (io) io.to(`conversation:${conversationId}`).emit('message:new', { conversationId, message });

    const { rows: conversations } = await query('SELECT type, name FROM conversations WHERE id = $1', [conversationId]);
    const conversation = conversations[0] || {};
    const { rows: recipients } = await query(
      `SELECT cm.user_id FROM conversation_members cm
       JOIN staff_users u ON u.id = cm.user_id AND u.active = TRUE
       WHERE cm.conversation_id = $1 AND cm.user_id <> $2`,
      [conversationId, req.auth.sub]
    );
    await notifyUsers(io, recipients.map((row) => row.user_id), {
      kind: 'new_message',
      title: conversation.type === 'dm' ? 'New direct message' : `New message in ${conversation.name || 'a channel'}`,
      body: safeText(messageBody, 160),
      href: conversation.type === 'dm' ? `/staff/messages/${conversationId}` : `/staff/workspace?conversation=${conversationId}`,
      eventKey: `message:${message.id}`,
      conversationId,
      senderId: req.auth.sub,
      messageId: message.id,
      email: false,
    });
    if (post.author_id !== req.auth.sub) {
      const { rows: actorRows } = await query('SELECT name FROM staff_users WHERE id = $1', [req.auth.sub]);
      await notifyUsers(io, [post.author_id], {
        kind: 'project_feed_share',
        title: `${actorRows[0]?.name || 'A teammate'} shared your project update`,
        body: `Shared to ${conversation.type === 'dm' ? 'a direct message' : conversation.name || 'a channel'}.`,
        href,
        eventKey: `feed-share:${postId}:${req.auth.sub}`,
        email: false,
        senderId: req.auth.sub,
      });
    }
    void logAudit({ actorId: req.auth.sub, action: 'feed.share', entityType: 'project_feed_post', entityId: postId, details: { conversationId } });
    res.status(201).json({ share: shared[0], message });
  } catch (error) { next(error); }
});

router.delete('/:postId', async (req, res, next) => {
  try {
    const postId = requireUuid(req.params.postId, 'post');
    const { rows } = await query('SELECT author_id, image_url FROM project_feed_posts WHERE id = $1', [postId]);
    if (!rows[0]) return res.status(404).json({ error: 'Project update not found.' });
    if (!isManager(req.auth.role) && rows[0].author_id !== req.auth.sub) {
      return res.status(403).json({ error: 'You can only remove your own updates.' });
    }
    await query('DELETE FROM project_feed_posts WHERE id = $1', [postId]);
    const filename = path.basename(rows[0].image_url || '');
    if (FILENAME_RE.test(filename)) await fs.unlink(path.join(imageDir, filename)).catch(() => {});
    void logAudit({ actorId: req.auth.sub, action: 'feed.post_delete', entityType: 'project_feed_post', entityId: postId });
    res.status(204).end();
  } catch (error) { next(error); }
});

export default router;
