import { HttpClient } from '@angular/common/http';
import { inject } from '@angular/core';
import { GrpcStatusEvent } from '@ngx-grpc/common';
import { StorageService } from '@services/storage.service';
import { UserGrpcService } from '@services/user-grpc.service';
import { UserService } from '@services/user.service';
import { VersionsGrpcService } from '@services/versions-grpc.service';
import { VersionsService } from '@services/versions.service';
import { EMPTY, MonoTypeOperatorFunction, Observable, TimeoutError, catchError, defer, retry, tap, throwError, timeout, timer } from 'rxjs';
import { ExportedDefaultConfig } from '../types/config';

/**
 * The ingress lets a gRPC call hang for days, so each attempt must end on our side.
 * The timeout doubles with each attempt, so that a control plane slower than the first one is still served.
 */
const CONTROL_PLANE_TIMEOUT_MS = 5_000;

/**
 * A control plane that is starting or rolling out answers late or fails for a while.
 * Retrying keeps the GUI from staying degraded until a reload once it answers.
 * When it never answers, the user stays `loading` (and `/profile` waits) for 5 + 10 + 20 + 40 s of timeouts
 * plus 1 + 2 + 4 s of delays: 82 s.
 */
const CONTROL_PLANE_RETRIES = 3;
const CONTROL_PLANE_RETRY_DELAY_MS = 1_000;

const GRPC_UNKNOWN = 2;
const GRPC_DEADLINE_EXCEEDED = 4;
const GRPC_UNAVAILABLE = 14;

/**
 * Only failures that a later attempt can fix are retried: a denied permission stays denied.
 * UNKNOWN is retried because grpc-web reports every transport failure with it: the HTML error page nginx
 * returns while the control plane is down (whatever its status), a refused connection, a network error.
 */
export function isTransientError(error: unknown): boolean {
  return error instanceof TimeoutError
    || (error instanceof GrpcStatusEvent && [GRPC_UNKNOWN, GRPC_DEADLINE_EXCEEDED, GRPC_UNAVAILABLE].includes(error.statusCode));
}

function controlPlaneCall<T>(): MonoTypeOperatorFunction<T> {
  return (source$) => {
    let attempt = 0;
    return defer(() => source$.pipe(timeout({ first: CONTROL_PLANE_TIMEOUT_MS * 2 ** attempt++ }))).pipe(
      retry({
        count: CONTROL_PLANE_RETRIES,
        delay: (error, retryCount) => isTransientError(error)
          ? timer(CONTROL_PLANE_RETRY_DELAY_MS * 2 ** (retryCount - 1))
          : throwError(() => error),
      }),
    );
  };
}

/**
 * The server configuration is a static file served by the ingress itself, and it is the only startup data
 * pages need before they render. This bounds how long the GUI can stay blank if it is slow.
 */
const SERVER_CONFIG_TIMEOUT_MS = 5_000;

/**
 * Starts the control-plane requests without waiting for them.
 * The GUI then renders in a degraded mode (no versions, no profile) until they answer, or for good if they fail.
 */
function fetchControlPlaneInfo(): void {
  const versionsGrpcService = inject(VersionsGrpcService);
  const versionsService = inject(VersionsService);
  const userGrpcService = inject(UserGrpcService);
  const userService = inject(UserService);

  versionsGrpcService.listVersions$().pipe(
    controlPlaneCall(),
  ).subscribe({
    next: (data) => {
      versionsService.setCoreVersion(data.core);
      versionsService.setAPIVersion(data.api);
    },
    error: (err) => {
      console.error(err);
      versionsService.setCoreVersion(null);
      versionsService.setAPIVersion(null);
    },
  });

  userGrpcService.getUser$().pipe(
    controlPlaneCall(),
  ).subscribe({
    next: (data) => {
      if (data.user) {
        userService.setUser(data.user);
      } else {
        console.error(new Error('No user'));
        userService.setUnavailable();
      }
    },
    error: (err) => {
      console.error(err);
      userService.setUnavailable();
    },
  });
}

/**
 * Imports the server configuration into the storage. Completes in every case, falling back to the defaults.
 */
function loadServerConfig$(): Observable<Partial<ExportedDefaultConfig>> {
  const httpClient = inject(HttpClient);
  const storageService = inject(StorageService);

  return httpClient.get<Partial<ExportedDefaultConfig>>('/static/gui_configuration').pipe(
    timeout({ first: SERVER_CONFIG_TIMEOUT_MS }),
    tap((data) => {
      if (data && Object.keys(data).length !== 0) {
        storageService.importData(data, false, false);
      }
    }),
    catchError((e) => {
      if (e instanceof TimeoutError) {
        console.warn(`Server Config not received within ${SERVER_CONFIG_TIMEOUT_MS} ms. Using default configuration.`);
      } else {
        console.warn('Server Config not found or invalid. Using default configuration.');
        console.error(e);
      }
      return EMPTY;
    }),
  );
}

/**
 * App initializer: only the server configuration blocks the startup.
 */
export function initializeApp(): Observable<unknown> {
  fetchControlPlaneInfo();
  return loadServerConfig$();
}
