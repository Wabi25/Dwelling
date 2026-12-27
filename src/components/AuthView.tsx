import React, { useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { Eye, EyeOff, KeyRound, Mail, RefreshCw, ShieldCheck } from 'lucide-react';
import { auth, db, googleProvider } from '../firebase';
import { BOOTSTRAPPED_OWNER_EMAIL, SCHEMA_LIMITS, type UserProfile, type UserRole } from '../types';
import { clampStr, normalizeEmail } from '../utils/format';
import { cancelAllScheduledNotifications } from '../utils/notifications';
import { isNativeApp } from '../utils/platform';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthViewProps {
  pendingVerificationUser: User | null;
  onVerificationRefresh: () => Promise<void>;
  onProfileCreated: (profile: UserProfile) => void;
}

type Mode = 'login' | 'register' | 'reset';

export const AuthView: React.FC<AuthViewProps> = ({
  pendingVerificationUser,
  onVerificationRefresh,
  onProfileCreated,
}) => {
  const [mode, setMode] = useState<Mode>('login');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  const [showInviteField, setShowInviteField] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [emailProviderNotEnabled, setEmailProviderNotEnabled] = useState(false);
  const [resetSentTo, setResetSentTo] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  const mapAuthError = (err: unknown): string => {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/operation-not-allowed') {
      setEmailProviderNotEnabled(true);
      return 'Email/Password sign-in is not enabled yet in your Firebase project. Enable it in Firebase Console -> Authentication -> Sign-in method -> Email/Password.';
    }
    if (code === 'auth/email-already-in-use') return 'An account already exists for this email. Try signing in instead.';
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
      return 'Incorrect email or password. Please check your credentials and try again.';
    }
    if (code === 'auth/weak-password') return 'Password must be at least 6 characters long.';
    if (code === 'auth/invalid-email') return 'Please enter a valid email address.';
    if (code === 'auth/user-disabled') return 'This account has been disabled. Contact the property owner or admin.';
    if (code === 'auth/too-many-requests') return 'Too many attempts. Please wait a minute before requesting another email.';
    if (code === 'auth/network-request-failed') return 'Network error. Check your internet connection and try again.';
    if (code === 'auth/invalid-action-code' || code === 'auth/expired-action-code') {
      return 'That email link is expired or was already used. Request a fresh link and open only the newest email.';
    }
    if (
      code === 'auth/missing-continue-uri' ||
      code === 'auth/invalid-continue-uri' ||
      code === 'auth/unauthorized-continue-uri'
    ) {
      return 'The email link redirect domain is not authorized in Firebase Console -> Authentication -> Settings -> Authorized domains.';
    }
    if (code === 'auth/unauthorized-domain') {
      return 'Google Sign-In cannot run from this app domain. Please sign in with your registered email and password instead (or tap Forgot password? to set a password for your email).';
    }
    if (code === 'auth/popup-closed-by-user') return 'Sign-in window was closed before finishing.';
    if (code === 'auth/popup-blocked') return 'Sign-in window was blocked. Please use your email and password instead.';
    return err instanceof Error ? err.message : 'Authentication failed. Please try again.';
  };

  const nativeApp = isNativeApp();

  const handleSendPasswordReset = async (targetEmail: string) => {
    const cleanEmail = normalizeEmail(targetEmail);
    if (!cleanEmail) {
      setError('Please enter your email address.');
      return;
    }
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      setResetSentTo(cleanEmail);
      setResendCooldown(30);
      setInfo(
        `Password reset link sent to ${cleanEmail}. Check your inbox and spam folder, and open only the newest email (older links expire and show "The requested action is invalid").`,
      );
    } catch (err) {
      setError(mapAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setEmailProviderNotEnabled(false);

    const cleanEmail = normalizeEmail(email);
    if (!cleanEmail) {
      setError('Please enter your email address.');
      return;
    }

    if (mode === 'reset') {
      await handleSendPasswordReset(cleanEmail);
      return;
    }

    setBusy(true);
    try {

      if (mode === 'login') {
        await signInWithEmailAndPassword(auth, cleanEmail, password);
        // Save optional pending invite code for profile completion if user hasn't created profile yet
        if (inviteCode.trim()) {
          sessionStorage.setItem('dwelling_pending_invite', inviteCode.trim().toUpperCase());
        }
        return;
      }

      // Register mode
      const cleanName = clampStr(fullName, SCHEMA_LIMITS.fullNameMax);
      if (!cleanName) {
        setError('Please enter your full name.');
        setBusy(false);
        return;
      }
      if (password.length < 6) {
        setError('Password must be at least 6 characters.');
        setBusy(false);
        return;
      }

      const trimmedCode = inviteCode.trim().toUpperCase();
      if (trimmedCode) {
        sessionStorage.setItem('dwelling_pending_invite', trimmedCode);
      }
      sessionStorage.setItem(
        'dwelling_pending_profile',
        JSON.stringify({
          fullName: cleanName,
          phone: clampStr(phone, SCHEMA_LIMITS.phoneMax),
        }),
      );

      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      await updateProfile(cred.user, { displayName: cleanName });

      if (!cred.user.emailVerified) {
        await sendEmailVerification(cred.user);
      } else {
        // Rare case if auto-verified
        const created = await ensureUserProfile(cred.user, cleanName, clampStr(phone, SCHEMA_LIMITS.phoneMax), trimmedCode);
        if (created) onProfileCreated(created);
      }
    } catch (err) {
      setError(mapAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      if (inviteCode.trim()) {
        sessionStorage.setItem('dwelling_pending_invite', inviteCode.trim().toUpperCase());
      }
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setError(mapAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResendVerification = async () => {
    if (!pendingVerificationUser || resendCooldown > 0) return;
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      await sendEmailVerification(pendingVerificationUser);
      setResendCooldown(30);
      setInfo(
        'A fresh verification link was sent. Check your inbox and spam folder, and open only the newest email.',
      );
    } catch (err) {
      setError(mapAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCheckVerified = async () => {
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      await onVerificationRefresh();
      if (auth.currentUser && !auth.currentUser.emailVerified) {
        setInfo('Your email is not verified yet. Click the link sent to your inbox, then tap again.');
      }
    } catch (err) {
      setError(mapAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  // Dedicated email verification gate for Email/Password signups
  if (pendingVerificationUser) {
    return (
      <div className="min-h-screen bg-[#F6F7F8] flex items-center justify-center p-5">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 sm:p-8">
          <div className="w-11 h-11 rounded-xl bg-[#F0FDF4] text-[#14532D] flex items-center justify-center">
            <Mail className="w-5 h-5" />
          </div>
          <h1 className="mt-4 font-display text-2xl font-semibold text-slate-900 tracking-tight">
            Verify your email
          </h1>
          <p className="mt-2 text-sm text-slate-600 leading-relaxed">
            We sent a verification link to <strong className="text-slate-900">{pendingVerificationUser.email}</strong>.
            Open the link to secure your account and unlock your dashboard.
          </p>

          {error && (
            <div className="mt-4 rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">
              {error}
            </div>
          )}
          {info && (
            <div className="mt-4 rounded-xl bg-[#F0FDF4] border border-emerald-200 px-3.5 py-2.5 text-sm text-[#14532D]">
              {info}
            </div>
          )}

          <div className="mt-6 space-y-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCheckVerified()}
              className="w-full min-h-[46px] flex items-center justify-center gap-2 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} />
              I have verified my email
            </button>
            <button
              type="button"
              disabled={busy || resendCooldown > 0}
              onClick={() => void handleResendVerification()}
              className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 disabled:opacity-60 transition-colors cursor-pointer"
            >
              {resendCooldown > 0
                ? `Resend verification link (${resendCooldown}s)`
                : 'Resend verification link'}
            </button>
            <button
              type="button"
              onClick={() => {
                void cancelAllScheduledNotifications().finally(() => {
                  void signOut(auth);
                });
              }}
              className="w-full min-h-[44px] rounded-xl text-slate-500 text-sm font-medium hover:text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              Sign out & use another email
            </button>
          </div>
          <p className="mt-4 text-xs text-slate-500 leading-relaxed">
            Did the link say <strong className="text-slate-700">&ldquo;The requested action is invalid&rdquo;</strong>? That happens if a link expired or was already used — request a fresh link above and open only the newest email.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F6F7F8] lg:grid lg:grid-cols-12">
      {/* Left architectural brand panel on desktop */}
      <div className="hidden lg:flex lg:col-span-6 xl:col-span-7 relative bg-[#0F3D21] overflow-hidden">
        <img
          src="/src/assets/images/apartment_hero_1797812832928.webp"
          alt="Modern residential apartment building exterior"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/35 to-slate-950/20" />
        <div className="relative z-10 flex flex-col justify-between p-12 text-white w-full">
          <div className="flex items-center gap-2.5">
            <img src="/icon.svg" alt="" className="w-9 h-9 rounded-lg" />
            <span className="font-display text-xl font-semibold tracking-tight">Dwelling</span>
          </div>
          <div className="max-w-lg">
            <h1 className="font-display text-4xl font-semibold leading-tight tracking-tight [text-wrap:balance]">
              Rent, charges, and payment proofs in one calm ledger.
            </h1>
            <p className="mt-4 text-base text-slate-200 leading-relaxed">
              Built for apartment tenants, managers, admins, and owners — with individual unit due dates, custom utility charges, receipt verification, and timely reminders.
            </p>
            <div className="mt-8 grid grid-cols-3 gap-6 pt-6 border-t border-white/20 text-sm">
              <div>
                <p className="font-display font-semibold text-white">Multi-tenant</p>
                <p className="mt-1 text-slate-300">Varying due dates per unit</p>
              </div>
              <div>
                <p className="font-display font-semibold text-white">Proof review</p>
                <p className="mt-1 text-slate-300">Accept or reject receipts</p>
              </div>
              <div>
                <p className="font-display font-semibold text-white">Due alerts</p>
                <p className="mt-1 text-slate-300">Reminders & status updates</p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Right auth form panel */}
      <div className="lg:col-span-6 xl:col-span-5 flex flex-col justify-center px-5 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] sm:px-10 lg:px-14 min-h-screen lg:min-h-0">
        <div className="w-full max-w-md mx-auto">
          <div className="flex items-center justify-between gap-4 mb-8 lg:mb-10">
            <div className="flex items-center gap-2.5 lg:hidden">
              <img src="/icon.svg" alt="" className="w-8 h-8 rounded-lg" />
              <span className="font-display text-lg font-semibold text-slate-900 tracking-tight">Dwelling</span>
            </div>
            <div className="ml-auto">
              <PWAInstallButton />
            </div>
          </div>

          <h2 className="font-display text-2xl sm:text-3xl font-semibold text-slate-900 tracking-tight">
            {mode === 'login' ? 'Sign in' : mode === 'register' ? 'Create account' : 'Reset password'}
          </h2>
          <p className="mt-1.5 text-sm text-slate-600">
            {mode === 'login'
              ? 'Use your registered email and password to access your units or dashboard.'
              : mode === 'register'
                ? 'Register as a tenant, or enter a staff access code for manager, admin, or owner access.'
                : 'Enter your email and we will send you a password reset link.'}
          </p>

          {/* Segmented mode switcher */}
          {mode !== 'reset' && (
            <div className="mt-6 grid grid-cols-2 gap-1 p-1 bg-slate-200/70 rounded-xl">
              <button
                type="button"
                onClick={() => { setMode('login'); setError(null); setInfo(null); }}
                className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  mode === 'login' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => { setMode('register'); setError(null); setInfo(null); }}
                className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  mode === 'register' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Register
              </button>
            </div>
          )}

          {error && (
            <div className="mt-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-800 leading-relaxed">
              <p>{error}</p>
              {emailProviderNotEnabled && (
                <p className="mt-2 text-xs text-red-700">
                  Tip: Open Firebase Console → Authentication → Sign-in method → enable <strong>Email/Password</strong> and click Save.
                </p>
              )}
            </div>
          )}

          {info && (
            <div className="mt-4 rounded-xl bg-[#F0FDF4] border border-emerald-200 px-4 py-3 text-sm text-[#14532D]">
              {info}
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
            {mode === 'register' && (
              <>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">Full name</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    maxLength={SCHEMA_LIMITS.fullNameMax}
                    placeholder="e.g. Andrea Santos"
                    className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">Mobile number (optional)</label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    maxLength={SCHEMA_LIMITS.phoneMax}
                    placeholder="+63 917 000 0000"
                    className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">Email address</label>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                maxLength={SCHEMA_LIMITS.emailMax}
                placeholder="you@example.com"
                className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
              />
            </div>

            {mode !== 'reset' && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-sm font-medium text-slate-700">Password</label>
                  {mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => { setMode('reset'); setError(null); setInfo(null); }}
                      className="text-xs font-medium text-[#14532D] hover:underline cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full h-11 pl-3.5 pr-11 rounded-xl bg-white border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-0 top-0 h-11 w-11 flex items-center justify-center text-slate-500 hover:text-slate-800 cursor-pointer"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}

            {mode === 'register' && (
              <div>
                {!showInviteField ? (
                  <button
                    type="button"
                    onClick={() => setShowInviteField(true)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#14532D] hover:underline cursor-pointer"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    Have a manager, admin, or owner access code?
                  </button>
                ) : (
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1.5">
                      Staff access code (optional)
                    </label>
                    <input
                      type="text"
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                      maxLength={SCHEMA_LIMITS.inviteCodeMax}
                      placeholder="DW-XXXXXXXX"
                      className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                    />
                    <p className="mt-1 text-xs text-slate-500">
                      Provided by the property owner or admin. Leave blank for a tenant account.
                    </p>
                  </div>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[46px] rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {busy
                ? 'Please wait...'
                : mode === 'login'
                  ? 'Sign In'
                  : mode === 'register'
                    ? 'Create Account'
                    : 'Send Reset Link'}
            </button>

            {mode === 'reset' && (
              <div className="space-y-2">
                {resetSentTo && (
                  <button
                    type="button"
                    disabled={busy || resendCooldown > 0}
                    onClick={() => void handleSendPasswordReset(resetSentTo)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                  >
                    {resendCooldown > 0
                      ? `Resend reset link (${resendCooldown}s)`
                      : 'Resend reset link'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => { setMode('login'); setError(null); setInfo(null); setResetSentTo(null); }}
                  className="w-full min-h-[44px] rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Back to Sign In
                </button>
              </div>
            )}
          </form>

          {mode !== 'reset' && !nativeApp && (
            <>
              <div className="my-5 flex items-center gap-3 text-xs text-slate-400">
                <div className="flex-1 h-px bg-slate-200" />
                <span>or continue with</span>
                <div className="flex-1 h-px bg-slate-200" />
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleGoogleSignIn()}
                className="w-full min-h-[46px] flex items-center justify-center gap-2.5 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 transition-colors cursor-pointer"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                </svg>
                Continue with Google
              </button>
            </>
          )}

          {mode === 'login' && nativeApp && (
            <p className="mt-4 rounded-xl bg-slate-100 px-3.5 py-2.5 text-xs text-slate-600 leading-relaxed">
              Sign in with your full email address and password. Originally signed up with Google? Tap <strong className="text-slate-800">Forgot password?</strong> above to set a password for your email.
            </p>
          )}

          <div className="mt-6 flex items-start gap-2 text-xs text-slate-500 leading-relaxed">
            <ShieldCheck className="w-4 h-4 text-[#14532D] shrink-0 mt-0.5" />
            <span>
              Role permissions are enforced securely per account. Tenants only see their own units, charges, and receipts.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

function isTransientOfflineError(err: unknown): boolean {
  const code = (err as { code?: string })?.code || '';
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return code === 'unavailable' || msg.includes('offline') || msg.includes('unavailable');
}

export async function ensureUserProfile(
  user: User,
  fallbackName?: string,
  fallbackPhone?: string,
  explicitInviteCode?: string,
): Promise<UserProfile | null> {
  const userRef = doc(db, 'users', user.uid);
  let existingSnap = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      existingSnap = await getDoc(userRef);
      break;
    } catch (err) {
      if (attempt < 2 && isTransientOfflineError(err)) {
        await new Promise((res) => setTimeout(res, 700 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  if (existingSnap?.exists()) {
    return existingSnap.data() as UserProfile;
  }

  if (!user.emailVerified) {
    return null;
  }

  const cleanEmail = normalizeEmail(user.email || '');
  const savedProfileRaw = sessionStorage.getItem('dwelling_pending_profile');
  let savedName = '';
  let savedPhone = '';
  if (savedProfileRaw) {
    try {
      const parsed = JSON.parse(savedProfileRaw) as { fullName?: string; phone?: string };
      savedName = parsed.fullName || '';
      savedPhone = parsed.phone || '';
    } catch {
      // ignore malformed
    }
  }

  const pendingInvite = (explicitInviteCode || sessionStorage.getItem('dwelling_pending_invite') || '').trim().toUpperCase();
  let role: UserRole = cleanEmail === BOOTSTRAPPED_OWNER_EMAIL ? 'owner' : 'tenant';
  let assignedPropertyIds: string[] = [];
  let appliedInviteCode = '';

  const batch = writeBatch(db);

  if (role !== 'owner' && pendingInvite.length >= SCHEMA_LIMITS.inviteCodeMin) {
    const inviteRef = doc(db, 'staffInvites', pendingInvite);
    try {
      const inviteSnap = await getDoc(inviteRef);
      if (inviteSnap.exists()) {
        const inv = inviteSnap.data();
        if (inv.used === false && normalizeEmail(inv.email) === cleanEmail) {
          role = inv.role as UserRole;
          assignedPropertyIds = Array.isArray(inv.propertyIds) ? inv.propertyIds.slice(0, 20) : [];
          appliedInviteCode = pendingInvite;
          batch.update(inviteRef, {
            used: true,
            usedByUid: user.uid,
            updatedAt: serverTimestamp(),
          });
        }
      }
    } catch {
      // Invite lookup failed or unauthorized; proceed safely as tenant
    }
  }

  const fullName = clampStr(
    fallbackName || savedName || user.displayName || cleanEmail.split('@')[0] || 'Resident',
    SCHEMA_LIMITS.fullNameMax,
  );

  const profileData: UserProfile = {
    uid: user.uid,
    fullName,
    email: cleanEmail,
    phone: clampStr(fallbackPhone || savedPhone || '', SCHEMA_LIMITS.phoneMax),
    role,
    status: 'active',
    inviteCode: appliedInviteCode,
    assignedPropertyIds,
  };

  batch.set(userRef, {
    ...profileData,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  await batch.commit();
  sessionStorage.removeItem('dwelling_pending_profile');
  sessionStorage.removeItem('dwelling_pending_invite');

  return profileData;
}
