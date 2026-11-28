require("dotenv").config();

const bcrypt = require("bcryptjs");
const { prisma, connectDatabase, disconnectDatabase } =
    require("../config/database");

async function main() {
    const ownerEmail = process.env.OWNER_EMAIL?.trim().toLowerCase();
    const ownerPassword = process.env.OWNER_INITIAL_PASSWORD;

    if (!ownerEmail || !ownerPassword) {
        throw new Error(
            "OWNER_EMAIL and OWNER_INITIAL_PASSWORD are required."
        );
    }

    if (ownerPassword.length < 12) {
        throw new Error(
            "Owner password must contain at least 12 characters."
        );
    }

    await connectDatabase();

    const existingUser = await prisma.user.findUnique({
        where: { email: ownerEmail }
    });

    if (existingUser) {
        if (existingUser.role !== "OWNER") {
            throw new Error(
                "This email already belongs to a non-owner account. Owner account was not changed."
            );
        }

        console.log("TruckGo Owner account already exists.");
        return;
    }

    const hashedPassword = await bcrypt.hash(ownerPassword, 12);

    await prisma.user.create({
        data: {
            name: "TruckGo Owner",
            email: ownerEmail,
            password: hashedPassword,
            role: "OWNER",
            status: "ACTIVE"
        }
    });

    console.log("TruckGo Owner account created successfully.");
}

main()
    .catch((error) => {
        console.error("Owner setup failed:", error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await disconnectDatabase();
    });
