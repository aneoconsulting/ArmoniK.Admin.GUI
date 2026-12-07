import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { StorageService } from '@services/storage.service';
import { UserGrpcService } from '@services/user-grpc.service';
import { UserService } from '@services/user.service';
import { VersionsGrpcService } from '@services/versions-grpc.service';
import { VersionsService } from '@services/versions.service';
import { NEVER, Observable, of, throwError } from 'rxjs';
import { CONTROL_PLANE_TIMEOUT_MS, SERVER_CONFIG_TIMEOUT_MS, initializeApp } from './startup';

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
    beforeEach(() => {
      mockVersionsGrpcService.listVersions$.mockReturnValueOnce(NEVER);
      mockUserGrpcService.getUser$.mockReturnValueOnce(NEVER);
    });

    it('should not block the startup', () => {
      expect(run().completed()).toBe(true);
    });

    it('should keep the user loading until the timeout', () => {
      run();
      jest.advanceTimersByTime(CONTROL_PLANE_TIMEOUT_MS - 1);
      expect(userService.state().status).toBe('loading');
    });

    it('should mark the user unavailable after the timeout', () => {
      run();
      jest.advanceTimersByTime(CONTROL_PLANE_TIMEOUT_MS);
      expect(userService.state().status).toBe('unavailable');
    });

    it('should leave the versions unknown after the timeout', () => {
      run();
      jest.advanceTimersByTime(CONTROL_PLANE_TIMEOUT_MS);
      expect(versionsService.core()).toBeUndefined();
      expect(versionsService.api()).toBeUndefined();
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

    it('should mark the user unavailable on error', () => {
      mockUserGrpcService.getUser$.mockReturnValueOnce(throwError(() => new Error('denied')));
      run();
      expect(userService.state().status).toBe('unavailable');
    });

    it('should leave the versions unknown on error', () => {
      mockVersionsGrpcService.listVersions$.mockReturnValueOnce(throwError(() => new Error('denied')));
      run();
      expect(versionsService.core()).toBeUndefined();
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
