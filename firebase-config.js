// Firebase web app settings for cloud sync (Google sign-in + Firestore).
// These values identify the Firebase project; they are meant to be public and are not secrets.
// Access to the data is protected by Google sign-in and the rules in firestore.rules.
// Set to null to turn cloud sync off (progress then stays in each browser).
const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyDFnSuHuowKbZtj-NcCb8rVCJmiz0GUCUo',
  authDomain: 'guild-bis-tracker.firebaseapp.com',
  projectId: 'guild-bis-tracker',
  storageBucket: 'guild-bis-tracker.firebasestorage.app',
  messagingSenderId: '943195067809',
  appId: '1:943195067809:web:b4d817358eef29986527e0',
};

// Google accounts (Firebase user UIDs) that may start a guild; everyone else can only join with an invite link.
// A user UID is not secret: it is in the Firebase console under Authentication -> Users.
// Keep this list the same as isFounder() in firestore.rules. An empty list lets anyone start a guild.
const GUILD_FOUNDERS = ['LRlJvstO6TeaXPcfLXXc8Fp6XCG3'];
