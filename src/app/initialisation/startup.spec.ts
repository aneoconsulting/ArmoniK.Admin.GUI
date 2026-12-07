import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { GrpcMetadata, GrpcStatusEvent } from '@ngx-grpc/common';
import { StorageService } from '@services/storage.service';
import { UserGrpcService } from '@services/user-grpc.service';
import { UserService } from '@services/user.service';
import { VersionsGrpcService } from '@services/versions-grpc.service';
import { VersionsService } from '@services/versions.service';
import { NEVER, Observable, TimeoutError, of, throwError } from 'rxjs';
import {
  CONTROL_PLANE_MAX_WAIT_MS,
  CONTROL_PLANE_RETRIES,
  CONTROL_PLANE_RETRY_DELAY_MS,
  CONTROL_PLANE_TIMEOUT_MS,
  SERVER_CONFIG_TIMEOUT_MS,
  initializeApp,
  isTransientError,
} from './startup';

const UNAVAILABLE = new GrpcStatusEvent(14, 'unavailable', new GrpcMetadata());
const PERMISSION_DENIED = new GrpcStatusEvent(7, 'denied', new GrpcMetadata());

/**
 * A cold gRPC call that fails with the given errors on its first subscriptions, then answers.
 * `subscriptions` counts the attempts.
 */
function flaky<T>(errors: unknown[], answer: T) {
  const call = { subscriptions: 0, observable: new Observable<T>((subscriber) => {
    const error = errors[call.subscriptions++];
    if (error === undefined) {
      subscriber.next(answer);
      subscriber.complete();
    } else {
      subscriber.error(error);
    }
  }) };
  return call;
}

describe('initializeApp', () => {
  let userService: UserService;
  let versionsService: VersionsService;

  const mockVersionsGrpcService = {
    listVersions$: jest.fn((): Observable<unknown> => of({ core: '0.30.1', api: '3.28.1' })),
  };
  const user = { username: 'user', roles: [], permissions: [] };
  const mockUserGrpcService = {
    getUser$: jest.fn((): Observable<unknown> => of({ user })),
  };
  const serverConfig = { version: '1.0.0' };
  const mockHttpClient = {
    get: jest.fn((): Observable<unknown> => of(serverConfig)),
  };
  const mockStorageService = {
    importData: jest.fn(),
  };

  /**
   * Runs the initializer and reports whether its observable completed, as Angular waits for that to bootstrap.
   */
  function run(): { completed: () => boolean } {
    let completed = false;
    TestBed.runInInjectionContext(() => initializeApp()).subscribe({ complete: () => completed = true });
    return { completed: () => completed };
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    TestBed.configureTestingModule({
      providers: [
        UserService,
        VersionsService,
        { provide: VersionsGrpcService, useValue: mockVersionsGrpcService },
        { provide: UserGrpcService, useValue: mockUserGrpcService },
        { provide: HttpClient, useValue: mockHttpClient },
        { provide: StorageService, useValue: mockStorageService },
      ],
    });
    userService = TestBed.inject(UserService);
    versionsService = TestBed.inject(VersionsService);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  describe('when the control plane never answers', () => {
    const versionsTeardown = jest.fn();
    const userTeardown = jest.fn();

    beforeEach(() => {
      versionsService.setCoreVersion('9.9.9');
      versionsService.setAPIVersion('9.9.9');
      mockVersionsGrpcService.listVersions$.mockReturnValueOnce(new Observable(() => versionsTeardown));
      mockUserGrpcService.getUser$.mockReturnValueOnce(new Observable(() => userTeardown));
    });

    it('should not block the startup', () => {
      expect(run().completed()).toBe(true);
    });

    it('should cancel each call at its timeout', () => {
      run();
      jest.advanceTimersByTime(CONTROL_PLANE_TIMEOUT_MS - 1);
      expect(versionsTeardown).not.toHaveBeenCalled();
      expect(userTeardown).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(versionsTeardown).toHaveBeenCalledTimes(1);
      expect(userTeardown).toHaveBeenCalledTimes(1);
    });

    it('should retry a timed out call', () => {
      run();
      jest.advanceTimersByTime(CONTROL_PLANE_TIMEOUT_MS + CONTROL_PLANE_RETRY_DELAY_MS);
      expect(mockUserGrpcService.getUser$).toHaveBeenCalledTimes(1);
      expect(userTeardown).toHaveBeenCalledTimes(1);
      expect(userService.state().status).toBe('loading');
    });

    it('should keep the user loading until every attempt timed out', () => {
      run();
      jest.advanceTimersByTime(CONTROL_PLANE_MAX_WAIT_MS - 1);
      expect(userService.state().status).toBe('loading');
      expect(userTeardown).toHaveBeenCalledTimes(CONTROL_PLANE_RETRIES);
    });

    it('should mark the user unavailable once every attempt timed out', () => {
      run();
      jest.advanceTimersByTime(CONTROL_PLANE_MAX_WAIT_MS);
      expect(userService.state().status).toBe('unavailable');
      expect(userTeardown).toHaveBeenCalledTimes(CONTROL_PLANE_RETRIES + 1);
    });

    it('should clear the versions once every attempt timed out', () => {
      run();
      jest.advanceTimersByTime(CONTROL_PLANE_MAX_WAIT_MS - 1);
      expect(versionsService.core()).toBe('9.9.9');
      jest.advanceTimersByTime(1);
      expect(versionsService.core()).toBeUndefined();
      expect(versionsService.api()).toBeUndefined();
    });
  });

  describe('when the control plane is slow to start', () => {
    it('should connect the user once a retry succeeds', () => {
      const call = flaky([UNAVAILABLE, UNAVAILABLE], { user });
      mockUserGrpcService.getUser$.mockReturnValueOnce(call.observable);
      run();
      expect(userService.state().status).toBe('loading');
      jest.advanceTimersByTime(CONTROL_PLANE_RETRY_DELAY_MS);
      expect(call.subscriptions).toBe(2);
      jest.advanceTimersByTime(2 * CONTROL_PLANE_RETRY_DELAY_MS);
      expect(call.subscriptions).toBe(3);
      expect(userService.state()).toEqual({ status: 'connected', user });
    });

    it('should set the versions once a retry succeeds', () => {
      const call = flaky([UNAVAILABLE], { core: '0.30.1', api: '3.28.1' });
      mockVersionsGrpcService.listVersions$.mockReturnValueOnce(call.observable);
      run();
      jest.advanceTimersByTime(CONTROL_PLANE_RETRY_DELAY_MS);
      expect(versionsService.core()).toBe('0.30.1');
    });
  });

  describe('when the control plane answers', () => {
    it('should set the versions', () => {
      run();
      expect(versionsService.core()).toBe('0.30.1');
      expect(versionsService.api()).toBe('3.28.1');
    });

    it('should set the user', () => {
      run();
      expect(userService.state()).toEqual({ status: 'connected', user });
    });

    it('should mark the user unavailable when the response has none', () => {
      mockUserGrpcService.getUser$.mockReturnValueOnce(of({}));
      run();
      expect(userService.state().status).toBe('unavailable');
    });

    it('should mark the user unavailable on a permanent error, without retrying', () => {
      const call = flaky([PERMISSION_DENIED], { user });
      mockUserGrpcService.getUser$.mockReturnValueOnce(call.observable);
      run();
      expect(userService.state().status).toBe('unavailable');
      jest.advanceTimersByTime(CONTROL_PLANE_MAX_WAIT_MS);
      expect(call.subscriptions).toBe(1);
    });

    it('should clear the versions on a permanent error', () => {
      versionsService.setCoreVersion('9.9.9');
      mockVersionsGrpcService.listVersions$.mockReturnValueOnce(throwError(() => PERMISSION_DENIED));
      run();
      expect(versionsService.core()).toBeUndefined();
    });
  });

  describe('isTransientError', () => {
    it.each([
      ['a timeout', new TimeoutError(), true],
      ['UNAVAILABLE', UNAVAILABLE, true],
      ['DEADLINE_EXCEEDED', new GrpcStatusEvent(4, 'deadline', new GrpcMetadata()), true],
      ['PERMISSION_DENIED', PERMISSION_DENIED, false],
      ['UNAUTHENTICATED', new GrpcStatusEvent(16, 'unauthenticated', new GrpcMetadata()), false],
      ['any other error', new Error('boom'), false],
    ])('should tell whether %s is transient', (_, error, expected) => {
      expect(isTransientError(error)).toBe(expected);
    });
  });

  describe('server configuration', () => {
    it('should import it without overriding the user settings', () => {
      expect(run().completed()).toBe(true);
      expect(mockStorageService.importData).toHaveBeenCalledWith(serverConfig, false, false);
    });

    it('should not import an empty configuration', () => {
      mockHttpClient.get.mockReturnValueOnce(of({}));
      expect(run().completed()).toBe(true);
      expect(mockStorageService.importData).not.toHaveBeenCalled();
    });

    it('should complete when it is missing', () => {
      mockHttpClient.get.mockReturnValueOnce(throwError(() => new Error('404')));
      expect(run().completed()).toBe(true);
    });

    it('should complete when it cannot be imported', () => {
      mockStorageService.importData.mockImplementationOnce(() => {
        throw new Error('No data found for the current version');
      });
      expect(run().completed()).toBe(true);
    });

    it('should block the startup at most until its timeout', () => {
      mockHttpClient.get.mockReturnValueOnce(NEVER);
      const startup = run();
      jest.advanceTimersByTime(SERVER_CONFIG_TIMEOUT_MS - 1);
      expect(startup.completed()).toBe(false);
      jest.advanceTimersByTime(1);
      expect(startup.completed()).toBe(true);
    });
  });
});
