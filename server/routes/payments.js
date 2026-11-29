const express = require("express");
const Stripe = require("stripe");
const { z } = require("zod");
const { prisma } = require("../config/database");
const {
    authenticate,
    authorize
} = require("../middleware/auth");

const router = express.Router();

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const setupSchema = z.object({
    paymentMethodId: z.string().min(5)
});

// SAVE PAYMENT METHOD
router.post(
    "/setup",
    authenticate,
    authorize("CARRIER"),
    async (req, res, next) => {
        try {
            const validation = setupSchema.safeParse(req.body);

            if (!validation.success) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid payment method."
                });
            }

            const user = await prisma.user.findUnique({
                where: { id: req.user.id }
            });

            let customerId = user.stripeCustomerId;

            if (!customerId) {
                const customer = await stripe.customers.create({
                    email: user.email,
                    name: user.name,
                    metadata: {
                        truckgoUserId: user.id
                    }
                });

                customerId = customer.id;
            }

            const paymentMethod =
                await stripe.paymentMethods.retrieve(
                    validation.data.paymentMethodId
                );

            await stripe.paymentMethods.attach(
                paymentMethod.id,
                { customer: customerId }
            );

            await stripe.customers.update(customerId, {
                invoice_settings: {
                    default_payment_method: paymentMethod.id
                }
            });

            await prisma.user.update({
                where: { id: user.id },
                data: {
                    stripeCustomerId: customerId,
                    defaultPaymentMethodId: paymentMethod.id
                }
            });

            return res.json({
                success: true,
                message: "Payment method saved successfully."
            });

        } catch (error) {
            next(error);
        }
    }
);

// CREATE PAYMENT INTENT FOR PLATFORM COMMISSION
router.post(
    "/commission",
    authenticate,
    authorize("CARRIER"),
    async (req, res, next) => {
        try {
            const validation = z.object({
                loadId: z.string().min(1)
            }).safeParse(req.body);

            if (!validation.success) {
                return res.status(400).json({
                    success: false,
                    message: "Valid load ID is required."
                });
            }

            const load = await prisma.load.findUnique({
                where: {
                    id: validation.data.loadId
                }
            });

            if (!load || load.status !== "COMPLETED") {
                return res.status(400).json({
                    success: false,
                    message: "Only completed loads can be charged."
                });
            }

            const customer = await prisma.user.findUnique({
                where: { id: req.user.id }
            });

            if (!customer.stripeCustomerId) {
                return res.status(400).json({
                    success: false,
                    message: "Please save a payment method first."
                });
            }

            if (!customer.defaultPaymentMethodId) {
                return res.status(400).json({
                    success: false,
                    message: "Default payment method is missing."
                });
            }

            return res.status(501).json({
                success: false,
                message: "Commission calculation and payment activation will be completed after the commission and carrier ownership rules are configured."
            });

        } catch (error) {
            next(error);
        }
    }
);

module.exports = router;
