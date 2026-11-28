const express = require("express");
const Stripe = require("stripe");
const { prisma } = require("../config/database");

const router = express.Router();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// Stripe requires the original raw request body.
router.post(
    "/",
    express.raw({ type: "application/json" }),
    async (req, res) => {
        const signature = req.headers["stripe-signature"];

        if (!signature) {
            return res.status(400).send("Missing Stripe signature.");
        }

        let event;

        try {
            event = stripe.webhooks.constructEvent(
                req.body,
                signature,
                process.env.STRIPE_WEBHOOK_SECRET
            );
        } catch (error) {
            console.error("Stripe webhook signature error:", error.message);
            return res.status(400).send("Invalid webhook signature.");
        }

        try {
            switch (event.type) {
                case "payment_intent.succeeded": {
                    const paymentIntent = event.data.object;

                    console.log(
                        "TruckGo payment successful:",
                        paymentIntent.id
                    );

                    // Payment records will be updated here
                    // after the Payment model is configured.
                    break;
                }

                case "payment_intent.payment_failed": {
                    const paymentIntent = event.data.object;

                    console.log(
                        "TruckGo payment failed:",
                        paymentIntent.id
                    );

                    break;
                }

                case "setup_intent.succeeded": {
                    const setupIntent = event.data.object;

                    console.log(
                        "TruckGo payment method setup completed:",
                        setupIntent.id
                    );

                    break;
                }

                default:
                    console.log(
                        "Unhandled Stripe event:",
                        event.type
                    );
            }

            return res.json({
                received: true
            });

        } catch (error) {
            console.error("Webhook processing error:", error);

            return res.status(500).json({
                success: false,
                message: "Webhook processing failed."
            });
        }
    }
);

module.exports = router;
