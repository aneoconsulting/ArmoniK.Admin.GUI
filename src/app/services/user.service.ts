import { User } from '@aneoconsultingfr/armonik.api.angular';
import { Injectable, computed } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { BehaviorSubject, Observable, filter, take } from 'rxjs';

/**
 * Where the current user stands.
 * The GUI starts without waiting for the control plane, so a user can still be `loading` while pages render.
 */
export type UserState =
  | { status: 'loading' }
  | { status: 'connected', user: User.AsObject }
  | { status: 'unavailable' };

@Injectable()
export class UserService {
  private readonly state$ = new BehaviorSubject<UserState>({ status: 'loading' });

  readonly state = toSignal(this.state$, { requireSync: true });

  /**
   * The connected user, undefined while loading or when it could not be retrieved.
   */
  readonly user = computed(() => {
    const state = this.state();
    return state.status === 'connected' ? state.user : undefined;
  });

  /**
   * Emits the state once it is no longer `loading`, then completes.
   */
  readonly settled$: Observable<UserState> = this.state$.pipe(
    filter(state => state.status !== 'loading'),
    take(1),
  );

  setUser(user: User.AsObject): void {
    this.state$.next({ status: 'connected', user });
  }

  setUnavailable(): void {
    this.state$.next({ status: 'unavailable' });
  }
}
