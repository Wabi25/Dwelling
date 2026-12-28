# Building & Publishing the Signed Android APK on GitHub

This workspace builds the web/PWA app, and does not include the Android SDK/Java toolchain needed to compile and sign a binary `.apk` directly here. Instead, a ready-to-run **GitHub Actions** workflow (`.github/workflows/build-signed-apk.yml`) builds, signs, and publishes `Dwelling-v<version>.apk` automatically.

## 1. Push This Project to GitHub
Use the **GitHub** button in AI Studio to push or sync this repository to your GitHub account.

## 2. Generate Your Own Signing Keystore (One Time)
Run this on your computer (with Java installed) and keep the `.jks` file private—never commit it to GitHub:

```bash
keytool -genkey -v -keystore dwelling-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias dwelling
```

Convert it to Base64 so you can paste it into GitHub Secrets:

- **macOS / Linux:**
  ```bash
  base64 -i dwelling-release.jks | tr -d '\n'
  ```
- **Windows (PowerShell):**
  ```powershell
  [Convert]::ToBase64String([IO.File]::ReadAllBytes("dwelling-release.jks"))
  ```

## 3. Add 4 Repository Secrets on GitHub
Go to your GitHub repository **Settings → Secrets and variables → Actions → New repository secret** and add:

| Secret Name | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | The Base64 output from Step 2 |
| `ANDROID_KEYSTORE_PASSWORD` | Your keystore password |
| `ANDROID_KEY_ALIAS` | `dwelling` (or the alias you chose) |
| `ANDROID_KEY_PASSWORD` | Your key password |

## 4. Build & Publish Your Downloadable APK
- **Manual build:** Open the **Actions** tab → **Build Signed Android APK** → **Run workflow**. Download `Dwelling-v<version>-run.<run_number>-apk` from the finished run.
- **Public Releases link for tenants & admins:** Push a lowercase `v*` semver tag (matching `package.json` version):
  ```bash
  git tag v2.0.0
  git push origin v2.0.0
  ```
  GitHub validates the tag format, builds **`Dwelling-v2.0.0.apk`** with matching in-app version `2.0.0` and a strictly increasing `versionCode`, enforces `android:allowBackup="false"`, verifies `@capacitor/local-notifications` is listed in `assets/capacitor.plugins.json`, and attaches the APK under the **Releases** tab.

## 5. Enable Android Google Sign-In (Optional)
If tenants/admins use **Continue with Google** inside the native Android APK, add your release keystore's SHA-1 fingerprint inside **Firebase Console → Project settings → Your Android app** (`app.dwelling.apartments`). Email & Password login works directly without SHA-1 setup once enabled in **Authentication → Sign-in method**.
