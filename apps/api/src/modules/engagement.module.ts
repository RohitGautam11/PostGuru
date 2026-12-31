import { Module } from '@nestjs/common';
import { CommentsController } from './comments/comments.controller';
import { InboxBulkController } from './inbox/inbox-bulk.controller';
import { InboxDeliveryService } from './inbox/inbox-delivery.service';
import { InboxController } from './inbox/inbox.controller';
import { ThreadsController } from './inbox/threads.controller';

/** Unified inbox (DMs + comment threads), comment moderation and the inbox delivery service. */
@Module({
  controllers: [InboxBulkController, ThreadsController, InboxController, CommentsController],
  providers: [InboxDeliveryService],
  exports: [InboxDeliveryService],
})
export class EngagementModule {}
