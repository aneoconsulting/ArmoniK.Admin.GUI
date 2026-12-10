import { provideHttpClient } from '@angular/common/http';
import { ApplicationConfig, importProvidersFrom, inject, provideAppInitializer, provideZonelessChangeDetection } from '@angular/core';
import { BrowserAnimationsModule } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { GRPC_INTERCEPTORS, GrpcCoreModule } from '@ngx-grpc/core';
import { GrpcWebClientModule } from '@ngx-grpc/grpc-web-client';
import { CacheService } from '@services/cache.service';
import { DefaultConfigService } from '@services/default-config.service';
import { FiltersCacheService } from '@services/filters-cache.service';
import { IconsService } from '@services/icons.service';
import { NavigationService } from '@services/navigation.service';
import { StorageService } from '@services/storage.service';
import { ThemeService } from '@services/theme.service';
import { UserGrpcService } from '@services/user-grpc.service';
import { UserService } from '@services/user.service';
import { VersionsGrpcService } from '@services/versions-grpc.service';
import { VersionsService } from '@services/versions.service';
import { routes } from './app.routes';
import { provideArmonikDateAdapter } from './initialisation/date-adapter';
import { initializeApp } from './initialisation/startup';
import { GrpcHostInterceptor } from './interceptors/grpc.interceptor';

export const appConfig: ApplicationConfig = {
  providers: [
    DefaultConfigService,
    IconsService,
    UserGrpcService,
    UserService,
    VersionsGrpcService,
    VersionsService,
    StorageService,
    ThemeService,
    NavigationService,
    CacheService,
    FiltersCacheService,
    {
      provide: Window,
      useValue: globalThis
    },
    {
      provide: Storage,
      useValue: localStorage
    },
    {
      provide: GRPC_INTERCEPTORS,
      useClass: GrpcHostInterceptor,
    },
    provideAppInitializer(() => {
      inject(ThemeService);
      return initializeApp();
    }),
    provideArmonikDateAdapter(),
    provideZonelessChangeDetection(),
    provideRouter(routes),
    importProvidersFrom(BrowserAnimationsModule),
    provideHttpClient(),
    importProvidersFrom(GrpcCoreModule.forRoot()),
    importProvidersFrom(GrpcWebClientModule.forRoot({ settings: { host: '' } }))
  ]
};
