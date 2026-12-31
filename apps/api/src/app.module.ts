import { GrowthModule } from './modules/growth/growth.module';
import { Controller, Get, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AdminAuditInterceptor } from './common/audit.service';
import { JwtModule } from '@nestjs/jwt';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Public } from './common/decorators';
import { JwtAuthGuard, RolesGuard } from './common/guards';
import { AllExceptionsFilter } from './common/http-exception.filter';
import { AnalyticsController } from './modules/analytics/analytics.controller';
import { DashboardController } from './modules/analytics/dashboard.controller';
import { AuthModule } from './modules/auth/auth.module';
import { BillingController } from './modules/billing/billing.controller';
import { CronController, CronJobs } from './modules/cron/cron.controller';
import { EmailModule } from './modules/email/email.service';
import { EmailMarketingModule } from './modules/email-marketing/email-marketing.controller';
import { EngagementModule } from './modules/engagement.module';
import { MediaModule } from './modules/media/media.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { PostsModule } from './modules/posts/posts.module';
import { SocialModule } from './modules/social/social.module';
import { UsersModule } from './modules/users/users.module';
import { WebhooksController } from './modules/webhooks/webhooks.controller';
import { WorkspacesModule } from './modules/workspaces/workspaces.module';
import { ComplianceController } from './modules/compliance/compliance.controller';
import { FeedbackModule } from './modules/feedback/feedback.controller';
import { ContactModule } from './modules/contact/contact.controller';
import { PublicController } from './modules/public/public.controller';
import { PrismaModule } from './prisma/prisma.module';
import { PrismaService } from './prisma/prisma.service';

@Public()
@Controller('health')
class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async health() {
    await this.prisma.$queryRaw`SELECT 1`;
    return { status: 'ok', time: new Date().toISOString() };
  }
}

@Module({
  imports: [
    JwtModule.register({ global: true }),
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }]),
    ScheduleModule.forRoot(),
    PrismaModule,
    EmailModule,
    NotificationsModule,
    SocialModule,
    AuthModule,
    UsersModule,
    WorkspacesModule,
    MediaModule,
    PostsModule,
    EngagementModule,
    GrowthModule,
    FeedbackModule,
    ContactModule,
    EmailMarketingModule,
  ],
  controllers: [
    HealthController,
    AnalyticsController,
    DashboardController,
    BillingController,
    WebhooksController,
    CronController,
    ComplianceController,
    PublicController,
  ],
  providers: [
    CronJobs,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: AdminAuditInterceptor },
  ],
})
export class AppModule {}
