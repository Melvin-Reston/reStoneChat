import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, tap } from 'rxjs';
import { environment } from '../../environments/environment';
import { Member } from './models';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private http = inject(HttpClient);
  private userSubject = new BehaviorSubject<Member | null>(null);
  user$ = this.userSubject.asObservable();

  get token(): string | null {
    return localStorage.getItem('familychat_token');
  }

  get currentUser(): Member | null {
    return this.userSubject.value;
  }

  login(login: string, password: string) {
    return this.http
      .post<{ token: string; user: Member }>(`${environment.apiUrl}/auth/login`, { login, password })
      .pipe(
        tap((res) => {
          localStorage.setItem('familychat_token', res.token);
          this.userSubject.next(res.user);
        })
      );
  }

  register(fullName: string, login: string, password: string, confirmPassword: string) {
    return this.http
      .post<{ token: string; user: Member }>(`${environment.apiUrl}/auth/register`, {
        fullName,
        login,
        password,
        confirmPassword,
      })
      .pipe(
        tap((res) => {
          localStorage.setItem('familychat_token', res.token);
          this.userSubject.next(res.user);
        })
      );
  }

  loadMe() {
    if (!this.token) return;
    this.http.get<{ user: Member }>(`${environment.apiUrl}/auth/me`).subscribe({
      next: (res) => this.userSubject.next(res.user),
      error: () => this.signOut(),
    });
  }

  getPublicSettings() {
    return this.http.get<{ allowSignUp: boolean }>(`${environment.apiUrl}/public-settings`);
  }

  setUser(user: Member) {
    this.userSubject.next(user);
  }

  signOut() {
    localStorage.removeItem('familychat_token');
    this.userSubject.next(null);
  }
}
