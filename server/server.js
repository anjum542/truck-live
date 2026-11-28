require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const rateLimit = require("express-rate-limit");

const { connectDatabase, disconnectDatabase } = require("./config/database");

const app = express();

const PORT = process.env.PORT || 5000;

if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is missing from environment variables.");
}

if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is missing from environment variables.");
}


// SECURITY HEADERS
app.use(helmet());


// CORS CONFIGURATION
const allowedOrigins = (process.env.FRONTEND_URL || "")
    .split(",")
    .map(origin => origin.trim())
    .filter(Boolean);

app.use(cors({
    origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
            return callback(null, true);
        }

        return callback(new Error("Origin not allowed by CORS"));
    },
    credentials: true
}));


// RATE LIMITING
app.use(rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    standardHeaders: "draft-8",
    legacyHeaders: false
}));


// HEALTH CHECK
app.get("/health", (req, res) => {
    res.json({
        success: true,
        service: "TruckGo API",
        status: "running"
    });
});


// API INFORMATION
app.get("/api", (req, res) => {
    res.json({
        name: "TruckGo",
        version: "1.0.0",
        message: "Global Trucking Marketplace API"
    });
});


// ROUTES
app.use(express.json({ limit: "1mb" }));

app.use("/api/auth", require("./routes/auth"));
app.use("/api/loads", require("./routes/loads"));
app.use("/api/payments", require("./routes/payments"));
app.use("/api/earnings", require("./routes/earnings"));


// 404 HANDLER
app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: "API endpoint not found."
    });
});


// ERROR HANDLER
app.use((error, req, res, next) => {
    console.error("TruckGo API Error:", error.message);

    res.status(error.status || 500).json({
        success: false,
        message: error.status ? error.message : "Internal server error."
    });
});


// START SERVER
let server;

async function startServer() {
    try {
        await connectDatabase();

        server = app.listen(PORT, () => {
            console.log(`TruckGo server running on port ${PORT}`);
        });

    } catch (error) {
        console.error("Database connection failed:", error.message);
        process.exit(1);
    }
}


// GRACEFUL SHUTDOWN
async function shutdown() {
    console.log("Shutting down TruckGo...");

    if (server) {
        server.close();
    }

    await disconnectDatabase();

    process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);


startServer();

module.exports = app;
