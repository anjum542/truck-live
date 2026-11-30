/* =====================================
   TRUCKGO FRONTEND APPLICATION
===================================== */

const API_URL = window.TRUCKGO_API_URL || "https://truck-live-production-e4fe6245.up.railway.app/api";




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

        const pickup = document.getElementById("pickup").value.trim();

        const delivery = document.getElementById("delivery").value.trim();

        const cargo = document.getElementById("cargo").value.trim();

        const weight = Number(document.getElementById("weight").value);

        message.textContent = "Submitting load...";

        try {

            await apiRequest("/loads", {

                method: "POST",

                body: JSON.stringify({
                    pickup,
                    delivery,
                    cargo,
                    weight
                })

            });

            message.textContent = "Load submitted successfully!";

            message.style.color = "green";

            loadForm.reset();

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

        const result = await apiRequest("/loads");

        const loads = result.loads || [];

        if (loads.length === 0) {

            loadsList.innerHTML = `
                <p class="loading-message">
                    No available loads right now.
                </p>
            `;

            return;

        }

        loadsList.innerHTML = "";

        loads.forEach(load => {

            const card = document.createElement("article");

            card.className = "service-card";

            const title = document.createElement("h3");
            title.textContent = `${load.pickup} → ${load.delivery}`;

            const cargo = document.createElement("p");
            cargo.textContent = `Cargo: ${load.cargo}`;

            const weight = document.createElement("p");
            weight.textContent = `Weight: ${load.weight} kg`;

            card.append(title, cargo, weight);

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

    loadAvailableLoads();

    console.log("TruckGo application initialized.");

});
