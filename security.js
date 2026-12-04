const crypto = require('crypto');

const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.msi', '.scr', '.pif', '.vbs', '.vbe',
  '.js', '.jse', '.wsf', '.wsh', '.ps1', '.sh', '.bash', '.php', '.phtml',
  '.jsp', '.asp', '.aspx', '.py', '.rb', '.pl', '.jar', '.svg', '.html', '.htm'
]);

const SUSPICIOUS_PATTERNS = [
  /<script\b[^>]*>/i,
  /javascript:/i,
  /on(error|load|click|mouseover)\s*=/i,
  /union\s+select\b/i,
  /drop\s+table\b/i,
  /\.\.\//
];

function createRateLimiter({ windowMs = 60000, maxRequests = 90 }) {
  const hits = new Map();

  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (now > entry.resetAt) hits.delete(key);
    }
  }, windowMs).unref();

  return function rateLimit(req, res, next) {
    const now = Date.now();
    const ip =
      req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
      req.socket?.remoteAddress ||
      'unknown';

    let entry = hits.get(ip);
    if (!entry || now > entry.resetAt) {
      entry = { count: 1, resetAt: now + windowMs };
      hits.set(ip, entry);
      return next();
    }

    entry.count += 1;
    if (entry.count > maxRequests) {
      return res.status(429).json({
        error: 'Too many requests from this source. Temporarily blocked for protection.'
      });
    }
    return next();
  };
}

function containsSuspiciousText(value) {
  if (typeof value !== 'string') return false;
  return SUSPICIOUS_PATTERNS.some((rx) => rx.test(value));
}

function scanObjectForAttacks(obj) {
  if (!obj || typeof obj !== 'object') return containsSuspiciousText(obj);
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (typeof val === 'string' && containsSuspiciousText(val)) return true;
    if (Array.isArray(val) && val.some((item) => scanObjectForAttacks(item))) return true;
    if (val && typeof val === 'object' && scanObjectForAttacks(val)) return true;
  }
  return false;
}

function isSafeAttachment(fileName, fileDataBase64) {
  if (!fileName && !fileDataBase64) return true;
  const cleanName = String(fileName || '').toLowerCase().trim();
  const dotIdx = cleanName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? cleanName.slice(dotIdx) : '';

  if (BLOCKED_EXTENSIONS.has(ext)) {
    return false;
  }

  if (typeof fileDataBase64 === 'string') {
    const lowerHeader = fileDataBase64.slice(0, 120).toLowerCase();
    if (
      lowerHeader.includes('application/x-msdownload') ||
      lowerHeader.includes('application/x-sh') ||
      lowerHeader.includes('text/html') ||
      lowerHeader.includes('image/svg+xml')
    ) {
      return false;
    }

    const base64Part = fileDataBase64.includes(',')
      ? fileDataBase64.split(',')[1]
      : fileDataBase64;
    const approxBytes = Buffer.byteLength(base64Part || '', 'base64');
    if (approxBytes > 5 * 1024 * 1024) {
      return false;
    }
  }

  return true;
}

function applySecurityShield(app) {
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    next();
  });

  app.use(createRateLimiter({ windowMs: 60000, maxRequests: 100 }));

  app.use((req, res, next) => {
    if (req.body && scanObjectForAttacks(req.body)) {
      return res.status(400).json({
        error: 'Blocked potentially unsafe input payload.'
      });
    }

    if (req.path === '/api/messages' && req.method === 'POST' && req.body) {
      const ok = isSafeAttachment(req.body.fileName, req.body.fileDataBase64);
      if (!ok) {
        return res.status(400).json({
          error: 'Unsafe or oversized file blocked. Allowed docs/images up to 5MB only.'
        });
      }
    }

    return next();
  });
}

function generateSecureToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

module.exports = {
  applySecurityShield,
  createRateLimiter,
  isSafeAttachment,
  generateSecureToken,
};
