import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { GrpcMetadata, GrpcStatusEvent } from '@ngx-grpc/common';
import { StorageService } from '@services/storage.service';
import { UserGrpcService } from '@services/user-grpc.service';
import { UserService } from '@services/user.service';
import { VersionsGrpcService } from '@services/versions-grpc.service';
import { VersionsService } from '@services/versions.service';
import { NEVER, Observable, TimeoutError, of, throwError, timer } from 'rxjs';
import { initializeApp, isTransientError } from './startup';

const UNAVAILABLE = new GrpcStatusEvent(14, 'unavailable', new GrpcMetadata());
const PERMISSION_DENIED = new GrpcStatusEvent(7, 'denied', new GrpcMetadata());
// What grpc-web reports for the HTML error page of nginx and for a refused connection.
const UNKNOWN_CONTENT_TYPE = new GrpcStatusEvent(2, 'Unknown Content-type received.', new GrpcMetadata());
const NO_CONNECTION = new GrpcStatusEvent(2, 'Http response at 400 or 500 level, http status code: 0', new GrpcMetadata());

type Call<T> = { subscriptions: number, cancellations: number, observable: Observable<T> };

/**
 * A cold gRPC call that fails with the given errors on its first attempts, then answers.
 */
function flaky<T>(errors: unknown[], answer: T): Call<T> {
  const call: Call<T> = { subscriptions: 0, cancellations: 0, observable: new Observable<T>((subscriber) => {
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

/**
 * A cold gRPC call that answers after `delayMs` on every attempt, or never without it.
 */
function slow<T>(answer: T, delayMs?: number): Call<T> {
  const call: Call<T> = { subscriptions: 0, cancellations: 0, observable: new Observable<T>((subscriber) => {
    call.subscriptions++;
    let answered = false;
    const answering = delayMs === undefined ? undefined : timer(delayMs).subscribe(() => {
      answered = true;
      subscriber.next(answer);
      subscriber.complete();
    });
    return () => {
      answering?.unsubscribe();
      if (!answered) {
        call.cancellations++;
      }
    };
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
    let versionsCall: Call<unknown>;
    let userCall: Call<unknown>;

    beforeEach(() => {
      versionsService.setCoreVersion('9.9.9');
      versionsService.setAPIVersion('9.9.9');
      versionsCall = slow({});
      userCall = slow({});
      mockVersionsGrpcService.listVersions$.mockReturnValueOnce(versionsCall.observable);
      mockUserGrpcService.getUser$.mockReturnValueOnce(userCall.observable);
    });

    it('should not block the startup', () => {
      expect(run().completed()).toBe(true);
    });

    it('should cancel the first attempt after 5 s', () => {
      run();
      jest.advanceTimersByTime(4_999);
      expect(userCall.cancellations).toBe(0);
      jest.advanceTimersByTime(1);
      expect(userCall.cancellations).toBe(1);
      expect(versionsCall.cancellations).toBe(1);
    });

    it('should start a new attempt 1 s after the first one timed out', () => {
      run();
      jest.advanceTimersByTime(5_999);
      expect(userCall.subscriptions).toBe(1);
      jest.advanceTimersByTime(1);
      expect(userCall.subscriptions).toBe(2);
      expect(userService.state().status).toBe('loading');
    });

    it('should double the timeout of each attempt', () => {
      run();
      jest.advanceTimersByTime(6_000 + 9_999);
      expect(userCall.cancellations).toBe(1);
      jest.advanceTimersByTime(1);
      expect(userCall.cancellations).toBe(2);
    });

    it('should keep the user loading until every attempt timed out', () => {
      run();
      jest.advanceTimersByTime(81_999);
      expect(userService.state().status).toBe('loading');
      expect(userCall.subscriptions).toBe(4);
    });

    it('should mark the user unavailable after 4 attempts and 82 s', () => {
      run();
      jest.advanceTimersByTime(82_000);
      expect(userService.state().status).toBe('unavailable');
      expect(userCall.subscriptions).toBe(4);
      expect(userCall.cancellations).toBe(4);
    });

    it('should clear the versions once every attempt timed out', () => {
      run();
      jest.advanceTimersByTime(81_999);
      expect(versionsService.core()).toBe('9.9.9');
      jest.advanceTimersByTime(1);
      expect(versionsService.core()).toBeUndefined();
      expect(versionsService.api()).toBeUndefined();
    });
  });

  describe('when the control plane is slow but alive', () => {
    it('should connect the user once an attempt lasts long enough', () => {
      // Answers in 12 s: cut at 5 s, then at 10 s, then served by the third attempt (20 s), started at 18 s.
      const call = slow({ user }, 12_000);
      mockUserGrpcService.getUser$.mockReturnValueOnce(call.observable);
      run();
      jest.advanceTimersByTime(29_999);
      expect(userService.state().status).toBe('loading');
      jest.advanceTimersByTime(1);
      expect(userService.state()).toEqual({ status: 'connected', user });
      expect(call.subscriptions).toBe(3);
    });
  });

  describe('when the control plane is starting', () => {
    it.each([
      ['the HTML error page of the ingress', UNKNOWN_CONTENT_TYPE],
      ['a refused connection', NO_CONNECTION],
      ['UNAVAILABLE', UNAVAILABLE],
    ])('should connect the user once a retry succeeds after %s', (_, error) => {
      const call = flaky([error, error], { user });
      mockUserGrpcService.getUser$.mockReturnValueOnce(call.observable);
      run();
      expect(userService.state().status).toBe('loading');
      jest.advanceTimersByTime(999);
      expect(call.subscriptions).toBe(1);
      jest.advanceTimersByTime(1);
      expect(call.subscriptions).toBe(2);
      jest.advanceTimersByTime(2_000);
      expect(call.subscriptions).toBe(3);
      expect(userService.state()).toEqual({ status: 'connected', user });
    });

    it('should set the versions once a retry succeeds', () => {
      const call = flaky([UNKNOWN_CONTENT_TYPE], { core: '0.30.1', api: '3.28.1' });
      mockVersionsGrpcService.listVersions$.mockReturnValueOnce(call.observable);
      run();
      jest.advanceTimersByTime(1_000);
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
      jest.advanceTimersByTime(82_000);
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
      ['UNKNOWN from the HTML error page of the ingress', UNKNOWN_CONTENT_TYPE, true],
      ['UNKNOWN from a refused connection', NO_CONNECTION, true],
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
      jest.advanceTimersByTime(4_999);
      expect(startup.completed()).toBe(false);
      jest.advanceTimersByTime(1);
      expect(startup.completed()).toBe(true);
      expect(console.warn).toHaveBeenCalledWith('Server Config not received within 5000 ms. Using default configuration.');
    });
  });
});
