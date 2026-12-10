// Firebase web app settings for cloud sync (Battle.net sign-in through the Worker in tools/bnet-worker.js + Firestore).
// These values identify the Firebase project; they are meant to be public and are not secrets.
// Access to the data is protected by sign-in and the rules in firestore.rules.
// Set to null to turn cloud sync off (progress then stays in each browser).
const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyDFnSuHuowKbZtj-NcCb8rVCJmiz0GUCUo',
  authDomain: 'guild-bis-tracker.firebaseapp.com',
  projectId: 'guild-bis-tracker',
  storageBucket: 'guild-bis-tracker.firebasestorage.app',
  messagingSenderId: '943195067809',
  appId: '1:943195067809:web:b4d817358eef29986527e0',
};

// Accounts (Firebase user UIDs: "bnet-" + the Battle.net account id) that may start a guild; everyone else can only join
// with an invite link. A UID is not secret: a non-founder sees theirs on the Guild tab, and all are in the Firebase
// console under Authentication -> Users.
// Keep this list the same as isFounder() in firestore.rules. An empty list lets anyone start a guild.
const GUILD_FOUNDERS = ['LRlJvstO6TeaXPcfLXXc8Fp6XCG3'];
