import { Body, Controller, ForbiddenException, Get, HttpCode, Injectable, Module, Param, Post } from '@nestjs/common';
import { limitsFor } from '../../common/plans';
import { PrismaService } from '../../prisma/prisma.service';
import { Throttle } from '@nestjs/throttler';
import { Provider } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsDateString, IsIn, IsNumber, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';
import { AuthUser, CurrentUser, MinRole } from '../../common/decorators';
import { AI_TASKS, AiService, AiTask } from './ai.service';
import { GrowthService } from './growth.service';
import { ProfileHealthService } from './profile-health';

const PROVIDERS = Object.values(Provider);

class MediaMetaDto {
  @IsIn(['IMAGE', 'VIDEO']) type: 'IMAGE' | 'VIDEO';
  @IsOptional() @IsNumber() width?: number;
  @IsOptional() @IsNumber() height?: number;
  @IsOptional() @IsNumber() duration?: number;
}

class ScoreDto {
  @IsString() @MaxLength(63206) content: string;
  @IsArray() @ArrayMaxSize(10) @IsIn(PROVIDERS, { each: true }) providers: Provider[];
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => MediaMetaDto) media?: MediaMetaDto[];
  @IsOptional() @IsString() @MaxLength(2000) link?: string;
  @IsOptional() @IsString() @MaxLength(100) title?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) tags?: string[];
  @IsOptional() @IsDateString() scheduledAt?: string;
}

class HashtagDto {
  @IsString() @MaxLength(63206) content: string;
  @IsArray() @ArrayMaxSize(10) @IsIn(PROVIDERS, { each: true }) providers: Provider[];
}

class AssistDto {
  @IsIn(AI_TASKS) task: AiTask;
  @IsOptional() @IsString() @MaxLength(63206) content?: string;
  @IsOptional() @IsString() @MaxLength(1000) topic?: string;
  @IsOptional() @IsString() @MaxLength(60) tone?: string;
  @IsOptional() @IsString() @MaxLength(200) audience?: string;
  @IsOptional() @IsString() @MaxLength(40) language?: string;
  @IsArray() @ArrayMaxSize(10) @IsIn(PROVIDERS, { each: true }) providers: Provider[];
}

class ReplyDto {
  @IsIn(PROVIDERS) platform: Provider;
  @IsIn(['comment', 'dm']) kind: 'comment' | 'dm';
  @IsString() @MaxLength(5000) message: string;
  @IsOptional() @IsString() @MaxLength(120) authorName?: string;
  @IsOptional() @IsString() @MaxLength(5000) context?: string;
  @IsOptional() @IsString() @MaxLength(300) brandVoice?: string;
}

class OptimizeProfileDto {
  @IsOptional() @IsString() @MaxLength(300) niche?: string;
  @IsOptional() @IsString() @MaxLength(100) location?: string;
  @IsOptional() @IsString() @MaxLength(200) audience?: string;
  @IsOptional() @IsString() @MaxLength(40) language?: string;
}

/** Monthly AI credit metering per plan (Starter 5, Creator 100, Business 500, Agency unlimited). */
@Injectable()
export class AiCredits {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Reserves one credit with a single conditional UPDATE (audit PG-10): the limit check and the increment
   * happen in the same statement, so concurrent requests can never push usage past the plan's allowance.
   */
  async consume(workspaceId: string) {
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    const limits = limitsFor(ws);
    const limit = limits.aiCreditsPerMonth;
    const month = new Date().toISOString().slice(0, 7);
    const rows = await this.prisma.$queryRaw<{ used: number }[]>`
      UPDATE "Workspace"
      SET "aiCreditsUsed" = CASE WHEN "aiCreditsMonth" = ${month} THEN "aiCreditsUsed" + 1 ELSE 1 END,
          "aiCreditsMonth" = ${month}
      WHERE id = ${workspaceId}
        AND (${limit}::int < 0 OR "aiCreditsMonth" IS DISTINCT FROM ${month} OR "aiCreditsUsed" < ${limit}::int)
      RETURNING "aiCreditsUsed" AS used`;
    if (!rows.length) {
      throw new ForbiddenException(
        `You've used all ${limit} AI credits in the ${limits.name} plan this month. Upgrade for more.`,
      );
    }
    return { used: rows[0].used, limit };
  }

  /** Gives a reserved credit back when the AI call failed, so users are not charged for errors. */
  async refund(workspaceId: string) {
    const month = new Date().toISOString().slice(0, 7);
    await this.prisma.workspace.updateMany({
      where: { id: workspaceId, aiCreditsMonth: month, aiCreditsUsed: { gt: 0 } },
      data: { aiCreditsUsed: { decrement: 1 } },
    });
  }

  /** Reserve → run → refund on failure. */
  async run<T extends object>(workspaceId: string, fn: () => Promise<T>) {
    const credits = await this.consume(workspaceId);
    try {
      return { ...(await fn()), credits };
    } catch (err) {
      await this.refund(workspaceId).catch(() => undefined);
      throw err;
    }
  }
}

/** Growth Assistant: content scoring, hashtag intelligence, format guide, insights and the optional AI helper. */
@Controller('growth')
class GrowthController {
  constructor(
    private readonly growth: GrowthService,
    private readonly ai: AiService,
    private readonly credits: AiCredits,
    private readonly health: ProfileHealthService,
  ) {}

  /** Profile Health & SEO: live score and checklist for each connected Facebook Page / Instagram account. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('profile-health')
  profileHealth(@CurrentUser() user: AuthUser) {
    return this.health.list(user.workspaceId);
  }

  /** AI bio / Name field / keywords / hashtags for one account. Uses one AI credit. */
  @MinRole('EDITOR')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('profile-health/:accountId/optimize')
  async optimizeProfile(@CurrentUser() user: AuthUser, @Param('accountId') accountId: string, @Body() dto: OptimizeProfileDto) {
    const ctx = await this.health.aiContext(user.workspaceId, accountId);
    if (!this.ai.enabled()) return this.ai.optimizeProfile({ ...ctx, ...dto });
    return this.credits.run(user.workspaceId, () => this.ai.optimizeProfile({ ...ctx, ...dto }));
  }

  @Get('status')
  status() {
    return { ai: this.ai.enabled() };
  }

  @HttpCode(200)
  @Post('score')
  score(@CurrentUser() user: AuthUser, @Body() dto: ScoreDto) {
    return this.growth.score(user.workspaceId, dto);
  }

  @HttpCode(200)
  @Post('hashtags')
  hashtags(@CurrentUser() user: AuthUser, @Body() dto: HashtagDto) {
    return this.growth.hashtags(user.workspaceId, dto.content, dto.providers);
  }

  @Get('insights')
  insights(@CurrentUser() user: AuthUser) {
    return this.growth.insights(user.workspaceId);
  }

  @Get('formats')
  formats() {
    return this.growth.formats();
  }

  @MinRole('EDITOR')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(200)
  @Post('assist')
  async assist(@CurrentUser() user: AuthUser, @Body() dto: AssistDto) {
    if (!this.ai.enabled()) return this.ai.run(dto); // throws "not configured" without using a credit
    return this.credits.run(user.workspaceId, () => this.ai.run(dto));
  }

  /** AI reply suggestions for an inbox comment or DM. */
  @MinRole('EDITOR')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(200)
  @Post('replies')
  async replies(@CurrentUser() user: AuthUser, @Body() dto: ReplyDto) {
    if (!this.ai.enabled()) return this.ai.suggestReplies(dto);
    return this.credits.run(user.workspaceId, () => this.ai.suggestReplies(dto));
  }
}

@Module({
  controllers: [GrowthController],
  providers: [GrowthService, AiService, AiCredits, ProfileHealthService],
})
export class GrowthModule {}
