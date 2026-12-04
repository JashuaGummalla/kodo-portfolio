// public/js/firebase-config.js
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import { getAuth, GoogleAuthProvider } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

// Paste your actual Firebase Web App config here
const firebaseConfig = {
    apiKey: "AIzaSyC0ruCU_1xXBHQUR_EnglNn0ej1maCTlNM",
    authDomain: "kodo-dev-c241e.firebaseapp.com",
    projectId: "kodo-dev-c241e",
    storageBucket: "kodo-dev-c241e.firebasestorage.app",
    messagingSenderId: "141639113332",
    appId: "1:141639113332:web:b266024e3ceaa1f1c18f21"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const googleProvider = new GoogleAuthProvider();

