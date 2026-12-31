import { BadRequestException, Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { AuthUser, CurrentUser, MinRole } from '../../common/decorators';
import { PrismaService } from '../../prisma/prisma.service';
import { InboxDeliveryService } from './inbox-delivery.service';

const THREAD_ID = /^(dm|cm)_[A-Za-z0-9]+$/;

class BulkReplyDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @Matches(THREAD_ID, { each: true }) threadIds: string[];
  @IsString() @MinLength(1) @MaxLength(2000) text: string;
  /** Client-generated key; resubmitting the same key never sends to a thread twice. */
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{8,64}$/) requestKey?: string;
}

class BulkUpdateDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @Matches(THREAD_ID, { each: true }) threadIds: string[];
  @IsOptional() @IsBoolean() resolved?: boolean;
  @IsOptional() @IsBoolean() flagged?: boolean;
  @IsOptional() @IsBoolean() read?: boolean;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() assigneeId?: string | null;
}

/** Inbox actions across several threads and platforms, plus the platform capability matrix. */
@Controller('inbox')
export class InboxBulkController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: InboxDeliveryService,
  ) {}

  /** Which inbox actions each platform's API supports, and what the workspace's plan allows. */
  @Get('capabilities')
  capabilities(@CurrentUser() user: AuthUser) {
    return this.delivery.capabilities(user.workspaceId);
  }

  /** Workspace-wide delivery log (latest 100), optionally filtered by status. */
  @Get('deliveries')
  deliveries(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    const s = status && ['PENDING', 'SENT', 'FAILED', 'UNSUPPORTED'].includes(status.toUpperCase()) ? status.toUpperCase() : undefined;
    return this.delivery.recent(user.workspaceId, s);
  }

  /**
   * Sends the same reply / message to every selected thread, each through its own platform's API.
   * Returns one result per thread (SENT, FAILED or UNSUPPORTED with the reason).
   */
  @MinRole('EDITOR')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('bulk-reply')
  bulkReply(@CurrentUser() user: AuthUser, @Body() dto: BulkReplyDto) {
    return this.delivery.sendMany(user, dto.threadIds, dto.text.trim(), dto.requestKey);
  }

  /** Resolve / reopen, flag, mark read / unread or assign several threads at once. */
  @MinRole('EDITOR')
  @HttpCode(200)
  @Post('bulk-update')
  async bulkUpdate(@CurrentUser() user: AuthUser, @Body() dto: BulkUpdateDto) {
    if (dto.resolved === undefined && dto.flagged === undefined && dto.read === undefined && dto.assigneeId === undefined) {
      throw new BadRequestException('Nothing to update');
    }
    if (dto.assigneeId) {
      const member = await this.prisma.membership.findFirst({ where: { workspaceId: user.workspaceId, userId: dto.assigneeId } });
      if (!member) throw new BadRequestException('Assignee must be a member of this workspace');
    }
    const ids = (prefix: string) => dto.threadIds.filter((t) => t.startsWith(`${prefix}_`)).map((t) => t.slice(3));
    const common = {
      ...(dto.resolved !== undefined ? { resolvedAt: dto.resolved ? new Date() : null } : {}),
      ...(dto.assigneeId !== undefined ? { assigneeId: dto.assigneeId } : {}),
      ...(dto.flagged !== undefined ? { flagged: dto.flagged } : {}),
    };
    const [dms, comments] = await this.prisma.$transaction([
      this.prisma.conversation.updateMany({
        where: { id: { in: ids('dm') }, workspaceId: user.workspaceId },
        data: { ...common, ...(dto.read === true ? { unreadCount: 0 } : dto.read === false ? { unreadCount: 1 } : {}) },
      }),
      this.prisma.comment.updateMany({
        where: { id: { in: ids('cm') }, workspaceId: user.workspaceId },
        data: common,
      }),
    ]);
    if (dto.read !== undefined && ids('cm').length) {
      await this.prisma.comment.updateMany({
        where: { id: { in: ids('cm') }, workspaceId: user.workspaceId, ...(dto.read ? { status: 'NEW' } : { status: { in: ['REVIEWED'] } }) },
        data: { status: dto.read ? 'REVIEWED' : 'NEW' },
      });
    }
    return { updated: dms.count + comments.count };
  }
}
