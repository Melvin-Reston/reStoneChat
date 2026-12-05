import { Routes } from '@angular/router';
import { LoginComponent } from './pages/login.component';
import { ChatComponent } from './pages/chat.component';
import { authGuard } from './core/auth.guard';

export const routes: Routes = [
  { path: 'login', component: LoginComponent },
  { path: '', component: ChatComponent, canActivate: [authGuard] },
  { path: '**', redirectTo: '' },
];
