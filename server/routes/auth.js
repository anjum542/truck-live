const express = require("express");
const router = express.Router();

// Test route for auth
router.get("/", (req, res) => {
    res.json({
        success: true,
        message: "Auth route is working."
    });
});

module.exports = router;
