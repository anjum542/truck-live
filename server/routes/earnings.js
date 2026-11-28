const express = require("express");
const { prisma } = require("../config/database");
const {
    authenticate,
    ownerOnly
} = require("../middleware/auth");

const router = express.Router();

// PRIVATE OWNER EARNINGS
router.get(
    "/",
    authenticate,
    ownerOnly,
    async (req, res, next) => {
        try {
            const earnings = await prisma.commission.groupBy({
                by: ["currency"],
                where: {
                    status: "SUCCEEDED"
                },
                _sum: {
                    amountMinor: true
                },
                _count: {
                    id: true
                }
            });

            const totalEarnings = earnings.map((item) => ({
                currency: item.currency,
                totalAmountMinor: item._sum.amountMinor || 0,
                successfulPayments: item._count.id
            }));

            return res.json({
                success: true,
                message: "Owner earnings loaded successfully.",
                earnings: totalEarnings
            });

        } catch (error) {
            next(error);
        }
    }
);

module.exports = router;
