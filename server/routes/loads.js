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
                    message: "Invalid load details."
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
                    shipperId: req.user.id
                }
            });

            res.status(201).json({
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
            take: 100
        });

        res.json({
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
            const result = await prisma.load.updateMany({
                where: {
                    id: req.params.id,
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
                    message: "Load is no longer available."
                });
            }

            const load = await prisma.load.findUnique({
                where: { id: req.params.id }
            });

            res.json({
                success: true,
                message: "Load accepted successfully.",
                load
            });

        } catch (error) {
            next(error);
        }
    }
);

// DRIVER UPDATES DELIVERY STATUS
router.patch(
    "/:id/status",
    authenticate,
    authorize("DRIVER"),
    async (req, res, next) => {
        try {
            const validation = z.object({
                status: z.enum([
                    "PICKED_UP",
                    "IN_TRANSIT",
                    "DELIVERED"
                ])
            }).safeParse(req.body);

            if (!validation.success) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid delivery status."
                });
            }

            const load = await prisma.load.findFirst({
                where: {
                    id: req.params.id,
                    driverId: req.user.id
                }
            });

            if (!load) {
                return res.status(404).json({
                    success: false,
                    message: "Load not found for this driver."
                });
            }

            const allowedTransitions = {
                ACCEPTED: ["PICKED_UP"],
                PICKED_UP: ["IN_TRANSIT"],
                IN_TRANSIT: ["DELIVERED"]
            };

            const nextStatus = validation.data.status;

            if (!allowedTransitions[load.status]?.includes(nextStatus)) {
                return res.status(400).json({
                    success: false,
                    message: "This status change is not allowed."
                });
            }

            const updatedLoad = await prisma.load.update({
                where: { id: load.id },
                data: {
                    status: nextStatus
                }
            });

            res.json({
                success: true,
                message: "Delivery status updated.",
                load: updatedLoad
            });

        } catch (error) {
            next(error);
        }
    }
);

module.exports = router;
