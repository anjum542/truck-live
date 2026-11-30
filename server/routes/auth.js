const jwt = require("jsonwebtoken");
const { prisma } = require("../config/database");

async function authenticate(req, res, next) {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                success: false,
                message: "Please login first."
            });
        }

        const token = authHeader.split(" ")[1];

        if (!token) {
            return res.status(401).json({
                success: false,
                message: "Authentication token missing."
            });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const userId = decoded.userId || decoded.sub;

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: "Invalid or expired login session."
            });
        }

        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: {
                id: true,
                name: true,
                email: true,
                role: true,
                status: true
            }
        });

        if (!user || user.status !== "ACTIVE") {
            return res.status(401).json({
                success: false,
                message: "Account not found or inactive."
            });
        }

        req.user = user;
        next();

    } catch (error) {
        return res.status(401).json({
            success: false,
            message: "Invalid or expired login session."
        });
    }
}

function authorize(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: "Please login first."
            });
        }

        if (!allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                success: false,
                message: "You do not have permission."
            });
        }

        next();
    };
}

function ownerOnly(req, res, next) {
    if (!req.user || req.user.role !== "OWNER") {
        return res.status(403).json({
            success: false,
            message: "Owner access only."
        });
    }

    next();
}

module.exports = {
    authenticate,
    authorize,
    ownerOnly
};
