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
        case "REEFER":
            return 1.25;
        case "LARGE":
            return 1.4;
        case "MEDIUM":
        default:
            return 1.15;
    }
}

function getCargoMultiplier(cargo, truckType) {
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

function calculateConsistentRate({ pickup, delivery, cargo, weight, truckType = "MEDIUM" }) {
    const distanceMiles = estimateDistance(pickup, delivery);
    const numericWeight = Number(weight || 0);

    if (!distanceMiles || numericWeight <= 0) {
        return {
            distanceMiles,
            ratePerMile: null,
            autoRate: null
        };
    }

    const fuelRate = 3.85;
    const baseRatePerMile = 2.1;

    const weightFactor = 1 + Math.min(numericWeight / 10000, 1.5) * 0.35;
    const fuelFactor = Math.max(0.85, fuelRate / 3.5);
    const cargoFactor = getCargoMultiplier(cargo, truckType);
    const truckFactor = getTruckMultiplier(truckType);

    const ratePerMile = Number((baseRatePerMile * weightFactor * fuelFactor * cargoFactor * truckFactor).toFixed(2));
    const autoRate = Number((distanceMiles * ratePerMile).toFixed(2));

    return {
        distanceMiles,
        ratePerMile,
        autoRate
    };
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

    const calc = calculateConsistentRate({ pickup, delivery, cargo, weight, truckType });

    distEl.textContent = calc.distanceMiles ?? "—";
    rpmEl.textContent = calc.ratePerMile !== null ? calc.ratePerMile.toFixed(2) : "—";
    rateEl.textContent = calc.autoRate !== null ? calc.autoRate.toFixed(2) : "—";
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

        const previewCalc = calculateConsistentRate({ pickup, delivery, cargo, weight, truckType });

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
                    truckType,
                    distanceMiles: previewCalc.distanceMiles,
                    ratePerMile: previewCalc.ratePerMile,
                    autoRate: previewCalc.autoRate
                })

            });

            const createdLoad = created.load;
            const finalRate = createdLoad && (createdLoad.autoRate ?? createdLoad.rate) !== undefined
                ? (createdLoad.autoRate ?? createdLoad.rate)
                : previewCalc.autoRate;
            const finalMiles = createdLoad?.distanceMiles ?? previewCalc.distanceMiles ?? "—";

            const rateSummary = finalRate !== null && finalRate !== undefined
                ? ` Auto Rate: $${finalRate} (${finalMiles} mi)`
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
   EDIT & DELETE LOAD (SHIPPER / OWNER)
===================================== */

async function deleteLoad(loadId, button) {
    if (!confirm("Are you sure you want to delete this load?")) return;

    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = "Deleting...";

    try {
        await apiRequest(`/loads/${loadId}`, {
            method: "DELETE"
        });
        loadAvailableLoads();
    } catch (error) {
        alert(error.message);
        button.disabled = false;
        button.textContent = originalText;
    }
}

function renderEditFormOnCard(card, load) {
    const existingEditor = card.querySelector(".edit-load-box");
    if (existingEditor) {
        existingEditor.remove();
        return;
    }

    const editBox = document.createElement("div");
    editBox.className = "edit-load-box";
    editBox.style.marginTop = "12px";
    editBox.style.padding = "12px";
    editBox.style.borderRadius = "8px";
    editBox.style.background = "#f9fafb";
    editBox.style.border = "1px solid #d1d5db";

    const currentTruck = String(load.truckType || "MEDIUM").toUpperCase();

    editBox.innerHTML = `
        <p style="margin: 0 0 8px;"><strong>Edit Load</strong></p>
        <label style="display:block; margin-bottom:4px;">Company / Order</label>
        <input type="text" class="edit-company" value="${escapeHTML(load.companyName || "")}" style="width:100%; margin-bottom:8px; padding:6px;">

        <label style="display:block; margin-bottom:4px;">Pickup</label>
        <input type="text" class="edit-pickup" value="${escapeHTML(load.pickup || "")}" style="width:100%; margin-bottom:8px; padding:6px;">

        <label style="display:block; margin-bottom:4px;">Delivery</label>
        <input type="text" class="edit-delivery" value="${escapeHTML(load.delivery || "")}" style="width:100%; margin-bottom:8px; padding:6px;">

        <label style="display:block; margin-bottom:4px;">Cargo</label>
        <input type="text" class="edit-cargo" value="${escapeHTML(load.cargo || "")}" style="width:100%; margin-bottom:8px; padding:6px;">

        <label style="display:block; margin-bottom:4px;">Weight (kg)</label>
        <input type="number" class="edit-weight" min="1" value="${escapeHTML(load.weight || "")}" style="width:100%; margin-bottom:8px; padding:6px;">

        <label style="display:block; margin-bottom:4px;">Truck / Trailer</label>
        <select class="edit-truck" style="width:100%; margin-bottom:10px; padding:6px;">
            <option value="SMALL" ${currentTruck === "SMALL" ? "selected" : ""}>Box Truck (16ft - 26ft)</option>
            <option value="MEDIUM" ${currentTruck === "MEDIUM" ? "selected" : ""}>53ft Semi / Dry Van</option>
            <option value="REEFER" ${currentTruck === "REEFER" ? "selected" : ""}>Reefer / Cold Truck (Meat & Cold)</option>
            <option value="LARGE" ${currentTruck === "LARGE" ? "selected" : ""}>Heavy / Flatbed / Double Trailers</option>
        </select>

        <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-primary save-edit-btn">Save Changes</button>
            <button type="button" class="btn btn-outline cancel-edit-btn">Cancel</button>
        </div>
    `;

    editBox.querySelector(".cancel-edit-btn").addEventListener("click", () => {
        editBox.remove();
    });

    editBox.querySelector(".save-edit-btn").addEventListener("click", async saveBtn => {
        const companyName = editBox.querySelector(".edit-company").value.trim();
        const pickup = editBox.querySelector(".edit-pickup").value.trim();
        const delivery = editBox.querySelector(".edit-delivery").value.trim();
        const cargo = editBox.querySelector(".edit-cargo").value.trim();
        const weight = Number(editBox.querySelector(".edit-weight").value);
        const truckType = editBox.querySelector(".edit-truck").value;

        if (!pickup || !delivery || !cargo || !weight || weight <= 0) {
            alert("Please fill valid pickup, delivery, cargo, and weight.");
            return;
        }

        const calc = calculateConsistentRate({ pickup, delivery, cargo, weight, truckType });

        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";

        try {
            await apiRequest(`/loads/${load.id}`, {
                method: "PATCH",
                body: JSON.stringify({
                    companyName,
                    pickup,
                    delivery,
                    cargo,
                    weight,
                    truckType,
                    distanceMiles: calc.distanceMiles,
                    ratePerMile: calc.ratePerMile,
                    autoRate: calc.autoRate
                })
            });
            loadAvailableLoads();
        } catch (error) {
            alert(error.message);
            saveBtn.disabled = false;
            saveBtn.textContent = "Save Changes";
        }
    });

    card.appendChild(editBox);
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

            const calcFallback = calculateConsistentRate({
                pickup: load.pickup,
                delivery: load.delivery,
                cargo: load.cargo,
                weight: load.weight,
                truckType: truckKey
            });

            const distanceMiles = load.distanceMiles ?? calcFallback.distanceMiles ?? "—";
            const autoRate = load.autoRate ?? load.rate ?? calcFallback.autoRate ?? "—";
            const ratePerMile = load.ratePerMile ?? calcFallback.ratePerMile ?? "—";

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

            const actionsRow = document.createElement("div");
            actionsRow.style.display = "flex";
            actionsRow.style.gap = "8px";
            actionsRow.style.flexWrap = "wrap";
            actionsRow.style.marginTop = "10px";

            const acceptBtn = document.createElement("button");
            acceptBtn.type = "button";
            acceptBtn.className = "btn btn-primary";
            acceptBtn.textContent = "Accept Load Direct";
            acceptBtn.addEventListener("click", () => acceptLoadDirect(load.id, acceptBtn));

            const editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "btn btn-outline";
            editBtn.textContent = "Edit";
            editBtn.addEventListener("click", () => renderEditFormOnCard(card, { ...load, companyName }));

            const deleteBtn = document.createElement("button");
            deleteBtn.type = "button";
            deleteBtn.className = "btn btn-outline";
            deleteBtn.textContent = "Delete";
            deleteBtn.addEventListener("click", () => deleteLoad(load.id, deleteBtn));

            actionsRow.append(acceptBtn, editBtn, deleteBtn);

            card.append(title, companyEl, truckEl, distance, cargo, weight, rate, actionsRow);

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
