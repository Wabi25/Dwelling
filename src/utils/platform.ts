import { Capacitor } from '@capacitor/core';

export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (Capacitor.isNativePlatform()) return true;
    return Capacitor.getPlatform() !== 'web';
  } catch {
    return false;
  }
}
