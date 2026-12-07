import { HttpClient } from '@angular/common/http';
import { inject } from '@angular/core';
import { GrpcStatusEvent } from '@ngx-grpc/common';
import { StorageService } from '@services/storage.service';
import { UserGrpcService } from '@services/user-grpc.service';
import { UserService } from '@services/user.service';
import { VersionsGrpcService } from '@services/versions-grpc.service';
import { VersionsService } from '@services/versions.service';
import { EMPTY, MonoTypeOperatorFunction, Observable, TimeoutError, catchError, retry, tap, throwError, timeout, timer } from 'rxjs';
import { ExportedDefaultConfig } from '../types/config';

/**
 * The ingress lets a gRPC call hang for days, so each attempt must end on our side.
 */
export const CONTROL_PLANE_TIMEOUT_MS = 10_000;

/**
 * A control plane that is starting or rolling out answers late or with UNAVAILABLE for a while.
 * Retrying keeps the GUI from staying degraded until a reload once it answers.
 */
export const CONTROL_PLANE_RETRIES = 3;
export const CONTROL_PLANE_RETRY_DELAY_MS = 1_000;

/**
 * How long the user can stay `loading` (and `/profile` wait) when the control plane never answers:
 * every attempt times out, with a doubling delay between them.
 */
export const CONTROL_PLANE_MAX_WAIT_MS = (CONTROL_PLANE_RETRIES + 1) * CONTROL_PLANE_TIMEOUT_MS
  + CONTROL_PLANE_RETRY_DELAY_MS * (2 ** CONTROL_PLANE_RETRIES - 1);

const GRPC_DEADLINE_EXCEEDED = 4;
const GRPC_UNAVAILABLE = 14;

/**
 * Only failures that a later attempt can fix are retried: a denied permission stays denied.
 */
export function isTransientError(error: unknown): boolean {
  return error instanceof TimeoutError
    || (error instanceof GrpcStatusEvent && (error.statusCode === GRPC_UNAVAILABLE || error.statusCode === GRPC_DEADLINE_EXCEEDED));
}

function controlPlaneCall<T>(): MonoTypeOperatorFunction<T> {
  return (source$) => source$.pipe(
    timeout({ first: CONTROL_PLANE_TIMEOUT_MS }),
    retry({
      count: CONTROL_PLANE_RETRIES,
      delay: (error, attempt) => isTransientError(error)
        ? timer(CONTROL_PLANE_RETRY_DELAY_MS * 2 ** (attempt - 1))
        : throwError(() => error),
    }),
  );
}

/**
 * The server configuration is a static file served by the ingress itself, and it is the only startup data
 * pages need before they render. This bounds how long the GUI can stay blank if it is slow.
 */
export const SERVER_CONFIG_TIMEOUT_MS = 5_000;

/**
 * Starts the control-plane requests without waiting for them.
 * The GUI then renders in a degraded mode (no versions, no profile) until they answer, or for good if they fail.
 */
export function fetchControlPlaneInfo(): void {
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
export function loadServerConfig$(): Observable<Partial<ExportedDefaultConfig>> {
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
      console.warn('Server Config not found or invalid. Using default configuration.');
      console.error(e);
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
