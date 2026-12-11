import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';

export type PushStatus =
  | 'enabled' // permission granted and this device is subscribed
  | 'off' // supported, but not subscribed on this device
  | 'blocked' // permission denied in the browser settings
  | 'ios-not-installed' // iPhone/iPad: works only from the installed app
  | 'unsupported'; // browser has no Web Push

// Web Push on this device. Permission is only ever requested from the
// Settings toggle (a user tap), never on page load. On sign-in, when
// permission was already granted and message alerts are on, the
// subscription is silently re-registered so endpoint rotation and
// shared-device sign-ins stay correct.
@Injectable({ providedIn: 'root' })
export class PushService {
  private http = inject(HttpClient);
  private base = environment.apiUrl;
  private registration: ServiceWorkerRegistration | null = null;

  get supported(): boolean {
    return (
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window
    );
  }

  get isIos(): boolean {
    const ua = navigator.userAgent || '';
    return (
      /iPad|iPhone|iPod/.test(ua) ||
      // iPadOS reports itself as a Mac with touch.
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    );
  }

  get isInstalled(): boolean {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as unknown as { standalone?: boolean }).standalone === true
    );
  }

  async status(): Promise<PushStatus> {
    if (!this.supported) {
      return this.isIos && !this.isInstalled ? 'ios-not-installed' : 'unsupported';
    }
    if (Notification.permission === 'denied') return 'blocked';
    if (Notification.permission !== 'granted') return 'off';
    try {
      const reg = await this.ensureRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      return sub ? 'enabled' : 'off';
    } catch {
      return 'off';
    }
  }

  async ensureRegistration(): Promise<ServiceWorkerRegistration | null> {
    if (!this.supported) return null;
    if (this.registration) return this.registration;
    try {
      this.registration = await navigator.serviceWorker.register('/sw.js', {
        scope: '/',
      });
      return this.registration;
    } catch {
      return null;
    }
  }

  // Turn notifications on for this device. Must be called from a user
  // tap so the browser shows its permission prompt. Returns the new
  // status; never throws.
  async enable(): Promise<PushStatus> {
    if (!this.supported) return this.status();
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') return this.status();
      const ok = await this.subscribeAndRegister();
      return ok ? 'enabled' : this.status();
    } catch {
      return this.status();
    }
  }

  // Turn notifications off for this device: forget it on the server and
  // unsubscribe locally. Never throws.
  async disable(): Promise<void> {
    try {
      const reg = await this.ensureRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        await this.removeFromServer(sub.endpoint);
        await sub.unsubscribe().catch(() => false);
      }
    } catch {
      // Already off, or the browser refused: the server-side setting
      // still stops pushes to this account.
    }
  }

  // Silent repair on sign-in/open: only when permission is already
  // granted (so no prompt can appear). Handles endpoint rotation and
  // transfers the device to whoever is signed in now.
  async ensureRegistered(): Promise<void> {
    if (!this.supported || Notification.permission !== 'granted') return;
    try {
      await this.subscribeAndRegister();
    } catch {
      // Best effort; Settings shows the real status.
    }
  }

  // Signing out: stop this device getting the previous user's
  // notifications, but keep the browser subscription so the next
  // sign-in on this device can re-register it at once.
  async removeThisDeviceFromServer(): Promise<void> {
    try {
      const reg = await this.ensureRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) await this.removeFromServer(sub.endpoint);
    } catch {
      // Best effort; the next sign-in re-registers ownership anyway.
    }
  }

  async sendTest(): Promise<number> {
    const res = await firstValueFrom(
      this.http.post<{ sent: number }>(`${this.base}/push/test`, {})
    );
    return res.sent;
  }

  private async subscribeAndRegister(): Promise<boolean> {
    const reg = await this.ensureRegistration();
    if (!reg) return false;
    const { publicKey } = await firstValueFrom(
      this.http.get<{ publicKey: string }>(`${this.base}/push/public-key`)
    );
    const keyBytes = urlBase64ToUint8Array(publicKey);
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub.options.applicationServerKey, keyBytes)) {
      // The server's VAPID key changed: the old subscription can never
      // receive pushes again, so replace it.
      await this.removeFromServer(sub.endpoint).catch(() => {});
      await sub.unsubscribe().catch(() => false);
      sub = null;
    }
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes as BufferSource,
      });
    }
    await firstValueFrom(
      this.http.post(`${this.base}/push/subscriptions`, {
        subscription: sub.toJSON(),
        userAgent: navigator.userAgent,
      })
    );
    return true;
  }

  private async removeFromServer(endpoint: string): Promise<void> {
    await firstValueFrom(
      this.http.delete(`${this.base}/push/subscriptions`, { body: { endpoint } })
    );
  }
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function sameKey(existing: ArrayBuffer | null, wanted: Uint8Array): boolean {
  if (!existing) return false;
  const bytes = new Uint8Array(existing);
  if (bytes.length !== wanted.length) return false;
  return bytes.every((b, i) => b === wanted[i]);
}
