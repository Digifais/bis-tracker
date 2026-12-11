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

// The one guild this site is for. Only its members can use BiSbound: the Worker (tools/bnet-worker.js) checks the guild at
// Battle.net sign-in and firestore.rules lets only them in. Keep the name the same in all three. Officers and the guild
// leader come from the in-game ranks (OFFICER_RANK in the Worker).
const SITE_GUILD = { name: 'High Grade Slackers', region: 'eu' };

// The webmaster: always in, shown as Webmaster, with the guild leader's powers on the site. Their first visit sets up the guild page when there is none. A Firebase
// user UID ("bnet-" + the Battle.net account id; not secret, it's in the Firebase console under Authentication -> Users).
// Keep it the same as isWebmaster() in firestore.rules.
const WEBMASTER = 'bnet-131962126';
