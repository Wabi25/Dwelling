# Dwelling

Dwelling is an apartment management app for property owners, managers and tenants. It handles units and leases, rent and utility billing, and proof of payment in one place. It runs as a web app (PWA) and as an Android app.

> **Status:** in active development, working toward version 2.0.0. PDF payment receipts are still being finished. Older APKs on the Releases page may not work with the current database rules.

## Who it is for

| Role | What they can do |
|---|---|
| Owner | Manage all properties and accounts, including admin and owner roles |
| Admin | Manage properties, tenants and managers |
| Manager | Work only on the properties assigned to them |
| Tenant | View their own bills and statements, and submit proof of payment |

## Features

- Properties, units, leases and staff invitations
- Rent, water, electricity and other charges, including split utility bills
- Partial payments, running balances and advance credit
- Proof of payment upload and staff review
- PDF statements and CSV export
- Due-date reminders on Android (updated when the tenant opens the app)
- In-app notifications, staff chat and dark mode

## Tech stack

React, TypeScript, Vite, Tailwind CSS, Firebase (Authentication and Firestore) and Capacitor for Android.

## Run it locally

You need Node.js 24 or later.

```bash
git clone https://github.com/Wabi25/Dwelling.git
cd Dwelling
npm install --legacy-peer-deps
npm run dev
```

The app opens at `http://localhost:3000`.

## Use your own Firebase project

Do this before running your own copy, so you don't connect to the original project.

1. Create a Firebase project with Email/Password sign-in and a Firestore database.
2. Replace the values in `firebase-applet-config.json`.
3. Set your database ID in `firebase.json`.
4. Replace the owner email in `src/types.ts` and `firestore.rules`.
5. Change `GITHUB_REPO` in `src/types.ts`, which the update checker uses.
6. Deploy the rules and indexes:

```bash
npx firebase deploy --only firestore,storage --project YOUR_PROJECT_ID
```

## Tests

```bash
npm run lint         # type check
npm run build        # production build
npm run test:rules   # security rules, needs Java 21 or later
```

The rules tests also run on every push through GitHub Actions.

## Android APK

The APK is built and signed by GitHub Actions. See [ANDROID_APK_GUIDE.md](ANDROID_APK_GUIDE.md) for signing keys, manual builds and releases.

## Security

- Access is enforced by Firestore rules according to role and property.
- Receipt images are stored in Firestore. Firebase Storage access is denied.
- Never commit keystores, passwords, personal screenshots or logs.

This project has not had an independent security audit. Review and test the rules before using it with real tenant or payment data.

## Disclaimer

Receipts and statements produced by the app are acknowledgments only. They are not official BIR invoices.
