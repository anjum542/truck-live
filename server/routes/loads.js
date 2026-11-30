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
    distanceMiles: z.coerce.number().positive().max(10000).optional(),
    miles: z.coerce.number().positive().max(10000).optional(),
    message: z.string().trim().max(2000).optional()
});

// Known city-pair distances in miles (can be expanded anytime)
const KNOWN_DISTANCES = {
    "florida->miami": 255,
    "miami->florida": 255,
    "orlando->miami": 235,
    "miami->orlando": 235,
    "atlanta->miami": 660,
    "houston->dallas": 240,
    "los angeles->phoenix": 370
};

function estimateDistanceMiles(pickup, delivery, providedDistance) {
    if (typeof providedDistance === "number" && Number.isFinite(providedDistance) && providedDistance > 0) {
        return Number(providedDistance.toFixed(1));
    }

    const key = `${pickup.toLowerCase()}->${delivery.toLowerCase()}`;
    if (KNOWN_DISTANCES[key]) {
        return KNOWN_DISTANCES[key];
    }

    // Fallback deterministic distance in miles if route is not in lookup table
    const combined = `${pickup.toLowerCase()}|${delivery.toLowerCase()}`;
    let hash = 0;
    for (let i = 0; i < combined.length; i++) {
        hash = (hash * 31 + combined.charCodeAt(i)) % 450;
    }
    return 120 + hash; // 120 to 569 miles
}

function getCargoMultiplier(cargo) {
    const normalized = cargo.toLowerCase();
    if (normalized.includes("food") || normalized.includes("perishable") || normalized.includes("cold")) {
        return 1.15;
    }
    if (normalized.includes("hazmat") || normalized.includes("chemical") || normalized.includes("fragile")) {
        return 1.25;
    }
    if (normalized.includes("heavy") || normalized.includes("machinery") || normalized.includes("steel")) {
        return 1.2;
    }
    return 1.0;
}

function calculateAutoPricing({ pickup, delivery, cargo, weight, providedDistance }) {
    const distanceMiles = estimateDistanceMiles(pickup, delivery, providedDistance);
    const fuelRate = Number(process.env.FUEL_RATE_PER_GALLON) || 3.85;
    const baseRatePerMile = Number(process.env.BASE_RATE_PER_MILE) || 2.1;

    // Weight factor scales smoothly with load weight (in kg)
    const weightFactor = 1 + Math.min(Number(weight) / 10000, 1.5) * 0.35;
    // Fuel factor adjusts rate relative to baseline $3.50/gal
    const fuelFactor = Math.max(0.85, fuelRate / 3.5);
    const cargoFactor = getCargoMultiplier(cargo);

    const ratePerMile = Number((baseRatePerMile * weightFactor * fuelFactor * cargoFactor).toFixed(2));
    const autoRate = Number((distanceMiles * ratePerMile).toFixed(2));

    return {
        distanceMiles,
        ratePerMile,
        autoRate,
        fuelRateUsed: fuelRate
    };
}

function attachPricingToLoad(load) {
    if (!load) return load;
    const pricing = calculateAutoPricing({
        pickup: load.pickup,
        delivery: load.delivery,
        cargo: load.cargo,
        weight: load.weight
    });

    return {
        ...load,
        distanceMiles: pricing.distanceMiles,
        ratePerMile: pricing.ratePerMile,
        autoRate: pricing.autoRate,
        rate: pricing.autoRate
    };
}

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

            const {
                pickup,
                delivery,
                cargo,
                weight,
                distanceMiles,
                miles,
                message
            } = validation.data;

            const pricing = calculateAutoPricing({
                pickup,
                delivery,
                cargo,
                weight,
                providedDistance: distanceMiles ?? miles
            });

            const createdLoad = await prisma.load.create({
                data: {
                    pickup,
                    delivery,
                    cargo,
                    weight,
                    message: message || null,
                    shipperId: req.user.id
                }
            });

            const load = {
                ...createdLoad,
                distanceMiles: pricing.distanceMiles,
                ratePerMile: pricing.ratePerMile,
                autoRate: pricing.autoRate,
                rate: pricing.autoRate
            };

            res.status(201).json({
                success: true,
                message: "Load posted successfully with auto rate.",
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
            loads: loads.map(attachPricingToLoad)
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
                load: attachPricingToLoad(load)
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
                load: attachPricingToLoad(updatedLoad)
            });

        } catch (error) {
            next(error);
        }
    }
);

module.exports = router;
