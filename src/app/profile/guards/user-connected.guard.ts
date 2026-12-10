import { Injectable, inject } from '@angular/core';
import { Router, UrlTree } from '@angular/router';
import { UserService } from '@services/user.service';
import { Observable, map } from 'rxjs';

@Injectable({
  providedIn: 'root'
})
export class UserConnectedGuard {
  private readonly userService = inject(UserService);
  private readonly router = inject(Router);

  /**
   * Waits for the user request started at startup to settle, so only this route waits for it, not the whole GUI.
   */
  canActivate(): Observable<boolean | UrlTree> {
    return this.userService.settled$.pipe(
      map(state => state.status === 'connected' ? true : this.router.parseUrl('/dashboard')),
    );
  }
}
