const express = require("express");
const { z } = require("zod");
const { prisma } = require("../config/database");
const {
    authenticate,
    authorize
} = require("../middleware/auth");

const router = express.Router();

const loadSchema = z.object({
    pickup: z.string().trim().min(2).max(200),
    delivery: z.string().trim().min(2).max(200),
    cargo: z.string().trim().min(2).max(200),
    weight: z.coerce.number().positive().max(1000000),
    message: z.string().trim().max(2000).optional()
});

// POST A NEW LOAD
router.post(
    "/",
    authenticate,
    authorize("SHIPPER"),
    async (req, res, next) => {
        try {
            const validation = loadSchema.safeParse(req.body);

            if (!validation.success) {
                return res.status(400).json({
                    success: false,
                    message: "Please enter valid load details."
                });
            }

            const { pickup, delivery, cargo, weight, message } =
                validation.data;

            const load = await prisma.load.create({
                data: {
                    pickup,
                    delivery,
                    cargo,
                    weight,
                    message: message || null,
                    shipperId: req.user.id,
                    status: "AVAILABLE"
                }
            });

            return res.status(201).json({
                success: true,
                message: "Load posted successfully.",
                load
            });

        } catch (error) {
            next(error);
        }
    }
);

// VIEW AVAILABLE LOADS
router.get("/", async (req, res, next) => {
    try {
        const loads = await prisma.load.findMany({
            where: {
                status: "AVAILABLE"
            },
            orderBy: {
                createdAt: "desc"
            },
            take: 100,
            select: {
                id: true,
                pickup: true,
                delivery: true,
                cargo: true,
                weight: true,
                message: true,
                status: true,
                createdAt: true
            }
        });

        return res.json({
            success: true,
            loads
        });

    } catch (error) {
        next(error);
    }
});

// DRIVER ACCEPTS A LOAD
router.post(
    "/:id/accept",
    authenticate,
    authorize("DRIVER"),
    async (req, res, next) => {
        try {
            const loadId = req.params.id;

            const result = await prisma.load.updateMany({
                where: {
                    id: loadId,
                    status: "AVAILABLE"
                },
                data: {
                    status: "ACCEPTED",
                    driverId: req.user.id
                }
            });

            if (result.count === 0) {
                return res.status(409).json({
                    success: false,
                    message: "This load is no longer available."
                });
            }

            const load = await prisma.load.findUnique({
                where: { id: loadId }
            });

            return res.json({
                success: true,
                message: "Load accepted successfully.",
                load
            });

        } catch (error) {
            next(error);
        }
    }
);

module.exports = router;
