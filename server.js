'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const dns = require('node:dns').promises;
const net = require('node:net');
const { version: APP_VERSION } = require('./package.json');

const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.PURE_DATA_DIR || process.env.DATA_DIR || path.join(__dirname, 'data'));
const PUBLIC_DIR = path.join(__dirname, 'public');
const ASSETS_DIR = path.join(DATA_DIR, 'assets');
const DATA_FILE = path.join(DATA_DIR, 'bookmarks.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const LEGACY_SQLITE_FILE = path.join(DATA_DIR, 'purenav.db');

const COOKIE_NAME = 'pn_session';
const SESSION_TTL_DAYS = Math.max(1, parseInt(process.env.PURE_SESSION_TTL_DAYS || '14', 10) || 14);
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * SESSION_TTL_DAYS;
const TRUST_PROXY = process.env.PURE_TRUST_PROXY === '1';
const FORCE_SECURE_COOKIE = process.env.PURE_SECURE_COOKIE === '1';
const MAX_BODY_BYTES = 8 * 1024 * 1024; // 8MB for large bookmark imports

const loginAttempts = new Map();
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_ATTEMPTS = 10;

const DEFAULT_DATA = {
  version: 2,
  settings: {
    siteTitle: 'PureNav',
    siteSubtitle: '清爽的个人网址收藏空间',
    showClock: true,
    defaultEngine: 'google',
    wallpaper: 'mist',
    customWallpaperUrl: '',
    openInNewTab: true,
  },
  categories: [
    { id: 'cat-work', name: '常用效率', icon: 'spark', parentId: null },
    { id: 'cat-work-note', name: '文档与协作', icon: 'folder', parentId: 'cat-work' },
    { id: 'cat-work-tool', name: '白板与翻译', icon: 'folder', parentId: 'cat-work' },
    { id: 'cat-dev', name: 'AI 与开发', icon: 'code', parentId: null },
    { id: 'cat-dev-ai', name: 'AI 对话助手', icon: 'folder', parentId: 'cat-dev' },
    { id: 'cat-dev-cloud', name: '文档与部署', icon: 'folder', parentId: 'cat-dev' },
    { id: 'cat-design', name: '设计与灵感', icon: 'palette', parentId: null },
    { id: 'cat-design-ui', name: '界面与社区', icon: 'folder', parentId: 'cat-design' },
    { id: 'cat-design-asset', name: '图库与图标', icon: 'folder', parentId: 'cat-design' },
    { id: 'cat-read', name: '资讯与日常', icon: 'compass', parentId: null },
    { id: 'cat-read-media', name: '视频与阅读', icon: 'folder', parentId: 'cat-read' },
    { id: 'cat-read-life', name: '评测与发现', icon: 'folder', parentId: 'cat-read' },
  ],
  bookmarks: [
    { id: 'bm-1', categoryId: 'cat-work-note', title: 'GitHub', url: 'https://github.com', desc: '代码托管与开源协作平台', icon: '', color: '#24292F', pinned: true },
    { id: 'bm-2', categoryId: 'cat-work-note', title: 'Notion', url: 'https://www.notion.so', desc: '文档、笔记与个人知识库', icon: '', color: '#1F2329', pinned: true },
    { id: 'bm-3', categoryId: 'cat-work-tool', title: 'Excalidraw', url: 'https://excalidraw.com', desc: '手绘风格在线白板与架构图', icon: '', color: '#6965DB', pinned: false },
    { id: 'bm-4', categoryId: 'cat-work-tool', title: 'DeepL 翻译', url: 'https://www.deepl.com/translator', desc: '精准自然的多语言文本翻译', icon: '', color: '#0F2B46', pinned: false },
    { id: 'bm-5', categoryId: 'cat-work-note', title: '飞书文档', url: 'https://www.feishu.cn', desc: '云端协作文档与日程管理', icon: '', color: '#3370FF', pinned: false },
    { id: 'bm-6', categoryId: 'cat-dev-ai', title: 'Claude', url: 'https://claude.ai', desc: '对话式智能助手与代码协作', icon: '', color: '#C6613F', pinned: true },
    { id: 'bm-7', categoryId: 'cat-dev-ai', title: 'ChatGPT', url: 'https://chatgpt.com', desc: '多模态 AI 对话与检索', icon: '', color: '#10A37F', pinned: true },
    { id: 'bm-8', categoryId: 'cat-dev-cloud', title: 'MDN Web Docs', url: 'https://developer.mozilla.org', desc: '权威前端技术文档与参考', icon: '', color: '#1B1B1B', pinned: false },
    { id: 'bm-9', categoryId: 'cat-dev-cloud', title: 'Vercel', url: 'https://vercel.com', desc: '现代 Web 应用零配置部署', icon: '', color: '#171717', pinned: false },
    { id: 'bm-10', categoryId: 'cat-dev-cloud', title: 'Cloudflare', url: 'https://dash.cloudflare.com', desc: 'DNS、CDN 与边缘网络控制面板', icon: '', color: '#F38020', pinned: false },
    { id: 'bm-11', categoryId: 'cat-design-ui', title: 'Figma', url: 'https://www.figma.com', desc: '云端界面设计与原型协作', icon: '', color: '#A259FF', pinned: true },
    { id: 'bm-12', categoryId: 'cat-design-asset', title: 'Unsplash', url: 'https://unsplash.com', desc: '高质量无版权摄影图库', icon: '', color: '#222222', pinned: false },
    { id: 'bm-13', categoryId: 'cat-design-asset', title: 'Lucide Icons', url: 'https://lucide.dev', desc: '清爽一致的开源矢量图标集', icon: '', color: '#F56565', pinned: false },
    { id: 'bm-14', categoryId: 'cat-design-ui', title: 'Dribbble', url: 'https://dribbble.com', desc: '界面与视觉设计灵感社区', icon: '', color: '#EA4C89', pinned: false },
    { id: 'bm-15', categoryId: 'cat-read-media', title: '哔哩哔哩', url: 'https://www.bilibili.com', desc: '视频学习、科技与日常娱乐', icon: '', color: '#FB7299', pinned: false },
    { id: 'bm-16', categoryId: 'cat-read-life', title: '少数派', url: 'https://sspai.com', desc: '数字生活、效率工具与评测', icon: '', color: '#D71A1B', pinned: false },
    { id: 'bm-17', categoryId: 'cat-read-media', title: '微信读书', url: 'https://weread.qq.com', desc: '网页端电子书阅读与笔记', icon: '', color: '#1B88EE', pinned: false },
    { id: 'bm-18', categoryId: 'cat-read-life', title: '豆瓣', url: 'https://www.douban.com', desc: '书影音评分与兴趣发现', icon: '', color: '#00B51D', pinned: false },
  ],
};

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function writeJsonAtomic(filePath, obj) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function normalizeBookmarkUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const port = parsed.port ? `:${parsed.port}` : '';
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    const params = [...parsed.searchParams.entries()]
      .filter(([k]) => !/^utm_|^ref$|^fbclid$|^gclid$/i.test(k))
      .sort(([a], [b]) => a.localeCompare(b));
    const qs = params.length > 0 ? `?${new URLSearchParams(params).toString()}` : '';
    return `${host}${port}${pathname}${qs}`;
  } catch {
    return String(rawUrl || '').trim().toLowerCase().replace(/\/+$/, '');
  }
}

function hashPassword(password) {
  const N = 32768;
  const r = 8;
  const p = 1;
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(String(password).normalize('NFKC'), salt, 32, { N, r, p, maxmem: 128 * N * r * 2 });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  if (storedHash.startsWith('scrypt$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 6) return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) return false;
    try {
      const salt = Buffer.from(parts[4], 'base64url');
      const expected = Buffer.from(parts[5], 'base64url');
      const derived = crypto.scryptSync(String(password).normalize('NFKC'), salt, expected.length, {
        N,
        r,
        p,
        maxmem: 128 * N * r * 2,
      });
      return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }
  if (storedHash.includes(':')) {
    const [salt, keyHex] = storedHash.split(':');
    try {
      const derived = crypto.scryptSync(String(password), salt, 64);
      const keyBuf = Buffer.from(keyHex, 'hex');
      return derived.length === keyBuf.length && crypto.timingSafeEqual(derived, keyBuf);
    } catch {
      return false;
    }
  }
  return false;
}

function isSafeHttpUrl(raw) {
  if (typeof raw !== 'string') return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function isSafeIconUrl(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.startsWith('/uploads/') && !trimmed.includes('..')) return true;
  return isSafeHttpUrl(trimmed);
}

function sanitizeString(val, maxLen = 200) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function sanitizeId(val, prefix) {
  const s = typeof val === 'string' ? val.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) : '';
  return s || `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
}

function sanitizeState(input) {
  const rawSettings = (input && typeof input.settings === 'object' && input.settings) || {};
  const allowedWallpapers = new Set(['mist', 'glacier', 'apricot', 'botanical', 'midnight', 'custom']);
  const allowedEngines = new Set(['google', 'bing', 'baidu', 'duckduckgo', 'github']);

  const settings = {
    siteTitle: sanitizeString(rawSettings.siteTitle, 40) || DEFAULT_DATA.settings.siteTitle,
    siteSubtitle: sanitizeString(rawSettings.siteSubtitle, 80) || '',
    showClock: rawSettings.showClock !== false,
    defaultEngine: allowedEngines.has(rawSettings.defaultEngine) ? rawSettings.defaultEngine : 'google',
    wallpaper: allowedWallpapers.has(rawSettings.wallpaper) ? rawSettings.wallpaper : 'mist',
    customWallpaperUrl: isSafeHttpUrl(rawSettings.customWallpaperUrl) ? rawSettings.customWallpaperUrl.trim().slice(0, 600) : '',
    openInNewTab: rawSettings.openInNewTab !== false,
  };

  const rawCategories = Array.isArray(input?.categories) ? input.categories : [];
  const seenCatIds = new Set();
  const categories = [];
  for (const c of rawCategories) {
    if (!c || typeof c !== 'object') continue;
    const name = sanitizeString(c.name, 40);
    if (!name) continue;
    let id = sanitizeId(c.id, 'cat');
    while (seenCatIds.has(id)) id = `cat-${crypto.randomBytes(4).toString('hex')}`;
    seenCatIds.add(id);
    const rawParent = typeof c.parentId === 'string' && c.parentId.trim() ? c.parentId.trim() : null;
    categories.push({ id, name, icon: sanitizeString(c.icon, 24) || 'folder', parentId: rawParent });
  }

  const catById = new Map(categories.map((c) => [c.id, c]));
  for (const c of categories) {
    if (!c.parentId || c.parentId === c.id || !catById.has(c.parentId)) c.parentId = null;
  }
  for (const c of categories) {
    if (c.parentId) {
      const parent = catById.get(c.parentId);
      if (!parent || parent.parentId !== null) {
        let ancestor = parent;
        let guard = 0;
        while (ancestor && ancestor.parentId && guard < 10) {
          ancestor = catById.get(ancestor.parentId);
          guard += 1;
        }
        c.parentId = ancestor && ancestor.id !== c.id ? ancestor.id : null;
      }
    }
  }

  if (categories.length === 0 || !categories.some((c) => !c.parentId)) {
    const defId = seenCatIds.has('cat-default') ? `cat-${crypto.randomBytes(4).toString('hex')}` : 'cat-default';
    categories.unshift({ id: defId, name: '默认收藏', icon: 'folder', parentId: null });
    seenCatIds.add(defId);
  }

  const fallbackCatId = categories[0].id;
  const rawBookmarks = Array.isArray(input?.bookmarks) ? input.bookmarks : [];
  const seenBmIds = new Set();
  const bookmarks = [];

  for (const b of rawBookmarks) {
    if (!b || typeof b !== 'object') continue;
    const rawUrl = sanitizeString(b.url, 2048);
    const normalizedUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : (rawUrl ? `https://${rawUrl}` : '');
    if (!isSafeHttpUrl(normalizedUrl)) continue;
    let id = sanitizeId(b.id, 'bm');
    while (seenBmIds.has(id)) id = `bm-${crypto.randomBytes(4).toString('hex')}`;
    seenBmIds.add(id);

    let title = sanitizeString(b.title, 80);
    if (!title) {
      try { title = new URL(normalizedUrl).hostname.replace(/^www\./, ''); } catch { title = '未命名网址'; }
    }

    const icon = isSafeIconUrl(b.icon) ? b.icon.trim().slice(0, 600) : '';
    const color = /^#[0-9a-fA-F]{6}$/.test(b.color || '') ? b.color : '';
    const categoryId = seenCatIds.has(b.categoryId) ? b.categoryId : fallbackCatId;
    const lanUrl = isSafeHttpUrl(b.lanUrl) ? b.lanUrl.trim().slice(0, 1200) : '';

    bookmarks.push({
      id,
      categoryId,
      title,
      url: normalizedUrl,
      ...(lanUrl ? { lanUrl } : {}),
      desc: sanitizeString(b.desc, 200),
      icon,
      color,
      pinned: Boolean(b.pinned),
    });
  }

  return { version: 2, settings, categories, bookmarks };
}

function convertPureNavV1Payload({ groups = [], items = [], assets = [], settingsRows = [] }) {
  const sortedGroups = [...groups].sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
  const rawGroupById = new Map(sortedGroups.map((g) => [String(g.id), g]));
  const assetKeyById = new Map(assets.map((a) => [String(a.id), String(a.storage_key)]));

  const categories = [];
  const catByKey = new Map();
  const groupIdMap = new Map();

  function ensureCat(preferredId, name, parentId, icon = 'folder') {
    const cleanName = sanitizeString(name, 40) || '未命名分组';
    const key = `${parentId || 'ROOT'}::${cleanName.toLowerCase()}`;
    if (catByKey.has(key)) return catByKey.get(key);
    const id = sanitizeId(preferredId, 'cat');
    categories.push({ id, name: cleanName, icon: sanitizeString(icon, 24) || 'folder', parentId });
    catByKey.set(key, id);
    return id;
  }

  function resolvePathSegments(group) {
    const segs = [];
    let cur = group;
    let guard = 0;
    while (cur && guard < 10) {
      const rawName = String(cur.name || '').trim();
      if (rawName.includes(' / ')) {
        const parts = rawName.split(' / ').map((s) => s.trim()).filter(Boolean);
        segs.unshift(...parts);
      } else if (rawName) {
        segs.unshift(rawName);
      }
      const pId = cur.parent_id ?? cur.parentId ?? null;
      cur = pId ? rawGroupById.get(String(pId)) : null;
      guard += 1;
    }
    return segs.length > 0 ? segs : ['未命名分组'];
  }

  for (const g of sortedGroups) {
    if (g.enabled === 0) continue;
    const segs = resolvePathSegments(g);
    if (segs.length === 1) {
      const id = ensureCat(String(g.id), segs[0], null, g.icon || 'folder');
      groupIdMap.set(String(g.id), id);
    } else {
      const rootId = ensureCat(`root-${segs[0]}`, segs[0], null, 'folder');
      const subName = segs.slice(1).join(' / ').slice(0, 40);
      const subId = ensureCat(String(g.id), subName, rootId, g.icon || 'folder');
      groupIdMap.set(String(g.id), subId);
    }
  }

  const sortedItems = [...items].sort((a, b) => {
    const pDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pDiff !== 0) return pDiff;
    return Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0);
  });

  const bookmarks = [];
  for (const it of sortedItems) {
    if (it.enabled === 0) continue;
    let icon = '';
    const iconType = String(it.icon_type || 'auto');
    if (iconType === 'url' && it.icon_ref) icon = String(it.icon_ref);
    else if (iconType === 'asset' && it.icon_asset_id) {
      const sk = assetKeyById.get(String(it.icon_asset_id));
      if (sk) icon = `/uploads/${sk}`;
    }
    const mappedCatId = groupIdMap.get(String(it.group_id ?? it.groupId ?? '')) || categories[0]?.id || 'cat-default';
    bookmarks.push({
      id: sanitizeId(String(it.id || ''), 'bm'),
      categoryId: mappedCatId,
      title: String(it.title || ''),
      url: String(it.url || ''),
      lanUrl: it.lan_url || it.lanUrl || '',
      desc: String(it.description || it.desc || ''),
      icon,
      color: '',
      pinned: it.pinned === 1 || it.pinned === true,
    });
  }

  const settings = { ...DEFAULT_DATA.settings };
  for (const row of settingsRows) {
    try {
      const val = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
      if (row.key === 'site.identity' && val?.title) settings.siteTitle = sanitizeString(val.title, 40) || settings.siteTitle;
      if (row.key === 'site.identity' && val?.description) settings.siteSubtitle = sanitizeString(val.description, 80);
    } catch {}
  }

  return sanitizeState({ settings, categories, bookmarks });
}

function tryMigrateLegacySqlite() {
  if (!fs.existsSync(LEGACY_SQLITE_FILE)) return null;
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {
    console.warn('[PureNav] 检测到 purenav.db，当前 Node 版本不支持内置 node:sqlite（需 Node 22.5+），可升级 Node 22 或使用 JSON 导入迁移。');
    return null;
  }

  let sqliteDb;
  try {
    sqliteDb = new DatabaseSync(LEGACY_SQLITE_FILE, { readOnly: true });
    const tableRows = sqliteDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    const tables = new Set(tableRows.map((r) => String(r.name)));
    if (!tables.has('groups') || !tables.has('items')) return null;

    const groups = sqliteDb.prepare('SELECT * FROM groups ORDER BY sort_order ASC').all();
    const items = sqliteDb.prepare('SELECT * FROM items ORDER BY group_id ASC, sort_order ASC').all();
    const assets = tables.has('assets') ? sqliteDb.prepare('SELECT id, storage_key FROM assets').all() : [];
    const settingsRows = tables.has('settings') ? sqliteDb.prepare('SELECT key, value FROM settings').all() : [];

    let adminPasswordHash = null;
    if (tables.has('users')) {
      const adminRow = sqliteDb
        .prepare("SELECT password_hash FROM users WHERE role = 'admin' AND status = 'active' ORDER BY created_at ASC LIMIT 1")
        .get();
      if (adminRow && typeof adminRow.password_hash === 'string') adminPasswordHash = adminRow.password_hash;
    }

    const migratedData = convertPureNavV1Payload({ groups, items, assets, settingsRows });
    console.log(
      `[PureNav] 已从旧版 purenav.db 自动无损迁移 ${migratedData.categories.length} 个分类、${migratedData.bookmarks.length} 条书签${adminPasswordHash ? '与原管理员密码' : ''}（原 purenav.db 已完好保留）。`,
    );
    return { data: migratedData, adminPasswordHash };
  } catch (err) {
    console.warn('[PureNav] 读取 purenav.db 迁移时出错，将跳过自动迁移:', err.message);
    return null;
  } finally {
    try { sqliteDb?.close(); } catch {}
  }
}

function loadOrInitStorage() {
  ensureDir(DATA_DIR);
  let migrated = null;
  if (!fs.existsSync(DATA_FILE) && fs.existsSync(LEGACY_SQLITE_FILE)) {
    migrated = tryMigrateLegacySqlite();
  }

  let cfg = null;
  if (fs.existsSync(CONFIG_FILE)) {
    try {
      cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      if (process.env.RESET_ADMIN_PASSWORD === '1' && process.env.ADMIN_PASSWORD) {
        cfg.passwordHash = hashPassword(process.env.ADMIN_PASSWORD);
        cfg.isDefaultPassword = process.env.ADMIN_PASSWORD === 'admin123';
        writeJsonAtomic(CONFIG_FILE, cfg);
      }
      if (!cfg.sessionSecret) {
        cfg.sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
        writeJsonAtomic(CONFIG_FILE, cfg);
      }
    } catch { cfg = null; }
  }
  if (!cfg) {
    const useMigratedHash = Boolean(migrated?.adminPasswordHash && !process.env.ADMIN_PASSWORD);
    const initialPassword = process.env.ADMIN_PASSWORD || 'admin123';
    cfg = {
      passwordHash: useMigratedHash ? migrated.adminPasswordHash : hashPassword(initialPassword),
      isDefaultPassword: useMigratedHash ? false : (!process.env.ADMIN_PASSWORD || initialPassword === 'admin123'),
      sessionSecret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
      migratedFromSqlite: Boolean(migrated),
      createdAt: new Date().toISOString(),
    };
    writeJsonAtomic(CONFIG_FILE, cfg);
  }

  let data = null;
  if (fs.existsSync(DATA_FILE)) {
    try { data = sanitizeState(JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))); } catch { data = null; }
  }
  if (!data) {
    data = migrated ? migrated.data : JSON.parse(JSON.stringify(DEFAULT_DATA));
    writeJsonAtomic(DATA_FILE, data);
  }

  return { config: cfg, appData: data };
}

let { config, appData } = loadOrInitStorage();
let dataRevision = 1;
const bootstrapCache = new Map();
const staticFileCache = new Map();
let duplicateIndexCache = { revision: 0, exact: new Map(), domain: new Map(), catPathById: new Map() };

function bumpDataRevision() {
  dataRevision += 1;
  bootstrapCache.clear();
  duplicateIndexCache.revision = 0;
}

const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.json', '.svg']);
const BROTLI_OPTS = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } };

function pickEncoding(req) {
  const raw = String(req?.headers?.['accept-encoding'] || '').toLowerCase();
  if (!raw) return '';
  if (raw.includes('br')) return 'br';
  if (raw.includes('gzip')) return 'gzip';
  return '';
}

function makeWeakEtag(tagInput) {
  const hash = crypto.createHash('sha1').update(tagInput).digest('base64url').slice(0, 16);
  return `W/"${hash}"`;
}

function isEtagMatch(req, etag) {
  const header = req?.headers?.['if-none-match'];
  if (!header || !etag) return false;
  if (header.trim() === '*') return true;
  const stripWeak = (v) => v.trim().replace(/^W\//, '');
  const target = stripWeak(etag);
  return header.split(',').some((part) => stripWeak(part) === target);
}

function getEncodedBuffer(entry, encoding) {
  if (encoding === 'br') {
    if (!entry.br) entry.br = zlib.brotliCompressSync(entry.raw, BROTLI_OPTS);
    return { buf: entry.br, encoding: 'br' };
  }
  if (encoding === 'gzip') {
    if (!entry.gzip) entry.gzip = zlib.gzipSync(entry.raw, { level: 6 });
    return { buf: entry.gzip, encoding: 'gzip' };
  }
  return { buf: entry.raw, encoding: '' };
}

function signSession(secret) {
  const exp = Date.now() + SESSION_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ role: 'admin', exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySession(token, secret) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return parsed && parsed.role === 'admin' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch { return false; }
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const map = {};
  if (!header) return map;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try { map[key] = decodeURIComponent(val); } catch { map[key] = val; }
  }
  return map;
}

function isAuthenticated(req) {
  const cookies = parseCookies(req);
  return verifySession(cookies[COOKIE_NAME], config.sessionSecret);
}

function buildCookieHeader(value, req, maxAgeSec) {
  const isSecure = FORCE_SECURE_COOKIE || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https') || Boolean(req.socket.encrypted);
  const parts = [`${COOKIE_NAME}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

function getClientIp(req) {
  if (TRUST_PROXY) {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.length > 0) return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function checkRateLimit(ip) {
  const now = Date.now();
  if (loginAttempts.size > 500) {
    for (const [k, v] of loginAttempts) {
      if (now - v.windowStart > RATE_WINDOW_MS) loginAttempts.delete(k);
    }
  }
  const entry = loginAttempts.get(ip);
  if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
    loginAttempts.set(ip, { windowStart: now, count: 1 });
    return true;
  }
  if (entry.count >= RATE_MAX_ATTEMPTS) return false;
  entry.count += 1;
  return true;
}

function clearRateLimit(ip) { loginAttempts.delete(ip); }

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) return true;
    if (lower.startsWith('::ffff:')) {
      const v4 = lower.slice(7);
      if (net.isIPv4(v4)) return isPrivateIp(v4);
    }
    return false;
  }
  return true;
}

async function assertSafeTarget(targetUrl) {
  const parsed = new URL(targetUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('仅支持 http 或 https 链接');
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('不支持访问局域网或本地地址');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('不支持访问内网地址');
    return parsed;
  }
  const records = await dns.lookup(host, { all: true });
  if (!records || records.length === 0) throw new Error('域名解析失败');
  for (const r of records) {
    if (isPrivateIp(r.address)) throw new Error('不支持访问内网地址');
  }
  return parsed;
}

function fetchHtmlWithLimit(targetUrl, redirectCount = 0) {
  return new Promise(async (resolve, reject) => {
    if (redirectCount > 3) return reject(new Error('重定向次数过多'));
    let parsed;
    try { parsed = await assertSafeTarget(targetUrl); } catch (err) { return reject(err); }
    const client = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    const done = (val) => { if (!settled) { settled = true; resolve(val); } };
    const fail = (err) => { if (!settled) { settled = true; reject(err); } };

    const req = client.get(
      parsed,
      {
        timeout: 4500,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; PureNavInspector/2.0)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsed).toString();
          return fetchHtmlWithLimit(nextUrl, redirectCount + 1).then(done, fail);
        }
        const chunks = [];
        let total = 0;
        const limit = 200 * 1024;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total <= limit) chunks.push(chunk);
          else res.destroy();
        });
        const finish = () => done({ statusCode: res.statusCode || 200, finalUrl: parsed.toString(), html: Buffer.concat(chunks).toString('utf8') });
        res.on('end', finish);
        res.on('close', finish);
      },
    );
    req.on('timeout', () => req.destroy(new Error('抓取超时')));
    req.on('error', fail);
  });
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(parseInt(num, 10)))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMetaFromHtml(html, baseUrl) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).slice(0, 80) : '';

  let desc = '';
  const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metaTags) {
    const nameMatch = tag.match(/\b(?:name|property)\s*=\s*["']([^"']+)["']/i);
    if (!nameMatch) continue;
    const key = nameMatch[1].toLowerCase();
    if (key === 'description' || key === 'og:description' || key === 'twitter:description') {
      const contentMatch = tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i);
      if (contentMatch && contentMatch[1].trim()) {
        desc = decodeHtmlEntities(contentMatch[1]).slice(0, 140);
        if (key === 'description') break;
      }
    }
  }

  let icon = '';
  const linkTags = html.match(/<link\b[^>]*>/gi) || [];
  const candidates = [];
  for (const tag of linkTags) {
    const relMatch = tag.match(/\brel\s*=\s*["']([^"']+)["']/i);
    if (!relMatch) continue;
    const rel = relMatch[1].toLowerCase();
    if (rel.includes('mask-icon')) continue;
    if (rel.includes('apple-touch-icon') || rel.includes('icon')) {
      const hrefMatch = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
      if (hrefMatch && hrefMatch[1].trim()) {
        const priority = rel.includes('apple-touch-icon') ? 1 : (hrefMatch[1].endsWith('.svg') ? 2 : 3);
        candidates.push({ priority, href: hrefMatch[1].trim() });
      }
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  if (candidates.length > 0) {
    try {
      const resolved = new URL(candidates[0].href, baseUrl);
      if (resolved.protocol === 'http:' || resolved.protocol === 'https:') icon = resolved.toString();
    } catch {}
  }
  if (!icon) {
    try { icon = `${new URL(baseUrl).origin}/favicon.ico`; } catch {}
  }
  return { title, desc, icon };
}

function ensureDuplicateIndex() {
  if (duplicateIndexCache.revision === dataRevision) return duplicateIndexCache;
  const byId = new Map(appData.categories.map((c) => [c.id, c]));
  const catPathById = new Map();
  for (const cat of appData.categories) {
    if (!cat.parentId) catPathById.set(cat.id, cat.name);
    else {
      const parent = byId.get(cat.parentId);
      catPathById.set(cat.id, parent ? `${parent.name} › ${cat.name}` : cat.name);
    }
  }
  const exact = new Map();
  const domain = new Map();
  for (const bm of appData.bookmarks) {
    const summary = {
      id: bm.id,
      title: bm.title,
      url: bm.url,
      categoryId: bm.categoryId,
      categoryPath: catPathById.get(bm.categoryId) || '未分类',
    };
    const norm = normalizeBookmarkUrl(bm.url);
    if (!exact.has(norm)) exact.set(norm, summary);
    try {
      const host = new URL(bm.url).hostname.toLowerCase().replace(/^www\./, '');
      if (host && !domain.has(host)) domain.set(host, summary);
    } catch {}
  }
  duplicateIndexCache = { revision: dataRevision, exact, domain, catPathById };
  return duplicateIndexCache;
}

function findDuplicateBookmark(targetUrl) {
  const idx = ensureDuplicateIndex();
  const normTarget = normalizeBookmarkUrl(targetUrl);
  const exact = idx.exact.get(normTarget) || null;
  if (exact) return { duplicate: exact, duplicateKind: 'exact' };
  let targetHost = '';
  try { targetHost = new URL(targetUrl).hostname.toLowerCase().replace(/^www\./, ''); } catch {}
  const domainMatch = targetHost ? (idx.domain.get(targetHost) || null) : null;
  return { duplicate: domainMatch, duplicateKind: domainMatch ? 'domain' : null };
}

function sendJson(res, status, data, extraHeaders = {}, req = null) {
  const raw = Buffer.from(JSON.stringify(data), 'utf8');
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders };
  const enc = raw.length > 1024 ? pickEncoding(req) : '';
  if (enc) {
    const out = enc === 'br' ? zlib.brotliCompressSync(raw, BROTLI_OPTS) : zlib.gzipSync(raw, { level: 6 });
    headers['Content-Encoding'] = enc;
    headers.Vary = headers.Vary ? `${headers.Vary}, Accept-Encoding` : 'Accept-Encoding';
    headers['Content-Length'] = out.length;
    res.writeHead(status, headers);
    return res.end(out);
  }
  headers['Content-Length'] = raw.length;
  res.writeHead(status, headers);
  res.end(raw);
}

function getBootstrapCacheEntry(authed) {
  const isDefault = config.isDefaultPassword === true;
  const migrated = config.migratedFromSqlite === true;
  const key = `${authed ? '1' : '0'}:${isDefault ? '1' : '0'}:${migrated ? '1' : '0'}`;
  let entry = bootstrapCache.get(key);
  if (entry) return entry;
  const safeData = authed ? appData : { ...appData, bookmarks: appData.bookmarks.map(({ lanUrl, ...rest }) => rest) };
  const payload = {
    authenticated: authed,
    isDefaultPassword: isDefault,
    migratedFromSqlite: migrated,
    data: safeData,
  };
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  entry = {
    raw,
    gzip: null,
    br: null,
    etag: makeWeakEtag(`boot:${dataRevision}:${key}:${raw.length}`),
  };
  bootstrapCache.set(key, entry);
  return entry;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { const text = Buffer.concat(chunks).toString('utf8'); resolve(text ? JSON.parse(text) : {}); }
      catch { reject(new Error('无效的 JSON 数据')); }
    });
    req.on('error', reject);
  });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
};

function serveUploadedAsset(req, res, pathname) {
  const key = path.basename(pathname.slice('/uploads/'.length));
  if (!key || key.includes('..')) { res.writeHead(400); return res.end('Bad Request'); }
  const fullPath = path.join(ASSETS_DIR, key);
  if (!fullPath.startsWith(ASSETS_DIR + path.sep) || !fs.existsSync(fullPath)) { res.writeHead(404); return res.end('Not Found'); }
  const ext = path.extname(fullPath).toLowerCase();
  if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) { res.writeHead(403); return res.end('Forbidden'); }
  const stat = fs.statSync(fullPath);
  const etag = `W/"asset-${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
  if (isEtagMatch(req, etag)) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'public, max-age=31536000, immutable' });
    return res.end();
  }
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    ETag: etag,
    'Cache-Control': 'public, max-age=31536000, immutable',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(fullPath).pipe(res);
}

function getCachedStaticFile(fullPath, ext) {
  const stat = fs.statSync(fullPath);
  const cached = staticFileCache.get(fullPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached;
  if (stat.size > 2 * 1024 * 1024) return null;
  const raw = fs.readFileSync(fullPath);
  const entry = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    raw,
    gzip: null,
    br: null,
    compressible: COMPRESSIBLE_EXTS.has(ext) && raw.length > 512,
    contentType: MIME_TYPES[ext] || 'application/octet-stream',
    cacheControl: ext === '.html' ? 'no-cache' : 'public, max-age=86400',
    etag: `W/"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`,
  };
  staticFileCache.set(fullPath, entry);
  return entry;
}

function serveStatic(req, res, pathname) {
  let relPath = pathname === '/' ? '/index.html' : pathname;
  try { relPath = decodeURIComponent(relPath); } catch { res.writeHead(400); return res.end('Bad Request'); }
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
  let fullPath = path.join(PUBLIC_DIR, safePath);

  if (!(fullPath === PUBLIC_DIR || fullPath.startsWith(PUBLIC_DIR + path.sep)) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    const fallback = path.join(PUBLIC_DIR, 'index.html');
    if (fs.existsSync(fallback)) fullPath = fallback;
    else { res.writeHead(404); return res.end('Not Found'); }
  }

  const ext = path.extname(fullPath).toLowerCase();
  const entry = getCachedStaticFile(fullPath, ext);
  if (!entry) {
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=86400' });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(fullPath).pipe(res);
  }

  if (isEtagMatch(req, entry.etag)) {
    res.writeHead(304, { ETag: entry.etag, 'Cache-Control': entry.cacheControl, Vary: 'Accept-Encoding' });
    return res.end();
  }

  const enc = entry.compressible ? pickEncoding(req) : '';
  const { buf, encoding } = getEncodedBuffer(entry, enc);
  const headers = {
    'Content-Type': entry.contentType,
    'Cache-Control': entry.cacheControl,
    ETag: entry.etag,
    'Content-Length': buf.length,
    Vary: 'Accept-Encoding',
  };
  if (encoding) headers['Content-Encoding'] = encoding;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  res.end(buf);
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = reqUrl.pathname;

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  try {
    if (req.method === 'GET' && (pathname === '/health' || pathname === '/api/health')) {
      return sendJson(res, 200, { ok: true, status: 'ok', version: APP_VERSION, uptime: Math.floor(process.uptime()), time: new Date().toISOString() });
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/uploads/')) {
      return serveUploadedAsset(req, res, pathname);
    }

    if (req.method === 'GET' && pathname === '/api/bootstrap') {
      const authed = isAuthenticated(req);
      const entry = getBootstrapCacheEntry(authed);
      if (isEtagMatch(req, entry.etag)) {
        res.writeHead(304, {
          ETag: entry.etag,
          'Cache-Control': 'private, no-cache',
          Vary: 'Accept-Encoding, Cookie',
        });
        return res.end();
      }
      const enc = entry.raw.length > 512 ? pickEncoding(req) : '';
      const { buf, encoding } = getEncodedBuffer(entry, enc);
      const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'private, no-cache',
        ETag: entry.etag,
        Vary: 'Accept-Encoding, Cookie',
        'Content-Length': buf.length,
      };
      if (encoding) headers['Content-Encoding'] = encoding;
      res.writeHead(200, headers);
      return res.end(buf);
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      const ip = getClientIp(req);
      if (!checkRateLimit(ip)) return sendJson(res, 429, { error: '尝试次数过多，请 15 分钟后再试' });
      const body = await readJsonBody(req);
      const password = typeof body.password === 'string' ? body.password : '';
      if (!verifyPassword(password, config.passwordHash)) return sendJson(res, 401, { error: '管理员密码不正确' });
      clearRateLimit(ip);
      const token = signSession(config.sessionSecret);
      return sendJson(res, 200, { ok: true, isDefaultPassword: config.isDefaultPassword === true }, { 'Set-Cookie': buildCookieHeader(token, req, Math.floor(SESSION_TTL_MS / 1000)) });
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildCookieHeader('', req, 0) });
    }

    if (req.method === 'POST' && pathname === '/api/auth/password') {
      if (!isAuthenticated(req)) return sendJson(res, 401, { error: '请先登录管理员模式' });
      const body = await readJsonBody(req);
      const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
      const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
      if (!verifyPassword(currentPassword, config.passwordHash)) return sendJson(res, 400, { error: '当前密码验证失败' });
      if (newPassword.length < 6) return sendJson(res, 400, { error: '新密码长度不能少于 6 位' });
      config.passwordHash = hashPassword(newPassword);
      config.isDefaultPassword = false;
      config.updatedAt = new Date().toISOString();
      writeJsonAtomic(CONFIG_FILE, config);
      bumpDataRevision();
      return sendJson(res, 200, { ok: true, isDefaultPassword: false });
    }

    if (req.method === 'PUT' && pathname === '/api/state') {
      if (!isAuthenticated(req)) return sendJson(res, 401, { error: '请先登录管理员模式' });
      const body = await readJsonBody(req);
      appData = sanitizeState(body);
      writeJsonAtomic(DATA_FILE, appData);
      bumpDataRevision();
      return sendJson(res, 200, { ok: true, data: appData }, {}, req);
    }

    if (req.method === 'POST' && (pathname === '/api/inspect-url' || pathname === '/api/v1/admin/items/inspect-url')) {
      if (!isAuthenticated(req)) return sendJson(res, 401, { error: '请先登录管理员模式' });
      const body = await readJsonBody(req);
      const rawUrl = String(body.url || '').trim();
      const targetUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
      if (!isSafeHttpUrl(targetUrl)) return sendJson(res, 400, { error: '请输入有效的 http/https 网址' });

      const { duplicate, duplicateKind } = findDuplicateBookmark(targetUrl);
      let hostTitle = '';
      let fallbackIcon = '';
      try { const u = new URL(targetUrl); hostTitle = u.hostname.replace(/^www\./, ''); fallbackIcon = `${u.origin}/favicon.ico`; } catch {}

      try {
        const { statusCode, finalUrl, html } = await fetchHtmlWithLimit(targetUrl);
        const meta = extractMetaFromHtml(html, finalUrl);
        return sendJson(res, 200, {
          ok: true,
          url: targetUrl,
          finalUrl: finalUrl !== targetUrl ? finalUrl : null,
          httpStatus: statusCode,
          title: meta.title || duplicate?.title || hostTitle,
          desc: meta.desc || '',
          icon: meta.icon || fallbackIcon,
          duplicate,
          duplicateKind,
        });
      } catch (err) {
        return sendJson(res, 200, {
          ok: false,
          warning: err.message || '抓取超时，可手动填写标题',
          url: targetUrl,
          finalUrl: null,
          httpStatus: null,
          title: duplicate?.title || hostTitle,
          desc: '',
          icon: fallbackIcon,
          duplicate,
          duplicateKind,
        });
      }
    }

    if (req.method === 'GET' && pathname === '/api/meta') {
      if (!isAuthenticated(req)) return sendJson(res, 401, { error: '请先登录管理员模式' });
      const rawUrl = (reqUrl.searchParams.get('url') || '').trim();
      const targetUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
      if (!isSafeHttpUrl(targetUrl)) return sendJson(res, 400, { error: '请输入有效的网址（http/https）' });
      try {
        const { finalUrl, html } = await fetchHtmlWithLimit(targetUrl);
        const meta = extractMetaFromHtml(html, finalUrl);
        return sendJson(res, 200, { ok: true, ...meta });
      } catch (err) {
        let fallbackIcon = '';
        let fallbackTitle = '';
        try { const u = new URL(targetUrl); fallbackIcon = `${u.origin}/favicon.ico`; fallbackTitle = u.hostname.replace(/^www\./, ''); } catch {}
        return sendJson(res, 200, { ok: false, warning: err.message || '抓取失败', title: fallbackTitle, desc: '', icon: fallbackIcon });
      }
    }

    if (req.method === 'POST' && pathname === '/api/import') {
      if (!isAuthenticated(req)) return sendJson(res, 401, { error: '请先登录管理员模式' });
      const body = await readJsonBody(req);
      const mode = body.mode === 'replace' ? 'replace' : 'merge';

      let normalizedPayload;
      if (body.format === 'purenav/v1' && Array.isArray(body.groups) && Array.isArray(body.items)) {
        normalizedPayload = convertPureNavV1Payload({
          groups: body.groups,
          items: body.items,
          settingsRows: Array.isArray(body.settings) ? body.settings : [],
        });
      } else {
        normalizedPayload = sanitizeState({ settings: body.settings || appData.settings, categories: body.categories, bookmarks: body.bookmarks });
      }

      if (mode === 'replace') {
        appData = sanitizeState({ settings: body.settings ? normalizedPayload.settings : appData.settings, categories: normalizedPayload.categories, bookmarks: normalizedPayload.bookmarks });
        writeJsonAtomic(DATA_FILE, appData);
        bumpDataRevision();
        return sendJson(res, 200, { ok: true, addedCategories: appData.categories.length, addedBookmarks: appData.bookmarks.length, data: appData }, {}, req);
      }

      const mergedCategories = appData.categories.map((c) => ({ ...c }));
      const catKeyToId = new Map(mergedCategories.map((c) => [`${c.parentId || 'ROOT'}::${c.name.toLowerCase()}`, c.id]));
      const incomingIdToMergedId = new Map();
      let addedCategories = 0;

      for (const cat of normalizedPayload.categories.filter((c) => !c.parentId)) {
        const key = `ROOT::${cat.name.toLowerCase()}`;
        if (catKeyToId.has(key)) incomingIdToMergedId.set(cat.id, catKeyToId.get(key));
        else {
          const newId = `cat-${crypto.randomBytes(4).toString('hex')}`;
          mergedCategories.push({ id: newId, name: cat.name, icon: cat.icon || 'folder', parentId: null });
          catKeyToId.set(key, newId);
          incomingIdToMergedId.set(cat.id, newId);
          addedCategories += 1;
        }
      }

      for (const cat of normalizedPayload.categories.filter((c) => Boolean(c.parentId))) {
        const resolvedParent = incomingIdToMergedId.get(cat.parentId) || null;
        const key = `${resolvedParent || 'ROOT'}::${cat.name.toLowerCase()}`;
        if (catKeyToId.has(key)) incomingIdToMergedId.set(cat.id, catKeyToId.get(key));
        else {
          const newId = `cat-${crypto.randomBytes(4).toString('hex')}`;
          mergedCategories.push({ id: newId, name: cat.name, icon: cat.icon || 'folder', parentId: resolvedParent });
          catKeyToId.set(key, newId);
          incomingIdToMergedId.set(cat.id, newId);
          addedCategories += 1;
        }
      }

      const existingNormUrls = new Set(appData.bookmarks.map((b) => normalizeBookmarkUrl(b.url)));
      const mergedBookmarks = appData.bookmarks.map((b) => ({ ...b }));
      let addedBookmarks = 0;

      for (const bm of normalizedPayload.bookmarks) {
        const normKey = normalizeBookmarkUrl(bm.url);
        if (existingNormUrls.has(normKey)) continue;
        existingNormUrls.add(normKey);
        mergedBookmarks.push({ ...bm, id: `bm-${crypto.randomBytes(5).toString('hex')}`, categoryId: incomingIdToMergedId.get(bm.categoryId) || mergedCategories[0].id });
        addedBookmarks += 1;
      }

      appData = sanitizeState({ settings: appData.settings, categories: mergedCategories, bookmarks: mergedBookmarks });
      writeJsonAtomic(DATA_FILE, appData);
      bumpDataRevision();
      return sendJson(res, 200, { ok: true, addedCategories, addedBookmarks, data: appData }, {}, req);
    }

    if (req.method === 'GET' && pathname === '/api/export') {
      if (!isAuthenticated(req)) return sendJson(res, 401, { error: '请先登录管理员模式' });
      const dateStr = new Date().toISOString().slice(0, 10);
      const raw = Buffer.from(JSON.stringify(appData, null, 2), 'utf8');
      const enc = raw.length > 1024 ? pickEncoding(req) : '';
      const out = enc === 'br' ? zlib.brotliCompressSync(raw, BROTLI_OPTS) : (enc === 'gzip' ? zlib.gzipSync(raw, { level: 6 }) : raw);
      const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="purenav-backup-${dateStr}.json"`,
        'Cache-Control': 'no-store',
        'Content-Length': out.length,
      };
      if (enc) {
        headers['Content-Encoding'] = enc;
        headers.Vary = 'Accept-Encoding';
      }
      res.writeHead(200, headers);
      return res.end(out);
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, pathname);
    return sendJson(res, 405, { error: 'Method Not Allowed' });
  } catch (err) {
    return sendJson(res, 500, { error: err.message || '服务器内部错误' });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`[PureNav] 服务已启动: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(`[PureNav] 数据目录: ${DATA_DIR}`);
    if (config.isDefaultPassword) {
      console.log('[PureNav] 提示: 当前使用默认管理员密码 admin123，建议登录后在站点设置中修改。');
    }
  });
}

module.exports = {
  server,
  sanitizeState,
  normalizeBookmarkUrl,
  convertPureNavV1Payload,
  hashPassword,
  verifyPassword,
};
