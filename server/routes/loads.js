const express = require("express");
const { z } = require("zod");
const { prisma } = require("../config/database");
const {
    authenticate,
    authorize
} = require("../middleware/auth");

const router = express.Router();

const ALLOWED_TRUCK_TYPES = ["SMALL", "MEDIUM", "REEFER", "LARGE"];

const loadSchema = z.object({
    companyName: z.string().trim().max(150).optional(),
    pickup: z.string().trim().min(2).max(200),
    delivery: z.string().trim().min(2).max(200),
    cargo: z.string().trim().min(2).max(200),
    weight: z.coerce.number().positive().max(1000000),
    truckType: z.enum(["SMALL", "MEDIUM", "REEFER", "LARGE"]).optional().default("MEDIUM"),
    distanceMiles: z.coerce.number().positive().max(10000).optional(),
    miles: z.coerce.number().positive().max(10000).optional(),
    ratePerMile: z.coerce.number().positive().max(10000).optional(),
    autoRate: z.coerce.number().positive().max(10000000).optional(),
    message: z.string().trim().max(2000).optional()
});

const updateLoadSchema = z.object({
    companyName: z.string().trim().max(150).optional(),
    pickup: z.string().trim().min(2).max(200).optional(),
    delivery: z.string().trim().min(2).max(200).optional(),
    cargo: z.string().trim().min(2).max(200).optional(),
    weight: z.coerce.number().positive().max(1000000).optional(),
    truckType: z.enum(["SMALL", "MEDIUM", "REEFER", "LARGE"]).optional(),
    distanceMiles: z.coerce.number().positive().max(10000).optional(),
    ratePerMile: z.coerce.number().positive().max(10000).optional(),
    autoRate: z.coerce.number().positive().max(10000000).optional(),
    message: z.string().trim().max(2000).optional()
});

const KNOWN_DISTANCES = {
    "florida->miami": 255,
    "miami->florida": 255,
    "orlando->miami": 235,
    "miami->orlando": 235,
    "atlanta->miami": 660,
    "houston->dallas": 240,
    "los angeles->phoenix": 370,
    "chicago->dallas": 925,
    "new york->atlanta": 860
};

function encodeMetadataInMessage(companyName, truckType, message) {
    const cleanCompany = String(companyName || "").trim();
    const cleanTruck = ALLOWED_TRUCK_TYPES.includes(String(truckType || "").toUpperCase())
        ? String(truckType).toUpperCase()
        : "MEDIUM";
    const cleanMessage = String(message || "")
        .trim()
        .replace(/\[COMPANY:[^\]]+\]/gi, "")
        .replace(/\[TRUCK:[^\]]+\]/gi, "")
        .trim();

    const parts = [];
    if (cleanCompany) parts.push(`[COMPANY:${cleanCompany}]`);
    parts.push(`[TRUCK:${cleanTruck}]`);
    if (cleanMessage) parts.push(cleanMessage);
    return parts.join(" ");
}

function extractCompanyFromLoad(load) {
    if (!load) return "Direct Shipper";
    if (load.companyName && String(load.companyName).trim()) {
        return String(load.companyName).trim();
    }
    const msg = String(load.message || "");
    const match = msg.match(/\[COMPANY:([^\]]+)\]/i);
    if (match && match[1] && match[1].trim()) {
        return match[1].trim();
    }
    return "Direct Shipper";
}

function extractTruckFromMessage(load) {
    const msg = String(load?.message || "");
    const match = msg.match(/\[TRUCK:([^\]]+)\]/i);
    if (match && match[1]) {
        const candidate = match[1].trim().toUpperCase();
        if (ALLOWED_TRUCK_TYPES.includes(candidate)) {
            return candidate;
        }
    }
    return null;
}

function estimateDistanceMiles(pickup, delivery, providedDistance) {
    if (typeof providedDistance === "number" && Number.isFinite(providedDistance) && providedDistance > 0) {
        return Number(providedDistance.toFixed(1));
    }

    const key = `${String(pickup || "").toLowerCase()}->${String(delivery || "").toLowerCase()}`;
    if (KNOWN_DISTANCES[key]) {
        return KNOWN_DISTANCES[key];
    }

    const combined = `${String(pickup || "").toLowerCase()}|${String(delivery || "").toLowerCase()}`;
    let hash = 0;
    for (let i = 0; i < combined.length; i++) {
        hash = (hash * 31 + combined.charCodeAt(i)) % 450;
    }
    return 120 + hash;
}

function isColdOrMeatCargo(cargo) {
    const normalized = String(cargo || "").toLowerCase();
    return (
        normalized.includes("meat") ||
        normalized.includes("beef") ||
        normalized.includes("chicken") ||
        normalized.includes("poultry") ||
        normalized.includes("fish") ||
        normalized.includes("seafood") ||
        normalized.includes("dairy") ||
        normalized.includes("frozen") ||
        normalized.includes("cold") ||
        normalized.includes("reefer") ||
        normalized.includes("perishable")
    );
}

function getCargoMultiplier(cargo, truckType) {
    const normalized = String(cargo || "").toLowerCase();
    if (truckType === "REEFER" || isColdOrMeatCargo(normalized)) {
        return 1.2;
    }
    if (normalized.includes("food")) {
        return 1.15;
    }
    if (normalized.includes("hazmat") || normalized.includes("chemical") || normalized.includes("fragile")) {
        return 1.25;
    }
    if (normalized.includes("heavy") || normalized.includes("machinery") || normalized.includes("steel") || normalized.includes("double")) {
        return 1.25;
    }
    return 1.0;
}

function getTruckMultiplier(truckType) {
    switch (truckType) {
        case "SMALL":
            return 0.95;
        case "REEFER":
            return 1.25;
        case "LARGE":
            return 1.4;
        case "MEDIUM":
        default:
            return 1.15;
    }
}

function inferTruckType(load) {
    const savedTruck = extractTruckFromMessage(load);
    if (savedTruck) {
        return savedTruck;
    }
    if (load.truckType && ALLOWED_TRUCK_TYPES.includes(String(load.truckType).toUpperCase())) {
        return String(load.truckType).toUpperCase();
    }
    if (isColdOrMeatCargo(load.cargo)) {
        return "REEFER";
    }
    const weight = Number(load.weight) || 0;
    if (weight >= 8000) return "LARGE";
    if (weight <= 1800) return "SMALL";
    return "MEDIUM";
}

function calculateAutoPricing({ pickup, delivery, cargo, weight, truckType = "MEDIUM", providedDistance }) {
    const resolvedTruckType = ALLOWED_TRUCK_TYPES.includes(String(truckType).toUpperCase())
        ? String(truckType).toUpperCase()
        : (isColdOrMeatCargo(cargo) ? "REEFER" : "MEDIUM");

    const distanceMiles = estimateDistanceMiles(pickup, delivery, providedDistance);
    const fuelRate = Number(process.env.FUEL_RATE_PER_GALLON) || 3.85;
    const baseRatePerMile = Number(process.env.BASE_RATE_PER_MILE) || 2.1;

    const weightFactor = 1 + Math.min(Number(weight) / 10000, 1.5) * 0.35;
    const fuelFactor = Math.max(0.85, fuelRate / 3.5);
    const cargoFactor = getCargoMultiplier(cargo, resolvedTruckType);
    const truckFactor = getTruckMultiplier(resolvedTruckType);

    const ratePerMile = Number((baseRatePerMile * weightFactor * fuelFactor * cargoFactor * truckFactor).toFixed(2));
    const autoRate = Number((distanceMiles * ratePerMile).toFixed(2));

    return {
        distanceMiles,
        ratePerMile,
        autoRate,
        fuelRateUsed: fuelRate,
        truckType: resolvedTruckType
    };
}

function attachPricingToLoad(load, fallbackCompany) {
    if (!load) return load;
    const truckType = inferTruckType(load);
    const pricing = calculateAutoPricing({
        pickup: load.pickup,
        delivery: load.delivery,
        cargo: load.cargo,
        weight: load.weight,
        truckType
    });

    const companyName = extractCompanyFromLoad(load) !== "Direct Shipper"
        ? extractCompanyFromLoad(load)
        : (fallbackCompany || "Direct Shipper");

    return {
        ...load,
        companyName,
        truckType,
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
                companyName,
                pickup,
                delivery,
                cargo,
                weight,
                truckType,
                distanceMiles,
                miles,
                message
            } = validation.data;

            const resolvedCompanyName =
                companyName && companyName.length > 0
                    ? companyName
                    : (req.user?.name || "Direct Shipper");

            const pricing = calculateAutoPricing({
                pickup,
                delivery,
                cargo,
                weight,
                truckType,
                providedDistance: distanceMiles ?? miles
            });

            const createdLoad = await prisma.load.create({
                data: {
                    pickup,
                    delivery,
                    cargo,
                    weight,
                    message: encodeMetadataInMessage(resolvedCompanyName, pricing.truckType, message),
                    shipperId: req.user.id
                }
            });

            const load = {
                ...createdLoad,
                companyName: resolvedCompanyName,
                truckType: pricing.truckType,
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

// UPDATE A LOAD (SHIPPER / CREATOR)
router.patch(
    "/:id",
    authenticate,
    authorize("SHIPPER"),
    async (req, res, next) => {
        try {
            const validation = updateLoadSchema.safeParse(req.body);
            if (!validation.success) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid update details."
                });
            }

            const existingLoad = await prisma.load.findUnique({
                where: { id: req.params.id }
            });

            if (!existingLoad) {
                return res.status(404).json({
                    success: false,
                    message: "Load not found."
                });
            }

            if (existingLoad.shipperId !== req.user.id) {
                return res.status(403).json({
                    success: false,
                    message: "You can only edit your own posted loads."
                });
            }

            if (existingLoad.status !== "AVAILABLE") {
                return res.status(409).json({
                    success: false,
                    message: "Cannot edit a load after a driver has accepted it."
                });
            }

            const nextPickup = validation.data.pickup ?? existingLoad.pickup;
            const nextDelivery = validation.data.delivery ?? existingLoad.delivery;
            const nextCargo = validation.data.cargo ?? existingLoad.cargo;
            const nextWeight = validation.data.weight ?? existingLoad.weight;
            const nextTruckType = validation.data.truckType ?? inferTruckType(existingLoad);
            const nextCompanyName =
                validation.data.companyName !== undefined
                    ? (validation.data.companyName || "Direct Shipper")
                    : extractCompanyFromLoad(existingLoad);

            const pricing = calculateAutoPricing({
                pickup: nextPickup,
                delivery: nextDelivery,
                cargo: nextCargo,
                weight: nextWeight,
                truckType: nextTruckType,
                providedDistance: validation.data.distanceMiles
            });

            const updatedLoad = await prisma.load.update({
                where: { id: existingLoad.id },
                data: {
                    pickup: nextPickup,
                    delivery: nextDelivery,
                    cargo: nextCargo,
                    weight: nextWeight,
                    message: encodeMetadataInMessage(nextCompanyName, pricing.truckType, validation.data.message)
                }
            });

            res.json({
                success: true,
                message: "Load updated successfully.",
                load: {
                    ...updatedLoad,
                    companyName: nextCompanyName,
                    truckType: pricing.truckType,
                    distanceMiles: pricing.distanceMiles,
                    ratePerMile: pricing.ratePerMile,
                    autoRate: pricing.autoRate,
                    rate: pricing.autoRate
                }
            });
        } catch (error) {
            next(error);
        }
    }
);

// DELETE A LOAD (SHIPPER / CREATOR)
router.delete(
    "/:id",
    authenticate,
    authorize("SHIPPER"),
    async (req, res, next) => {
        try {
            const existingLoad = await prisma.load.findUnique({
                where: { id: req.params.id }
            });

            if (!existingLoad) {
                return res.status(404).json({
                    success: false,
                    message: "Load not found."
                });
            }

            if (existingLoad.shipperId !== req.user.id) {
                return res.status(403).json({
                    success: false,
                    message: "You can only delete your own posted loads."
                });
            }

            if (existingLoad.status !== "AVAILABLE") {
                return res.status(409).json({
                    success: false,
                    message: "Cannot delete a load after a driver has accepted it."
                });
            }

            await prisma.load.delete({
                where: { id: existingLoad.id }
            });

            res.json({
                success: true,
                message: "Load deleted successfully."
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

        const enrichedLoads = loads.map(item => attachPricingToLoad(item));
        const requestedTruckType = String(req.query.truckType || "ALL").toUpperCase();

        const filteredLoads = ALLOWED_TRUCK_TYPES.includes(requestedTruckType)
            ? enrichedLoads.filter(item => item.truckType === requestedTruckType)
            : enrichedLoads;

        res.json({
            success: true,
            loads: filteredLoads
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
