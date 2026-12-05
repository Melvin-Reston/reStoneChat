import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../core/auth.service';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="login-wrap">
      <div class="login-brand">
        <span class="logo-tile"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 3H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4v3.5L13 17h7a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Z" fill="#0B4D2E"/><circle cx="7.5" cy="10" r="1.4" fill="#DCE9DE"/><circle cx="12" cy="10" r="1.4" fill="#DCE9DE"/><circle cx="16.5" cy="10" r="1.4" fill="#DCE9DE"/></svg></span>
        <span class="logo-text">Re-Stone Chat</span>
      </div>
      <div class="login-card" *ngIf="mode === 'login'">
        <h1>Sign in to Re-Stone Chat</h1>
        <p>Simple, private messaging for your everyday chats and groups.</p>
        <form (ngSubmit)="submit()">
          <div class="field">
            <label for="login">Email or username</label>
            <div class="input-wrap">
              <span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg></span>
              <input id="login" name="login" [(ngModel)]="login" autocomplete="username" placeholder="Enter your email or username" />
            </div>
          </div>
          <div class="field">
            <div class="field-label-row">
              <label for="password">Password</label>
              <button type="button" class="link-btn" (click)="forgotPassword()">Forgot password?</button>
            </div>
            <div class="input-wrap">
              <span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg></span>
              <input id="password" name="password" [type]="showPassword ? 'text' : 'password'" [(ngModel)]="password" autocomplete="current-password" placeholder="Enter your password" />
              <button type="button" class="eye-btn" (click)="showPassword = !showPassword" [attr.aria-label]="showPassword ? 'Hide password' : 'Show password'"><span *ngIf="!showPassword"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></span><span *ngIf="showPassword"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.9A10.8 10.8 0 0 1 12 5.5c6.5 0 10 6.5 10 6.5a17.6 17.6 0 0 1-3.2 3.9M6.6 6.6A16.9 16.9 0 0 0 2 12s3.5 6.5 10 6.5c1.5 0 2.9-.4 4.1-1"/></svg></span></button>
            </div>
          </div>
          <p class="login-notice" *ngIf="forgotNotice">{{ forgotNotice }}</p>
          <p class="form-error">{{ error }}</p>
          <button class="btn-primary" type="submit" [disabled]="busy">
            {{ busy ? 'Signing in…' : 'Sign in' }}
          </button>
        </form>
        <div class="divider" *ngIf="allowSignUp"><span>or</span></div>
        <button class="outline-btn" type="button" *ngIf="allowSignUp" (click)="switchMode('register')">
          <span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.5-6.5 8-6.5s8 2.5 8 6.5"/></svg></span> Create an account
        </button>
      </div>
      <div class="login-card" *ngIf="mode === 'register'">
        <h1>Create an account</h1>
        <p>Simple, private messaging for your everyday chats and groups.</p>
        <form (ngSubmit)="submit()">
          <div class="field">
            <label for="reg-name">Full name</label>
            <div class="input-wrap">
              <span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.5-6.5 8-6.5s8 2.5 8 6.5"/></svg></span>
              <input id="reg-name" name="regName" [(ngModel)]="regName" autocomplete="name" placeholder="Your full name" />
            </div>
          </div>
          <div class="field">
            <label for="reg-login">Username</label>
            <div class="input-wrap">
              <span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg></span>
              <input id="reg-login" name="regLogin" [(ngModel)]="regLogin" autocomplete="username" placeholder="Choose a username" />
            </div>
          </div>
          <div class="field">
            <label for="reg-password">Password</label>
            <div class="input-wrap">
              <span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg></span>
              <input id="reg-password" name="regPassword" [type]="showRegPassword ? 'text' : 'password'" [(ngModel)]="regPassword" autocomplete="new-password" placeholder="Enter your password" />
              <button type="button" class="eye-btn" (click)="showRegPassword = !showRegPassword" [attr.aria-label]="showRegPassword ? 'Hide password' : 'Show password'"><span *ngIf="!showRegPassword"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></span><span *ngIf="showRegPassword"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.9A10.8 10.8 0 0 1 12 5.5c6.5 0 10 6.5 10 6.5a17.6 17.6 0 0 1-3.2 3.9M6.6 6.6A16.9 16.9 0 0 0 2 12s3.5 6.5 10 6.5c1.5 0 2.9-.4 4.1-1"/></svg></span></button>
            </div>
          </div>
          <div class="field">
            <label for="reg-confirm">Confirm password</label>
            <div class="input-wrap">
              <span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg></span>
              <input id="reg-confirm" name="regConfirm" [type]="showRegConfirm ? 'text' : 'password'" [(ngModel)]="regConfirm" autocomplete="new-password" placeholder="Enter your password again" />
              <button type="button" class="eye-btn" (click)="showRegConfirm = !showRegConfirm" [attr.aria-label]="showRegConfirm ? 'Hide password' : 'Show password'"><span *ngIf="!showRegConfirm"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></span><span *ngIf="showRegConfirm"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.9A10.8 10.8 0 0 1 12 5.5c6.5 0 10 6.5 10 6.5a17.6 17.6 0 0 1-3.2 3.9M6.6 6.6A16.9 16.9 0 0 0 2 12s3.5 6.5 10 6.5c1.5 0 2.9-.4 4.1-1"/></svg></span></button>
            </div>
          </div>
          <p style="font-size:12.5px;color:var(--muted);text-align:left;margin-bottom:12px;">At least 8 characters, with a letter and a number.</p>
          <p class="form-error">{{ error }}</p>
          <button class="btn-primary" type="submit" [disabled]="busy">
            {{ busy ? 'Creating account…' : 'Create account' }}
          </button>
        </form>
        <p class="login-note">
          You will see no chats and no other members until you are added to a group, or you search for someone to chat with.
        </p>
      </div>
      <p class="login-foot" *ngIf="mode === 'login' && allowSignUp">
        New to Re-Stone Chat?
        <button type="button" class="link-btn" (click)="switchMode('register')">Create an account</button>
      </p>
      <p class="login-foot" *ngIf="mode === 'login' && !allowSignUp">
        New accounts are created by an admin.
      </p>
      <p class="login-foot" *ngIf="mode === 'register'">
        Already have an account?
        <button type="button" class="link-btn" (click)="switchMode('login')">Sign in</button>
      </p>
    </div>
  `,
})
export class LoginComponent implements OnInit {
  private auth = inject(AuthService);
  private router = inject(Router);
  private cd = inject(ChangeDetectorRef);

  // Same zoneless pattern as the chat component: async HTTP callbacks do
  // not refresh the view on their own, so force a check after they run.
  // Without this, a wrong-password error is set in state but never shown.
  private refreshView() {
    try {
      this.cd.detectChanges();
    } catch {
      // View already destroyed (navigated away).
    }
  }

  mode: 'login' | 'register' = 'login';
  allowSignUp = true;
  login = '';
  password = '';
  showPassword = false;
  showRegPassword = false;
  showRegConfirm = false;
  forgotNotice = '';
  regName = '';
  regLogin = '';
  regPassword = '';
  regConfirm = '';
  error = '';
  busy = false;

  ngOnInit() {
    // Whether account creation is offered is a system setting. When the
    // superuser turns public sign-up off, the buttons are hidden and
    // registration is refused by the backend too.
    this.auth.getPublicSettings().subscribe({
      next: (res) => {
        this.allowSignUp = res.allowSignUp;
        this.refreshView();
      },
      error: () => {},
    });
  }

  switchMode(mode: 'login' | 'register') {
    if (mode === 'register' && !this.allowSignUp) return;
    this.mode = mode;
    this.error = '';
    this.forgotNotice = '';
    this.refreshView();
  }

  forgotPassword() {
    // No password-reset backend exists. Say so plainly instead of
    // pretending a reset email will arrive.
    this.forgotNotice =
      'Password reset is not set up yet. Ask an admin to reset your password, or change it from Settings after you sign in.';
    this.refreshView();
  }

  submit() {
    this.error = '';
    if (this.mode === 'login') {
      if (!this.login.trim() || !this.password) {
        this.error = 'Enter your login and password.';
        return;
      }
      this.busy = true;
      // The backend accepts the existing username/login only; the typed
      // value is sent exactly as entered (see README honest limits).
      this.auth.login(this.login.trim(), this.password).subscribe({
        next: () => this.router.navigate(['/']),
        error: (err) => {
          this.error = err?.error?.error || 'That login or password is not correct.';
          this.busy = false;
          this.refreshView();
        },
      });
      return;
    }
    if (!this.regName.trim() || !this.regLogin.trim() || !this.regPassword) {
      this.error = 'Enter your name, a login, and a password.';
      return;
    }
    if (this.regPassword !== this.regConfirm) {
      this.error = 'The passwords do not match.';
      return;
    }
    this.busy = true;
    this.auth
      .register(this.regName.trim(), this.regLogin.trim(), this.regPassword, this.regConfirm)
      .subscribe({
        next: () => this.router.navigate(['/']),
        error: (err) => {
          this.error = err?.error?.error || 'Could not create that account.';
          this.busy = false;
          this.refreshView();
        },
      });
  }
}
