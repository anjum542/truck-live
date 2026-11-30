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
   LIVE RATE PREVIEW CALCULATOR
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

function estimatePreviewDistance(pickup, delivery) {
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

function getPreviewTruckMultiplier(truckType) {
    switch (truckType) {
        case "SMALL":
            return 0.95;
        case "REEFER":
            return 1.25;
        case "LARGE":
            return 1.4;
        case "MEDIUM":
        default:
            return 1.15;
    }
}

function getPreviewCargoMultiplier(cargo, truckType) {
    const normalized = String(cargo || "").toLowerCase();
    if (truckType === "REEFER" || isColdOrMeatCargo(normalized)) {
        return 1.2;
    }
    if (normalized.includes("food")) {
        return 1.15;
    }
    if (normalized.includes("hazmat") || normalized.includes("chemical") || normalized.includes("fragile")) {
        return 1.25;
    }
    if (normalized.includes("heavy") || normalized.includes("machinery") || normalized.includes("steel") || normalized.includes("double")) {
        return 1.25;
    }
    return 1.0;
}

function updateLiveRatePreview() {
    const distEl = document.getElementById("preview-distance");
    const rpmEl = document.getElementById("preview-rpm");
    const rateEl = document.getElementById("preview-rate");

    if (!distEl || !rpmEl || !rateEl) return;

    const pickup = document.getElementById("pickup")?.value.trim() || "";
    const delivery = document.getElementById("delivery")?.value.trim() || "";
    const cargo = document.getElementById("cargo")?.value.trim() || "";
    const weight = Number(document.getElementById("weight")?.value || 0);
    const truckType = document.getElementById("truckType")?.value || "MEDIUM";

    const distanceMiles = estimatePreviewDistance(pickup, delivery);

    if (!distanceMiles || weight <= 0) {
        distEl.textContent = distanceMiles ?? "—";
        rpmEl.textContent = "—";
        rateEl.textContent = "—";
        return;
    }

    const fuelRate = 3.85;
    const baseRatePerMile = 2.1;

    const weightFactor = 1 + Math.min(weight / 10000, 1.5) * 0.35;
    const fuelFactor = Math.max(0.85, fuelRate / 3.5);
    const cargoFactor = getPreviewCargoMultiplier(cargo, truckType);
    const truckFactor = getPreviewTruckMultiplier(truckType);

    const ratePerMile = Number((baseRatePerMile * weightFactor * fuelFactor * cargoFactor * truckFactor).toFixed(2));
    const autoRate = Number((distanceMiles * ratePerMile).toFixed(2));

    distEl.textContent = distanceMiles;
    rpmEl.textContent = ratePerMile.toFixed(2);
    rateEl.textContent = autoRate.toFixed(2);
}

["pickup", "delivery", "cargo", "weight", "truckType"].forEach(id => {
    const field = document.getElementById(id);
    if (field) {
        field.addEventListener("input", updateLiveRatePreview);
        field.addEventListener("change", updateLiveRatePreview);
    }
});


/* =====================================
   API REQUEST FUNCTION
===================================== */

async function apiRequest(endpoint, options = {}) {

    const token = localStorage.getItem("truckgo_token");

    const headers = {
        "Content-Type": "application/json",
        ...(options.headers || {})
    };

    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    const response = await fetch(`${API_URL}${endpoint}`, {
        ...options,
        headers
    });

    let data = {};

    try {
        data = await response.json();
    } catch {
        data = {};
    }

    if (!response.ok) {
        throw new Error(data.message || "Something went wrong.");
    }

    return data;
}


/* =====================================
   USER LOGIN
===================================== */

if (loginForm) {

    loginForm.addEventListener("submit", async event => {

        event.preventDefault();

        const message = document.getElementById("login-message");

        const email = document.getElementById("login-email").value.trim();

        const password = document.getElementById("login-password").value;

        message.textContent = "Logging in...";

        try {

            const result = await apiRequest("/auth/login", {

                method: "POST",

                body: JSON.stringify({
                    email,
                    password
                })

            });

            if (result.token) {

                localStorage.setItem("truckgo_token", result.token);

                message.textContent = "Login successful!";

                message.style.color = "green";

                setTimeout(() => {
                    closeModal(loginModal);
                    window.location.reload();
                }, 1000);

            }

        } catch (error) {

            message.textContent = error.message;

            message.style.color = "red";

        }

    });

}


/* =====================================
   USER REGISTRATION
===================================== */

if (registerForm) {

    registerForm.addEventListener("submit", async event => {

        event.preventDefault();

        const message = document.getElementById("register-message");

        const name = document.getElementById("register-name").value.trim();

        const email = document.getElementById("register-email").value.trim();

        const password = document.getElementById("register-password").value;

        const role = document.getElementById("register-role").value;

        message.textContent = "Creating account...";

        try {

            const result = await apiRequest("/auth/register", {

                method: "POST",

                body: JSON.stringify({
                    name,
                    email,
                    password,
                    role
                })

            });

            if (result.token) {

                localStorage.setItem("truckgo_token", result.token);

                message.textContent = "Account created successfully!";

                message.style.color = "green";

                setTimeout(() => {
                    closeModal(registerModal);
                    window.location.reload();
                }, 1000);

            }

        } catch (error) {

            message.textContent = error.message;

            message.style.color = "red";

        }

    });

}


/* =====================================
   POST A LOAD
===================================== */

if (loadForm) {

    loadForm.addEventListener("submit", async event => {

        event.preventDefault();

        const message = document.getElementById("load-message");

        const token = localStorage.getItem("truckgo_token");

        if (!token) {

            message.textContent = "Please login as a shipper first.";

            message.style.color = "red";

            openModal(loginModal);

            return;

        }

        const companyName = document.getElementById("companyName")?.value.trim() || "";
        const pickup = document.getElementById("pickup").value.trim();
        const delivery = document.getElementById("delivery").value.trim();
        const cargo = document.getElementById("cargo").value.trim();
        const weight = Number(document.getElementById("weight").value);
        const truckType = document.getElementById("truckType")?.value || "MEDIUM";

        message.textContent = "Calculating auto rate & submitting load...";

        try {

            const created = await apiRequest("/loads", {

                method: "POST",

                body: JSON.stringify({
                    companyName,
                    pickup,
                    delivery,
                    cargo,
                    weight,
                    truckType
                })

            });

            const createdLoad = created.load;
            const rateSummary = createdLoad && (createdLoad.autoRate ?? createdLoad.rate) !== undefined
                ? ` Auto Rate: $${createdLoad.autoRate ?? createdLoad.rate} (${createdLoad.distanceMiles ?? "—"} mi)`
                : "";

            message.textContent = `Load submitted successfully!${rateSummary}`;

            message.style.color = "green";

            loadForm.reset();
            updateLiveRatePreview();

            loadAvailableLoads();

        } catch (error) {

            message.textContent = error.message;

            message.style.color = "red";

        }

    });

}


/* =====================================
   LOAD AVAILABLE LOADS
===================================== */

async function acceptLoadDirect(loadId, button) {
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = "Accepting...";

    try {
        await apiRequest(`/loads/${loadId}/accept`, {
            method: "POST"
        });

        button.textContent = "Load Accepted Direct!";
        setTimeout(() => {
            loadAvailableLoads();
        }, 700);
    } catch (error) {
        alert(error.message);
        button.disabled = false;
        button.textContent = originalText;
    }
}

async function loadAvailableLoads() {

    if (!loadsList) return;

    const token = localStorage.getItem("truckgo_token");

    if (!token) {

        loadsList.innerHTML = `
            <p class="loading-message">
                Login to view available loads.
            </p>
        `;

        return;

    }

    try {

        const selectedTruck = truckFilter?.value || "ALL";
        const query = selectedTruck !== "ALL"
            ? `?truckType=${encodeURIComponent(selectedTruck)}`
            : "";

        const result = await apiRequest(`/loads${query}`);

        const loads = result.loads || [];

        if (loads.length === 0) {

            loadsList.innerHTML = `
                <p class="loading-message">
                    No available loads match this selection right now.
                </p>
            `;

            return;

        }

        loadsList.innerHTML = "";

        loads.forEach(load => {

            const card = document.createElement("article");

            card.className = "service-card";

            const companyName = load.companyName || "Direct Shipper";
            const truckKey = String(load.truckType || "MEDIUM").toUpperCase();
            const truckText = TRUCK_LABELS[truckKey] || truckKey;
            const distanceMiles = load.distanceMiles ?? "—";
            const autoRate = load.autoRate ?? load.rate ?? "—";
            const ratePerMile = load.ratePerMile ?? "—";

            const title = document.createElement("h3");
            title.textContent = `${load.pickup} → ${load.delivery}`;

            const companyEl = document.createElement("p");
            companyEl.innerHTML = `<strong>Company / Order:</strong> ${escapeHTML(companyName)}`;

            const truckEl = document.createElement("p");
            truckEl.innerHTML = `<strong>Truck / Trailer:</strong> ${escapeHTML(truckText)}`;

            const distance = document.createElement("p");
            distance.innerHTML = `<strong>Distance:</strong> ${escapeHTML(distanceMiles)} miles`;

            const cargo = document.createElement("p");
            cargo.innerHTML = `<strong>Cargo:</strong> ${escapeHTML(load.cargo)}`;

            const weight = document.createElement("p");
            weight.innerHTML = `<strong>Weight:</strong> ${escapeHTML(load.weight)} kg`;

            const rate = document.createElement("p");
            rate.innerHTML = `<strong>Auto Rate:</strong> $${escapeHTML(autoRate)} <span>($${escapeHTML(ratePerMile)}/mi)</span>`;

            const acceptBtn = document.createElement("button");
            acceptBtn.type = "button";
            acceptBtn.className = "btn btn-primary";
            acceptBtn.style.marginTop = "10px";
            acceptBtn.textContent = "Accept Load Direct";
            acceptBtn.addEventListener("click", () => acceptLoadDirect(load.id, acceptBtn));

            card.append(title, companyEl, truckEl, distance, cargo, weight, rate, acceptBtn);

            loadsList.appendChild(card);

        });

    } catch (error) {

        loadsList.innerHTML = `
            <p class="loading-message">
                ${escapeHTML(error.message)}
            </p>
        `;

    }

}

if (truckFilter) {
    truckFilter.addEventListener("change", () => {
        loadAvailableLoads();
    });
}


/* =====================================
   HTML SECURITY HELPER
===================================== */

function escapeHTML(value) {

    return String(value).replace(/[&<>"']/g, character => {

        const entities = {
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#039;"
        };

        return entities[character];

    });

}


/* =====================================
   LOGOUT
===================================== */

function logoutTruckGo() {

    localStorage.removeItem("truckgo_token");

    window.location.reload();

}


/* =====================================
   INITIALIZE APPLICATION
===================================== */

document.addEventListener("DOMContentLoaded", () => {

    updateLiveRatePreview();
    loadAvailableLoads();

    console.log("TruckGo application initialized.");

});
