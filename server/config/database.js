const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient({
    log:
        process.env.NODE_ENV === "development"
            ? ["query", "info", "warn", "error"]
            : ["error"]
});

let isConnected = false;


// CONNECT DATABASE
async function connectDatabase() {
    if (isConnected) {
        return prisma;
    }

    await prisma.$connect();

    isConnected = true;

    console.log("TruckGo Database Connected Successfully.");

    return prisma;
}


// DISCONNECT DATABASE
async function disconnectDatabase() {
    if (!isConnected) {
        return;
    }

    await prisma.$disconnect();

    isConnected = false;

    console.log("TruckGo Database Disconnected.");
}


// CHECK DATABASE CONNECTION
async function checkDatabase() {
    await prisma.$queryRaw`SELECT 1`;

    return true;
}


module.exports = {
    prisma,
    connectDatabase,
    disconnectDatabase,
    checkDatabase
};
