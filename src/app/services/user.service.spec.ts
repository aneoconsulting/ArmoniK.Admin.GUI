import { TestBed } from '@angular/core/testing';
import { UserService } from './user.service';

describe('UserService', () => {
  let service: UserService;
  const user = { username: 'user', roles: ['role'], permissions: ['Sessions:list'] };

  beforeEach(() => {
    service = TestBed.configureTestingModule({
      providers: [UserService],
    }).inject(UserService);
  });

  it('should start loading, without user', () => {
    expect(service.state()).toEqual({ status: 'loading' });
    expect(service.user()).toBeUndefined();
  });

  it('should expose the connected user', () => {
    service.setUser(user);
    expect(service.state()).toEqual({ status: 'connected', user });
    expect(service.user()).toBe(user);
  });

  it('should have no user when unavailable', () => {
    service.setUnavailable();
    expect(service.state()).toEqual({ status: 'unavailable' });
    expect(service.user()).toBeUndefined();
  });

  describe('settled$', () => {
    it('should not emit while loading', () => {
      const next = jest.fn();
      service.settled$.subscribe(next);
      expect(next).not.toHaveBeenCalled();
    });

    it('should emit the settled state once, then complete', () => {
      const next = jest.fn();
      const complete = jest.fn();
      service.settled$.subscribe({ next, complete });
      service.setUser(user);
      service.setUnavailable();
      expect(next).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledWith({ status: 'connected', user });
      expect(complete).toHaveBeenCalled();
    });

    it('should emit right away for a late subscriber', () => {
      service.setUnavailable();
      const next = jest.fn();
      service.settled$.subscribe(next);
      expect(next).toHaveBeenCalledWith({ status: 'unavailable' });
    });
  });
});
