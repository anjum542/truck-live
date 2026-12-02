require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const systemRoutes = require("./routes/system");

const app = express();
const PORT = process.env.PORT || 3000;

app.set("trust proxy", 1);

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());

app.use(express.json({ limit: "100kb" }));
app.use((err, _req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({ error: "Invalid JSON payload" });
  }
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({ error: "Request payload too large" });
  }
  return next(err);
});

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use("/api", limiter);

// 1. تمام ممکنہ راستوں پر public ڈھونڈنا
const candidatePublicDirs = [
  path.join(__dirname, "../public"),
  path.join(__dirname, "public"),
  path.resolve(process.cwd(), "public"),
  path.resolve(process.cwd(), "../public"),
];

const publicDir =
  candidatePublicDirs.find((dir) => fs.existsSync(path.join(dir, "index.html"))) ||
  path.join(__dirname, "../public");

// 2. uploads اور static فائلیں سرو کرنا
const candidateUploadDirs = [
  path.join(__dirname, "../uploads"),
  path.join(__dirname, "uploads"),
  path.resolve(process.cwd(), "uploads"),
];
const uploadStaticDir =
  candidateUploadDirs.find((dir) => fs.existsSync(dir)) ||
  path.join(__dirname, "../uploads");

app.use("/uploads", express.static(uploadStaticDir));
app.use(express.static(publicDir));

// 3. مین پیج ("/") کے لیے محفوظ سرو
app.get("/", (_req, res, next) => {
  const indexPath = path.join(publicDir, "index.html");
  if (!fs.existsSync(indexPath)) {
    return res.status(404).json({
      error: "index.html not found",
      searchedPaths: candidatePublicDirs,
      cwd: process.cwd(),
      dirname: __dirname,
    });
  }
  return res.sendFile(indexPath, (err) => {
    if (err) next(err);
  });
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "truck-live-server",
    publicDir,
    hasIndexHtml: fs.existsSync(path.join(publicDir, "index.html")),
  });
});

app.use("/api", systemRoutes);

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API route not found" });
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: `Upload error: ${err.message}` });
  }
  if (err && err.message === "Only PDF, JPG, and PNG files are allowed") {
    return res.status(400).json({ error: err.message });
  }
  console.error("Server error:", err);
  return res.status(500).json({ error: "Internal server error" });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
