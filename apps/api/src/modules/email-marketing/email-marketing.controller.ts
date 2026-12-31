import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Module,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { Request, Response } from 'express';
import { env } from '../../config/env';
import { safeEqual } from '../../common/crypto';
import { AuthUser, CurrentUser, MinRole, Public } from '../../common/decorators';
import { PrismaService } from '../../prisma/prisma.service';
import { MAX_CSV_BYTES, normalizeEmail, SAMPLE_CSV } from './csv';
import { EmailMarketingService } from './email-marketing.service';
import { EmailSenderService } from './email-sender.service';
import { verifyUnsubscribeToken } from './render';

const csvUpload = () => FileInterceptor('file', { limits: { fileSize: MAX_CSV_BYTES, files: 1 } });
const toBool = ({ value }: { value: unknown }) => value === true || value === 'true' || value === '1' || value === 'on';

class ContentDto {
  @IsString() @MinLength(1) @MaxLength(150) name: string;
  @IsString() @MaxLength(250) subject: string;
  @IsString() @MaxLength(100_000) body: string;
  @IsOptional() @IsString() @MaxLength(100) fromName?: string;
  @IsOptional() @IsEmail() @MaxLength(254) replyTo?: string;
  @IsOptional() @IsBoolean() useRowContent?: boolean;
}

class CreateCampaignDto extends ContentDto {
  /** all = every consenting contact; selected = contactIds; csv = recipients are added from a CSV afterwards. */
  @IsIn(['all', 'csv', 'selected']) audience: 'all' | 'csv' | 'selected';
  @IsOptional() @IsArray() @ArrayMaxSize(10_000) @IsString({ each: true }) contactIds?: string[];
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{8,64}$/) idempotencyKey?: string;
}

class SendDto {
  /** Omit to send immediately. */
  @IsOptional() @IsDateString() scheduledAt?: string;
}

class ConsentDto {
  @Transform(toBool) @IsBoolean() consentConfirmed: boolean;
}

class TemplateDto {
  @IsString() @MinLength(1) @MaxLength(120) name: string;
  @IsString() @MaxLength(250) subject: string;
  @IsString() @MaxLength(100_000) body: string;
}

class SuppressDto {
  @IsEmail() @MaxLength(254) email: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

@Controller('email')
export class EmailMarketingController {
  constructor(
    private readonly marketing: EmailMarketingService,
    private readonly sender: EmailSenderService,
  ) {}

  @Get('status')
  status(@CurrentUser() user: AuthUser) {
    return this.marketing.status(user.workspaceId);
  }

  /** Sample CSV template with the supported columns. */
  @Public()
  @Get('sample.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="postguru-email-contacts-sample.csv"')
  sample() {
    return SAMPLE_CSV;
  }

  // ─── CSV & contacts ────────────────────────────────────────────────────────
  @MinRole('EDITOR')
  @HttpCode(200)
  @Post('csv/preview')
  @UseInterceptors(csvUpload())
  preview(@CurrentUser() user: AuthUser, @UploadedFile() file: Express.Multer.File) {
    return this.marketing.analyze(user.workspaceId, file);
  }

  @MinRole('EDITOR')
  @Post('contacts/import')
  @UseInterceptors(csvUpload())
  importContacts(@CurrentUser() user: AuthUser, @UploadedFile() file: Express.Multer.File, @Body() dto: ConsentDto) {
    return this.marketing.importContacts(user, file, dto.consentConfirmed);
  }

  @Get('contacts')
  contacts(@CurrentUser() user: AuthUser, @Query('search') search?: string, @Query('cursor') cursor?: string) {
    return this.marketing.listContacts(user.workspaceId, { search, cursor });
  }

  @MinRole('EDITOR')
  @Delete('contacts/:id')
  deleteContact(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.marketing.deleteContact(user.workspaceId, id);
  }

  // ─── Suppression list ──────────────────────────────────────────────────────
  @Get('suppressions')
  suppressions(@CurrentUser() user: AuthUser) {
    return this.marketing.listSuppressions(user.workspaceId);
  }

  @MinRole('EDITOR')
  @Post('suppressions')
  suppress(@CurrentUser() user: AuthUser, @Body() dto: SuppressDto) {
    return this.marketing.suppress(user.workspaceId, dto.email, 'manual', dto.note);
  }

  @MinRole('ADMIN')
  @Delete('suppressions/:id')
  unsuppress(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.marketing.unsuppress(user.workspaceId, id);
  }

  // ─── Templates ─────────────────────────────────────────────────────────────
  @Get('templates')
  templates(@CurrentUser() user: AuthUser) {
    return this.marketing.listTemplates(user.workspaceId);
  }

  @MinRole('EDITOR')
  @Post('templates')
  createTemplate(@CurrentUser() user: AuthUser, @Body() dto: TemplateDto) {
    return this.marketing.createTemplate(user, dto);
  }

  @MinRole('EDITOR')
  @Put('templates/:id')
  updateTemplate(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: TemplateDto) {
    return this.marketing.updateTemplate(user.workspaceId, id, dto);
  }

  @MinRole('EDITOR')
  @Delete('templates/:id')
  deleteTemplate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.marketing.deleteTemplate(user.workspaceId, id);
  }

  // ─── Campaigns ─────────────────────────────────────────────────────────────
  @Get('campaigns')
  campaigns(@CurrentUser() user: AuthUser) {
    return this.marketing.listCampaigns(user.workspaceId);
  }

  @MinRole('EDITOR')
  @Post('campaigns')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateCampaignDto) {
    return this.marketing.createCampaign(user, dto);
  }

  @Get('campaigns/:id')
  campaign(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.marketing.getCampaign(user.workspaceId, id);
  }

  @MinRole('EDITOR')
  @Put('campaigns/:id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ContentDto) {
    return this.marketing.updateCampaign(user.workspaceId, id, dto);
  }

  @MinRole('EDITOR')
  @Delete('campaigns/:id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.marketing.deleteCampaign(user.workspaceId, id);
  }

  @Get('campaigns/:id/recipients')
  recipients(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('status') status?: string, @Query('cursor') cursor?: string, @Query('search') search?: string) {
    return this.marketing.listRecipients(user.workspaceId, id, { status, cursor, search });
  }

  @MinRole('EDITOR')
  @Post('campaigns/:id/recipients/csv')
  @UseInterceptors(csvUpload())
  addCsv(@CurrentUser() user: AuthUser, @Param('id') id: string, @UploadedFile() file: Express.Multer.File, @Body() dto: ConsentDto) {
    return this.marketing.addCsvRecipients(user, id, file, dto.consentConfirmed);
  }

  @MinRole('EDITOR')
  @Delete('campaigns/:id/recipients/:recipientId')
  removeRecipient(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('recipientId') recipientId: string) {
    return this.marketing.removeRecipient(user.workspaceId, id, recipientId);
  }

  @HttpCode(200)
  @Post('campaigns/:id/preview')
  previewEmail(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body('recipientId') recipientId?: string) {
    return this.marketing.preview(user.workspaceId, id, typeof recipientId === 'string' ? recipientId : undefined);
  }

  @MinRole('EDITOR')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(200)
  @Post('campaigns/:id/test')
  test(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.marketing.sendTest(user, id);
  }

  /** Send now (the first batch goes out within this request; the scheduler continues) or schedule. */
  @MinRole('EDITOR')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('campaigns/:id/send')
  async send(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: SendDto) {
    const campaign = await this.marketing.send(user, id, dto.scheduledAt);
    if (!dto.scheduledAt) {
      await this.sender.processDue({ budgetMs: 15_000, batchSize: 25 });
      return this.marketing.getCampaign(user.workspaceId, id);
    }
    return campaign;
  }

  @MinRole('EDITOR')
  @HttpCode(200)
  @Post('campaigns/:id/cancel')
  cancel(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.marketing.cancel(user.workspaceId, id);
  }

  @MinRole('EDITOR')
  @HttpCode(200)
  @Post('campaigns/:id/retry')
  retry(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.marketing.retry(user.workspaceId, id);
  }
}

/** Public endpoints reached from emails and from the email provider. */
@Public()
@SkipThrottle()
@Controller('email')
export class EmailPublicController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly marketing: EmailMarketingService,
  ) {}

  /** Unsubscribe page linked from every campaign email. A GET never changes anything (link scanners). */
  @Get('unsubscribe')
  unsubscribePage(@Query('t') token: string, @Res() res: Response) {
    const parsed = verifyUnsubscribeToken(token);
    if (!parsed) return page(res, 400, 'Link not valid', 'This unsubscribe link is not valid. Reply to the email and ask to be removed.');
    const action = `/api/email/unsubscribe?t=${encodeURIComponent(token)}`;
    return page(
      res,
      200,
      'Unsubscribe',
      `Stop receiving these emails at <strong>${escapeHtml(maskEmail(parsed.email))}</strong>?`,
      `<form method="post" action="${escapeHtml(action)}"><button type="submit">Unsubscribe</button></form>`,
    );
  }

  /** Confirms the unsubscribe; also the RFC 8058 one-click target (List-Unsubscribe-Post). */
  @Post('unsubscribe')
  @HttpCode(200)
  async unsubscribe(@Query('t') token: string, @Res() res: Response) {
    const parsed = verifyUnsubscribeToken(token);
    if (!parsed) return page(res, 400, 'Link not valid', 'This unsubscribe link is not valid.');
    const ws = await this.prisma.workspace.findUnique({ where: { id: parsed.workspaceId }, select: { id: true } });
    if (ws) await this.marketing.suppress(parsed.workspaceId, parsed.email, 'unsubscribe', 'Unsubscribe link');
    return page(res, 200, 'You are unsubscribed', 'You will not receive these emails any more.');
  }

  /**
   * Delivery events from the email provider (delivered / bounced / complaint), authenticated with
   * EMAIL_WEBHOOK_SECRET as ?token=. Accepts SendGrid, Postmark, Resend and a simple generic format.
   */
  @Post('webhook')
  @HttpCode(200)
  async webhook(@Query('token') token: string | undefined, @Req() req: Request) {
    const secret = env().EMAIL_WEBHOOK_SECRET;
    if (!secret || !token || !safeEqual(token, secret)) throw new UnauthorizedException('Invalid webhook token');
    const events = normalizeEvents(req.body);
    let applied = 0;
    for (const e of events) {
      const recipient = e.messageId
        ? await this.prisma.emailCampaignRecipient.findFirst({ where: { messageId: e.messageId.replace(/^<|>$/g, '') } })
        : e.email
          ? await this.prisma.emailCampaignRecipient.findFirst({
              where: { email: normalizeEmail(e.email), status: { in: ['SENT', 'DELIVERED'] }, sentAt: { gte: new Date(Date.now() - 30 * 86_400_000) } },
              orderBy: { sentAt: 'desc' },
            })
          : null;
      if (!recipient) continue;
      if (e.type === 'delivered') {
        await this.prisma.emailCampaignRecipient.updateMany({ where: { id: recipient.id, status: 'SENT' }, data: { status: 'DELIVERED', deliveredAt: new Date() } });
      } else {
        await this.prisma.emailCampaignRecipient.update({ where: { id: recipient.id }, data: { status: 'BOUNCED', bouncedAt: new Date(), error: e.detail ?? e.type } });
        await this.marketing.suppress(recipient.workspaceId, recipient.email, e.type === 'complaint' ? 'complaint' : 'bounce', e.detail);
      }
      await this.prisma.emailEvent.create({ data: { campaignId: recipient.campaignId, recipientId: recipient.id, type: e.type, detail: e.detail ?? null } });
      applied++;
    }
    return { received: events.length, applied };
  }
}

type NormalizedEvent = { type: 'delivered' | 'bounced' | 'complaint'; email?: string; messageId?: string; detail?: string };

/** Maps provider webhook payloads onto delivered / bounced / complaint events. */
export function normalizeEvents(body: unknown): NormalizedEvent[] {
  const out: NormalizedEvent[] = [];
  const push = (type: string, email?: unknown, messageId?: unknown, detail?: unknown) => {
    const t = type.toLowerCase();
    const kind = /deliver/.test(t) ? 'delivered' : /complain|spam/.test(t) ? 'complaint' : /bounce|dropped|failed|reject/.test(t) ? 'bounced' : null;
    if (!kind) return;
    out.push({
      type: kind,
      email: typeof email === 'string' ? email : undefined,
      messageId: typeof messageId === 'string' ? messageId : undefined,
      detail: typeof detail === 'string' ? detail.slice(0, 300) : undefined,
    });
  };
  const list = Array.isArray(body) ? body : (body as { events?: unknown[] })?.events ?? [body];
  for (const raw of list as Record<string, any>[]) {
    if (!raw || typeof raw !== 'object') continue;
    if (raw.event) push(raw.event, raw.email, raw['smtp-id'] ?? raw.sg_message_id, raw.reason); // SendGrid
    else if (raw.RecordType) push(raw.RecordType, raw.Email ?? raw.Recipient, raw.MessageID, raw.Description); // Postmark
    else if (typeof raw.type === 'string' && raw.data) push(raw.type, Array.isArray(raw.data.to) ? raw.data.to[0] : raw.data.to, raw.data.message_id, raw.data.bounce?.message); // Resend
    else if (typeof raw.type === 'string') push(raw.type, raw.email, raw.messageId, raw.detail); // generic
  }
  return out;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const maskEmail = (email: string) => email.replace(/^(.)(.*)(@.*)$/, (_m, a: string, b: string, c: string) => `${a}${'•'.repeat(Math.min(b.length, 6))}${c}`);

function page(res: Response, status: number, title: string, message: string, extra = '') {
  res
    .status(status)
    .setHeader('Content-Type', 'text/html; charset=utf-8')
    .setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'")
    .setHeader('Cache-Control', 'no-store')
    .send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>
<style>body{margin:0;background:#F4F6F8;font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center}
main{background:#fff;border-radius:16px;padding:36px;max-width:420px;box-shadow:0 2px 16px rgba(15,23,42,.07);text-align:center}
h1{font-size:20px;color:#0F172A;margin:0 0 12px}p{color:#475569;font-size:15px;line-height:1.6}
button{background:#2563EB;color:#fff;border:0;border-radius:12px;padding:12px 22px;font-size:15px;font-weight:600;cursor:pointer}</style></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${message}</p>${extra}</main></body></html>`);
}

@Module({
  controllers: [EmailMarketingController, EmailPublicController],
  providers: [EmailMarketingService, EmailSenderService],
  exports: [EmailSenderService, EmailMarketingService],
})
export class EmailMarketingModule {}

