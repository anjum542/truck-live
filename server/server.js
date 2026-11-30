require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const rateLimit = require("express-rate-limit");

const {
    connectDatabase,
    disconnectDatabase
} = require("./config/database");

const app = express();

if (!process.env.JWT_SECRET || !process.env.DATABASE_URL) {
    throw new Error("JWT_SECRET and DATABASE_URL are required.");
}

const defaultOrigins = [
    "https://truck-live.vercel.app"
];

const envOrigins = (process.env.FRONTEND_URL || "")
    .split(",")
    .map(origin => origin.trim())
    .filter(Boolean);

const allowedOrigins = [...new Set([...defaultOrigins, ...envOrigins])];

app.use(helmet());

app.use(cors({
    origin: function (origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) {
            return callback(null, true);
        }

        return callback(new Error("Origin not allowed by CORS."));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"]
}));

const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    standardHeaders: "draft-7",
    legacyHeaders: false
});

app.use(limiter);

// Stripe webhook must receive raw body before JSON parsing.
app.use(
    "/api/webhooks/stripe",
    require("./routes/stripe-webhook")
);

// Normal API requests use JSON.
app.use(express.json({ limit: "1mb" }));

app.get("/health", (req, res) => {
    res.json({
        success: true,
        message: "TruckGo Backend is running."
    });
});

app.use("/api/auth", require("./routes/auth"));
app.use("/api/loads", require("./routes/loads"));
app.use("/api/payments", require("./routes/payments"));
app.use("/api/earnings", require("./routes/earnings"));

app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: "API route not found."
    });
});

app.use((error, req, res, next) => {
    console.error(error);

    res.status(500).json({
        success: false,
        message: "Internal server error."
    });
});

const PORT = process.env.PORT || 5000;

async function startServer() {
    await connectDatabase();

    app.listen(PORT, () => {
        console.log(`TruckGo server running on port ${PORT}`);
    });
}

startServer().catch(async error => {
    console.error("Server startup failed:", error);
    await disconnectDatabase();
    process.exit(1);
});

process.on("SIGTERM", async () => {
    await disconnectDatabase();
    process.exit(0);
});
