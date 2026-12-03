const jwt = require("jsonwebtoken");
const { PrismaClient } = require("@prisma/client");

const prisma = global.__tgPrisma || new PrismaClient();
if (!global.__tgPrisma) global.__tgPrisma = prisma;

const JWT_SECRET = process.env.JWT_SECRET || "truck-live-dev-secret-change-in-prod";

async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
    if (!token) {
      return res.status(401).json({ error: "Authentication required" });
    }

    const decoded = jwt.verify(token, JWT_SECRET);
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: {
        id: true,
        email: true,
        fullName: true,
        companyName: true,
        role: true,
        region: true,
        isActive: true,
        locationShared: true,
      },
    });

    if (!user || !user.isActive) {
      return res.status(403).json({ error: "Account inactive or unauthorized" });
    }

    req.user = user;
    next();
  } catch (_err) {
    return res.status(401).json({ error: "Invalid or expired session" });
  }
}

function allowRoles(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Forbidden for this role" });
    }
    next();
  };
}

module.exports = { requireAuth, allowRoles, JWT_SECRET, prisma };
