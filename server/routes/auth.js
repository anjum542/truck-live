const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { z } = require("zod");
const { prisma } = require("../config/database");

const router = express.Router();

const registerSchema = z.object({
    name: z.string().trim().min(2).max(100),
    email: z.string().trim().email().max(254),
    password: z.string().min(8).max(100),
    role: z.enum(["DRIVER", "CARRIER", "SHIPPER"])
});

const loginSchema = z.object({
    email: z.string().trim().email(),
    password: z.string().min(1)
});

function createToken(user) {
    return jwt.sign(
        {
            userId: user.id,
            role: user.role
        },
        process.env.JWT_SECRET,
        { expiresIn: "7d" }
    );
}

// REGISTER
router.post("/register", async (req, res, next) => {
    try {
        const validation = registerSchema.safeParse(req.body);

        if (!validation.success) {
            return res.status(400).json({
                success: false,
                message: "Please enter valid registration details."
            });
        }

        const { name, email, password, role } = validation.data;
        const normalizedEmail = email.toLowerCase();

        const existingUser = await prisma.user.findUnique({
            where: { email: normalizedEmail }
        });

        if (existingUser) {
            return res.status(409).json({
                success: false,
                message: "This email is already registered."
            });
        }

        const hashedPassword = await bcrypt.hash(password, 12);

        const user = await prisma.user.create({
            data: {
                name,
                email: normalizedEmail,
                password: hashedPassword,
                role,
                status: "ACTIVE"
            },
            select: {
                id: true,
                name: true,
                email: true,
                role: true,
                status: true
            }
        });

        const token = createToken(user);

        return res.status(201).json({
            success: true,
            message: "Account created successfully.",
            token,
            user
        });

    } catch (error) {
        next(error);
    }
});

// LOGIN
router.post("/login", async (req, res, next) => {
    try {
        const validation = loginSchema.safeParse(req.body);

        if (!validation.success) {
            return res.status(400).json({
                success: false,
                message: "Please enter a valid email and password."
            });
        }

        const { email, password } = validation.data;

        const user = await prisma.user.findUnique({
            where: {
                email: email.toLowerCase()
            }
        });

        if (!user) {
            return res.status(401).json({
                success: false,
                message: "Incorrect email or password."
            });
        }

        const passwordMatches = await bcrypt.compare(
            password,
            user.password
        );

        if (!passwordMatches || user.status !== "ACTIVE") {
            return res.status(401).json({
                success: false,
                message: "Incorrect login details or inactive account."
            });
        }

        const safeUser = {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
            status: user.status
        };

        const token = createToken(safeUser);

        return res.json({
            success: true,
            message: "Login successful.",
            token,
            user: safeUser
        });

    } catch (error) {
        next(error);
    }
});

module.exports = router;
