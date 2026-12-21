# Building & Publishing the Signed Android APK on GitHub

This workspace builds the web/PWA app, and does not include the Android SDK/Java toolchain needed to compile and sign a binary `.apk` directly here. Instead, a ready-to-run **GitHub Actions** workflow (`.github/workflows/build-signed-apk.yml`) is included so GitHub builds, signs, and publishes `Dwelling-release.apk` automatically.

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
- **Manual build:** Open the **Actions** tab → **Build Signed Android APK** → **Run workflow**. Download `Dwelling-release-apk` from the finished run.
- **Public Releases link for tenants & admins:** Push a version tag:
  ```bash
  git tag v1.0.0
  git push origin v1.0.0
  ```
  GitHub automatically attaches **`Dwelling-release.apk`** under the **Releases** tab so anyone with the link can download and install it on Android.

## 5. Enable Android Google Sign-In (Optional)
If tenants/admins use **Continue with Google** inside the native Android APK, add your release keystore's SHA-1 fingerprint inside **Firebase Console → Project settings → Your Android app** (`app.dwelling.apartments`). Email & Password login works directly without SHA-1 setup once enabled in **Authentication → Sign-in method**.
