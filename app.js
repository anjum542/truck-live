/* =====================================
   TRUCKGO FRONTEND APPLICATION
===================================== */

const API_URL = window.TRUCKGO_API_URL || "https://truck-live-production-e4fe6245.up.railway.app/api";

const TRUCK_LABELS = {
    SMALL: "Box Truck (16ft - 26ft)",
    MEDIUM: "53ft Semi / Dry Van",
    REEFER: "Reefer / Cold Truck (Meat & Cold)",
    LARGE: "Heavy / Flatbed / Double Trailers"
};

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


/* =====================================
   ELEMENTS
===================================== */

const loginModal = document.getElementById("login-modal");
const registerModal = document.getElementById("register-modal");

const loginOpen = document.getElementById("login-open");
const registerOpen = document.getElementById("register-open");

const loadForm = document.getElementById("load-form");
const loginForm = document.getElementById("login-form");
const registerForm = document.getElementById("register-form");

const loadsList = document.getElementById("loads-list");
const truckFilter = document.getElementById("truck-filter");


/* =====================================
   CURRENT YEAR
===================================== */

const yearElement = document.getElementById("current-year");

if (yearElement) {
    yearElement.textContent = new Date().getFullYear();
}


/* =====================================
   MODAL FUNCTIONS
===================================== */

function openModal(modal) {
    if (modal) {
        modal.classList.add("active");
    }
}

function closeModal(modal) {
    if (modal) {
        modal.classList.remove("active");
    }
}

if (loginOpen) {
    loginOpen.addEventListener("click", () => {
        openModal(loginModal);
    });
}

if (registerOpen) {
    registerOpen.addEventListener("click", () => {
        openModal(registerModal);
    });
}

document.querySelectorAll("[data-close]").forEach(button => {

    button.addEventListener("click", () => {

        const modalId = button.dataset.close;

        closeModal(document.getElementById(modalId));

    });

});

document.querySelectorAll(".modal").forEach(modal => {

    modal.addEventListener("click", event => {

        if (event.target === modal) {
            closeModal(modal);
        }

    });

});

document.addEventListener("keydown", event => {

    if (event.key === "Escape") {
        closeModal(loginModal);
        closeModal(registerModal);
    }

});


/* =====================================
   SHARED PRICING & RATE CALCULATOR
===================================== */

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

function estimateDistance(pickup, delivery) {
    const p = String(pickup || "").trim().toLowerCase();
    const d = String(delivery || "").trim().toLowerCase();
    if (!p || !d) return null;

    const key = `${p}->${d}`;
    if (KNOWN_DISTANCES[key]) {
        return KNOWN_DISTANCES[key];
    }

    const combined = `${p}|${d}`;
    let hash = 0;
    for (let i = 0; i < combined.length; i++) {
        hash = (hash * 31 + combined.charCodeAt(i)) % 450;
    }
    return 120 + hash;
}

function getTruckMultiplier(truckType) {
    switch (truckType) {
        case "SMALL":
            return 0.95;
