import { TestBed } from '@angular/core/testing';
import { Router, UrlTree } from '@angular/router';
import { UserService } from '@services/user.service';
import { firstValueFrom } from 'rxjs';
import { UserConnectedGuard } from './user-connected.guard';

describe('UserConnectedGuard', () => {
  let guard: UserConnectedGuard;
  let userService: UserService;

  const dashboardTree = {} as UrlTree;
  const mockRouter = {
    parseUrl: jest.fn(() => dashboardTree),
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        UserConnectedGuard,
        UserService,
        { provide: Router, useValue: mockRouter },
      ]
    });
    guard = TestBed.inject(UserConnectedGuard);
    userService = TestBed.inject(UserService);
  });

  describe('user is connected', () => {
    it('should activate the route', async () => {
      userService.setUser({ username: 'user', roles: [], permissions: [] });
      expect(await firstValueFrom(guard.canActivate())).toBe(true);
    });
  });

  describe('user is unavailable', () => {
    it('should redirect to the dashboard', async () => {
      userService.setUnavailable();
      expect(await firstValueFrom(guard.canActivate())).toBe(dashboardTree);
      expect(mockRouter.parseUrl).toHaveBeenCalledWith('/dashboard');
    });
  });

  describe('user is loading', () => {
    it('should wait for the user before deciding', () => {
      const decision = jest.fn();
      guard.canActivate().subscribe(decision);
      expect(decision).not.toHaveBeenCalled();

      userService.setUser({ username: 'user', roles: [], permissions: [] });
      expect(decision).toHaveBeenCalledWith(true);
    });
  });
});
