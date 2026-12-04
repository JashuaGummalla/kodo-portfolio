// public/js/auth.js
import { auth, db, googleProvider } from "./firebase-config.js";
import {
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    signInWithPopup,
    updateProfile,
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
    doc,
    getDoc,
    setDoc,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const authForm = document.getElementById("authForm");
const googleBtn = document.getElementById("googleSignInBtn");
const authMessage = document.getElementById("authMessage");
const submitBtn = document.getElementById("submitBtn");

function showMessage(text, type = "error") {
    authMessage.textContent = text;
    authMessage.className = `auth-message ${type}`;
}

// Route user based on whether they completed onboarding
async function routeUserAfterAuth(user) {
    const userRef = doc(db, "users", user.uid);
    const userSnap = await getDoc(userRef);

    if (userSnap.exists() && userSnap.data().onboardingComplete) {
        window.location.href = "dashboard.html";
    } else {
        // Create baseline user record if first time
        if (!userSnap.exists()) {
            await setDoc(userRef, {
                uid: user.uid,
                email: user.email,
                displayName: user.displayName || "",
                onboardingComplete: false,
                createdAt: serverTimestamp()
            });
        }
        window.location.href = "onboarding.html";
    }
}

// Auto-redirect if already logged in on index.html
onAuthStateChanged(auth, (user) => {
    if (user && window.location.pathname.endsWith("index.html") || window.location.pathname === "/") {
        routeUserAfterAuth(user);
    }
});

// Email/Password Form Submit
authForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    authMessage.style.display = "none";

    const isRegister = document.querySelector(".auth-tab.active").dataset.mode === "register";
    const email = document.getElementById("email").value.trim();
    const password = document.getElementById("password").value;
    const fullName = document.getElementById("fullName").value.trim();

    submitBtn.disabled = true;
    submitBtn.textContent = isRegister ? "Creating ledger..." : "Signing in...";

    try {
        if (isRegister) {
            if (!fullName) {
                throw new Error("Please enter your full name.");
            }
            const cred = await createUserWithEmailAndPassword(auth, email, password);
            await updateProfile(cred.user, { displayName: fullName });
            await setDoc(doc(db, "users", cred.user.uid), {
                uid: cred.user.uid,
                email: cred.user.email,
                displayName: fullName,
                onboardingComplete: false,
                createdAt: serverTimestamp()
            });
            window.location.href = "onboarding.html";
        } else {
            const cred = await signInWithEmailAndPassword(auth, email, password);
            await routeUserAfterAuth(cred.user);
        }
    } catch (err) {
        const cleanError = err.message.replace("Firebase: ", "").replace(/\(auth\/.*\)\.?/, "");
        showMessage(cleanError || "Authentication failed. Please check your details.");
        submitBtn.disabled = false;
        submitBtn.textContent = isRegister ? "Create Account & Continue" : "Sign In to Kodo";
    }
});

// Google One-Click Sign-In
googleBtn.addEventListener("click", async () => {
    authMessage.style.display = "none";
    try {
        const result = await signInWithPopup(auth, googleProvider);
        await routeUserAfterAuth(result.user);
    } catch (err) {
        showMessage("Google sign-in was cancelled or blocked. Try again.");
    }
});