import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { EmailCampaignStatus, EmailRecipientStatus, Prisma } from '@prisma/client';
import { env } from '../../config/env';
import { AuthUser } from '../../common/decorators';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { analyzeContactsCsv, CsvAnalysis, CsvError, isValidEmail, MAX_CSV_BYTES, normalizeEmail } from './csv';
import { renderCampaignEmail, templateVariables, unsubscribeUrl, variablesFor } from './render';

export const MAX_RECIPIENTS_PER_CAMPAIGN = 10_000;
const EDITABLE: EmailCampaignStatus[] = ['DRAFT', 'SCHEDULED'];

export interface CampaignInput {
  name: string;
  subject: string;
  body: string;
  fromName?: string | null;
  replyTo?: string | null;
  useRowContent?: boolean;
}

/** Contacts, suppression list, templates and campaign lifecycle for the Email Marketing module. */
@Injectable()
export class EmailMarketingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
  ) {}

  // ─── Provider status ───────────────────────────────────────────────────────
  async status(workspaceId: string) {
    const e = env();
    const dayStart = startOfUtcDay();
    const sentToday = await this.prisma.emailCampaignRecipient.count({ where: { workspaceId, sentAt: { gte: dayStart } } });
    return {
      configured: this.email.enabled,
      provider: this.email.enabled ? 'smtp' : null,
      from: this.senderAddress(),
      dailyLimit: e.EMAIL_DAILY_LIMIT,
      sentToday,
      ratePerMinute: e.EMAIL_RATE_PER_MINUTE,
      deliveryTracking: Boolean(e.EMAIL_WEBHOOK_SECRET),
      companyAddressSet: Boolean(e.COMPANY_ADDRESS),
      maxRecipients: MAX_RECIPIENTS_PER_CAMPAIGN,
    };
  }

  senderAddress() {
    const e = env();
    return e.MARKETING_EMAIL_FROM ?? e.EMAIL_FROM ?? `${e.APP_NAME} <no-reply@${new URL(e.WEB_URL).hostname}>`;
  }

  // ─── CSV ───────────────────────────────────────────────────────────────────
  /** Validates a CSV without saving anything: valid rows, invalid rows, duplicates and suppressed addresses. */
  async analyze(workspaceId: string, file?: Express.Multer.File) {
    const analysis = this.parse(file);
    const suppressed = await this.suppressedSet(workspaceId, analysis.rows.map((r) => r.email));
    const existing = await this.prisma.emailContact.findMany({
      where: { workspaceId, email: { in: analysis.rows.map((r) => r.email) } },
      select: { email: true },
    });
    const existingSet = new Set(existing.map((c) => c.email));
    return {
      columns: analysis.columns,
      totalRows: analysis.totalRows,
      valid: analysis.rows.length,
      invalid: analysis.invalid,
      duplicates: analysis.duplicates,
      suppressed: analysis.rows.filter((r) => suppressed.has(r.email)).map((r) => ({ line: r.line, email: r.email, reason: 'On the suppression list (unsubscribed or bounced)' })),
      noConsent: analysis.rows.filter((r) => r.consent === false).map((r) => ({ line: r.line, email: r.email, reason: 'Consent column says no' })),
      alreadyContacts: analysis.rows.filter((r) => existingSet.has(r.email)).length,
      hasSubjectColumn: analysis.columns.includes('subject'),
      hasMessageColumn: analysis.columns.includes('message'),
      preview: analysis.rows.slice(0, 20).map((r) => ({ line: r.line, email: r.email, name: r.name, subject: r.subject, message: r.message?.slice(0, 300) ?? null, fields: r.fields })),
    };
  }

  private parse(file?: Express.Multer.File): CsvAnalysis {
    if (!file?.buffer?.length) throw new BadRequestException('Choose a CSV file to upload');
    if (file.size > MAX_CSV_BYTES) throw new BadRequestException('The CSV is larger than 5 MB');
    const name = (file.originalname ?? '').toLowerCase();
    if (!name.endsWith('.csv') && !/csv|text\/plain|excel/.test(file.mimetype ?? '')) throw new BadRequestException('Upload a .csv file');
    const text = file.buffer.toString('utf8');
    if (text.includes('\u0000')) throw new BadRequestException('This does not look like a text CSV file');
    try {
      return analyzeContactsCsv(text);
    } catch (err) {
      if (err instanceof CsvError) throw new BadRequestException(err.message);
      throw err;
    }
  }

  // ─── Contacts ──────────────────────────────────────────────────────────────
  /**
   * Imports CSV rows as contacts. The importer must confirm they have permission to email these people;
   * rows whose consent column says "no" are skipped. Existing contacts are updated, never duplicated.
   */
  async importContacts(user: AuthUser, file: Express.Multer.File | undefined, consentConfirmed: boolean) {
    if (!consentConfirmed) throw new BadRequestException('Confirm that everyone on this list agreed to receive your emails');
    const analysis = this.parse(file);
    const rows = analysis.rows.filter((r) => r.consent !== false);
    const { created, updated } = await this.upsertContacts(user.workspaceId, rows, `csv:${(file!.originalname ?? 'upload').slice(0, 100)}`);
    return {
      created,
      updated,
      skippedNoConsent: analysis.rows.length - rows.length,
      invalid: analysis.invalid,
      duplicates: analysis.duplicates,
    };
  }

  private async upsertContacts(workspaceId: string, rows: CsvAnalysis['rows'], source: string) {
    const emails = rows.map((r) => r.email);
    const existing = await this.prisma.emailContact.findMany({ where: { workspaceId, email: { in: emails } }, select: { id: true, email: true } });
    const known = new Map(existing.map((c) => [c.email, c.id]));
    const now = new Date();
    const fresh = rows.filter((r) => !known.has(r.email));
    if (fresh.length) {
      await this.prisma.emailContact.createMany({
        skipDuplicates: true,
        data: fresh.map((r) => ({
          workspaceId,
          email: r.email,
          name: r.name,
          fields: Object.keys(r.fields).length ? (r.fields as Prisma.InputJsonValue) : undefined,
          consent: true,
          consentSource: source,
          consentAt: now,
        })),
      });
    }
    const updates = rows.filter((r) => known.has(r.email) && (r.name || Object.keys(r.fields).length));
    for (let i = 0; i < updates.length; i += 200) {
      await this.prisma.$transaction(
        updates.slice(i, i + 200).map((r) =>
          this.prisma.emailContact.update({
            where: { id: known.get(r.email)! },
            data: { ...(r.name ? { name: r.name } : {}), ...(Object.keys(r.fields).length ? { fields: r.fields as Prisma.InputJsonValue } : {}) },
          }),
        ),
      );
    }
    const ids = await this.prisma.emailContact.findMany({ where: { workspaceId, email: { in: emails } }, select: { id: true, email: true } });
    return { created: fresh.length, updated: updates.length, ids: new Map(ids.map((c) => [c.email, c.id])) };
  }

  async listContacts(workspaceId: string, q: { search?: string; cursor?: string; limit?: number }) {
    const take = Math.min(Math.max(q.limit ?? 50, 1), 200);
    const where: Prisma.EmailContactWhereInput = {
      workspaceId,
      ...(q.search?.trim()
        ? { OR: [{ email: { contains: q.search.trim(), mode: 'insensitive' } }, { name: { contains: q.search.trim(), mode: 'insensitive' } }] }
        : {}),
    };
    const [items, total, suppressed] = await Promise.all([
      this.prisma.emailContact.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: take + 1,
        ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      }),
      this.prisma.emailContact.count({ where }),
      this.prisma.emailSuppression.findMany({ where: { workspaceId }, select: { email: true } }),
    ]);
    const blocked = new Set(suppressed.map((s) => s.email));
    const page = items.slice(0, take);
    return {
      items: page.map((c) => ({ ...c, suppressed: blocked.has(c.email) || Boolean(c.unsubscribedAt) })),
      total,
      nextCursor: items.length > take ? page[page.length - 1].id : null,
    };
  }

  async deleteContact(workspaceId: string, id: string) {
    const { count } = await this.prisma.emailContact.deleteMany({ where: { id, workspaceId } });
    if (!count) throw new NotFoundException('Contact not found');
    return { ok: true };
  }

  // ─── Suppression list ──────────────────────────────────────────────────────
  listSuppressions(workspaceId: string) {
    return this.prisma.emailSuppression.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, take: 1000 });
  }

  async suppress(workspaceId: string, email: string, reason: string, detail?: string) {
    const address = normalizeEmail(email);
    if (!isValidEmail(address)) throw new BadRequestException('Enter a valid email address');
    const row = await this.prisma.emailSuppression.upsert({
      where: { workspaceId_email: { workspaceId, email: address } },
      create: { workspaceId, email: address, reason, detail: detail ?? null },
      update: {},
    });
    if (reason === 'unsubscribe') {
      await this.prisma.emailContact.updateMany({ where: { workspaceId, email: address, unsubscribedAt: null }, data: { unsubscribedAt: new Date() } });
    }
    // Anything still waiting to be sent to this address is skipped.
    await this.prisma.emailCampaignRecipient.updateMany({
      where: { workspaceId, email: address, status: 'QUEUED' },
      data: { status: 'SKIPPED', error: `Suppressed (${reason})` },
    });
    return row;
  }

  async unsuppress(workspaceId: string, id: string) {
    const row = await this.prisma.emailSuppression.findFirst({ where: { id, workspaceId } });
    if (!row) throw new NotFoundException('Not on the suppression list');
    if (row.reason === 'unsubscribe' || row.reason === 'complaint') {
      throw new ConflictException('People who unsubscribed or reported spam can only be re-added if they subscribe again themselves.');
    }
    await this.prisma.emailSuppression.delete({ where: { id } });
    return { ok: true };
  }

  private async suppressedSet(workspaceId: string, emails: string[]) {
    if (!emails.length) return new Set<string>();
    const [sup, unsub] = await Promise.all([
      this.prisma.emailSuppression.findMany({ where: { workspaceId, email: { in: emails } }, select: { email: true } }),
      this.prisma.emailContact.findMany({ where: { workspaceId, email: { in: emails }, unsubscribedAt: { not: null } }, select: { email: true } }),
    ]);
    return new Set([...sup, ...unsub].map((r) => r.email));
  }

  // ─── Templates ─────────────────────────────────────────────────────────────
  listTemplates(workspaceId: string) {
    return this.prisma.emailTemplate.findMany({ where: { workspaceId }, orderBy: { updatedAt: 'desc' } });
  }

  createTemplate(user: AuthUser, dto: { name: string; subject: string; body: string }) {
    return this.prisma.emailTemplate.create({ data: { workspaceId: user.workspaceId, createdById: user.id, ...dto } });
  }

  async updateTemplate(workspaceId: string, id: string, dto: { name: string; subject: string; body: string }) {
    const { count } = await this.prisma.emailTemplate.updateMany({ where: { id, workspaceId }, data: dto });
    if (!count) throw new NotFoundException('Template not found');
    return this.prisma.emailTemplate.findUniqueOrThrow({ where: { id } });
  }

  async deleteTemplate(workspaceId: string, id: string) {
    const { count } = await this.prisma.emailTemplate.deleteMany({ where: { id, workspaceId } });
    if (!count) throw new NotFoundException('Template not found');
    return { ok: true };
  }

  // ─── Campaigns ─────────────────────────────────────────────────────────────
  async listCampaigns(workspaceId: string) {
    const campaigns = await this.prisma.emailCampaign.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, take: 100 });
    const stats = await this.statsFor(campaigns.map((c) => c.id));
    return campaigns.map((c) => ({ ...c, stats: stats.get(c.id) ?? emptyStats() }));
  }

  async getCampaign(workspaceId: string, id: string) {
    const campaign = await this.prisma.emailCampaign.findFirst({ where: { id, workspaceId } });
    if (!campaign) throw new NotFoundException('Campaign not found');
    const stats = (await this.statsFor([id])).get(id) ?? emptyStats();
    const events = await this.prisma.emailEvent.findMany({
      where: { campaignId: id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { recipient: { select: { email: true } } },
    });
    return { ...campaign, stats, events, variables: templateVariables(campaign.subject, campaign.body) };
  }

  async listRecipients(workspaceId: string, campaignId: string, q: { status?: string; cursor?: string; search?: string }) {
    await this.findCampaign(workspaceId, campaignId);
    const status = q.status && (Object.values(EmailRecipientStatus) as string[]).includes(q.status.toUpperCase()) ? (q.status.toUpperCase() as EmailRecipientStatus) : undefined;
    const items = await this.prisma.emailCampaignRecipient.findMany({
      where: { campaignId, ...(status ? { status } : {}), ...(q.search?.trim() ? { email: { contains: q.search.trim().toLowerCase() } } : {}) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 101,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: { id: true, email: true, name: true, status: true, attempts: true, error: true, sentAt: true, deliveredAt: true, bouncedAt: true, updatedAt: true },
    });
    return { items: items.slice(0, 100), nextCursor: items.length > 100 ? items[99].id : null };
  }

  async createCampaign(user: AuthUser, dto: CampaignInput & { audience: 'all' | 'csv' | 'selected'; contactIds?: string[]; idempotencyKey?: string }) {
    if (dto.idempotencyKey) {
      const prev = await this.prisma.emailCampaign.findUnique({ where: { workspaceId_idempotencyKey: { workspaceId: user.workspaceId, idempotencyKey: dto.idempotencyKey } } });
      if (prev) return this.getCampaign(user.workspaceId, prev.id);
    }
    this.validateContent(dto);
    let campaign;
    try {
      campaign = await this.prisma.emailCampaign.create({
        data: {
          workspaceId: user.workspaceId,
          createdById: user.id,
          name: dto.name.trim(),
          subject: dto.subject,
          body: dto.body,
          fromName: dto.fromName?.trim() || null,
          replyTo: dto.replyTo?.trim() || null,
          useRowContent: Boolean(dto.useRowContent),
          idempotencyKey: dto.idempotencyKey ?? null,
        },
      });
    } catch (err) {
      if (dto.idempotencyKey && err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const prev = await this.prisma.emailCampaign.findUnique({ where: { workspaceId_idempotencyKey: { workspaceId: user.workspaceId, idempotencyKey: dto.idempotencyKey } } });
        if (prev) return this.getCampaign(user.workspaceId, prev.id);
      }
      throw err;
    }
    if (dto.audience === 'all' || dto.audience === 'selected') {
      await this.addContactRecipients(user.workspaceId, campaign.id, dto.audience === 'selected' ? dto.contactIds ?? [] : null);
    }
    return this.getCampaign(user.workspaceId, campaign.id);
  }

  async updateCampaign(workspaceId: string, id: string, dto: CampaignInput) {
    const campaign = await this.findCampaign(workspaceId, id);
    if (!EDITABLE.includes(campaign.status)) throw new ConflictException('Only draft or scheduled campaigns can be edited');
    this.validateContent(dto);
    const { count } = await this.prisma.emailCampaign.updateMany({
      where: { id, workspaceId, status: { in: EDITABLE } },
      data: {
        name: dto.name.trim(),
        subject: dto.subject,
        body: dto.body,
        fromName: dto.fromName?.trim() || null,
        replyTo: dto.replyTo?.trim() || null,
        useRowContent: Boolean(dto.useRowContent),
      },
    });
    if (!count) throw new ConflictException('The campaign started sending and can no longer be edited');
    return this.getCampaign(workspaceId, id);
  }

  /** Adds CSV rows as recipients (with their own columns for personalization) and saves them as contacts. */
  async addCsvRecipients(user: AuthUser, id: string, file: Express.Multer.File | undefined, consentConfirmed: boolean) {
    const campaign = await this.findCampaign(user.workspaceId, id);
    if (campaign.status !== 'DRAFT') throw new ConflictException('Recipients can only be added to a draft campaign');
    if (!consentConfirmed) throw new BadRequestException('Confirm that everyone on this list agreed to receive your emails');
    const analysis = this.parse(file);
    const rows = analysis.rows.filter((r) => r.consent !== false);
    const current = await this.prisma.emailCampaignRecipient.count({ where: { campaignId: id } });
    if (current + rows.length > MAX_RECIPIENTS_PER_CAMPAIGN) {
      throw new BadRequestException(`A campaign can have at most ${MAX_RECIPIENTS_PER_CAMPAIGN.toLocaleString()} recipients`);
    }
    const contacts = await this.upsertContacts(user.workspaceId, rows, `campaign:${campaign.name.slice(0, 80)}`);
    const suppressed = await this.suppressedSet(user.workspaceId, rows.map((r) => r.email));
    const created = await this.prisma.emailCampaignRecipient.createMany({
      skipDuplicates: true, // the same address is only ever emailed once per campaign
      data: rows.map((r) => ({
        campaignId: id,
        workspaceId: user.workspaceId,
        contactId: contacts.ids.get(r.email) ?? null,
        email: r.email,
        name: r.name,
        data: { subject: r.subject, message: r.message, fields: r.fields } as Prisma.InputJsonValue,
        status: suppressed.has(r.email) ? 'SKIPPED' : 'QUEUED',
        error: suppressed.has(r.email) ? 'On the suppression list' : null,
      })),
    });
    return {
      added: created.count,
      alreadyInCampaign: rows.length - created.count,
      suppressed: rows.filter((r) => suppressed.has(r.email)).length,
      skippedNoConsent: analysis.rows.length - rows.length,
      invalid: analysis.invalid,
      duplicates: analysis.duplicates,
      campaign: await this.getCampaign(user.workspaceId, id),
    };
  }

  private async addContactRecipients(workspaceId: string, campaignId: string, contactIds: string[] | null) {
    const suppressed = await this.prisma.emailSuppression.findMany({ where: { workspaceId }, select: { email: true } });
    const contacts = await this.prisma.emailContact.findMany({
      where: {
        workspaceId,
        consent: true,
        unsubscribedAt: null,
        email: { notIn: suppressed.map((s) => s.email) },
        ...(contactIds ? { id: { in: contactIds } } : {}),
      },
      take: MAX_RECIPIENTS_PER_CAMPAIGN,
    });
    if (!contacts.length) return 0;
    const { count } = await this.prisma.emailCampaignRecipient.createMany({
      skipDuplicates: true,
      data: contacts.map((c) => ({
        campaignId,
        workspaceId,
        contactId: c.id,
        email: c.email,
        name: c.name,
        data: { fields: (c.fields ?? {}) as Record<string, string> } as Prisma.InputJsonValue,
      })),
    });
    return count;
  }

  /** Rendered subject / HTML / text for one recipient (or a sample), exactly as it will be sent. */
  async preview(workspaceId: string, id: string, recipientId?: string) {
    const campaign = await this.findCampaign(workspaceId, id);
    const recipient = recipientId
      ? await this.prisma.emailCampaignRecipient.findFirst({ where: { id: recipientId, campaignId: id } })
      : await this.prisma.emailCampaignRecipient.findFirst({ where: { campaignId: id }, orderBy: { createdAt: 'asc' } });
    const sample = recipient ?? { email: 'sample@example.com', name: 'Sample Recipient', data: { fields: {} } };
    return { recipient: recipient ? { id: recipient.id, email: recipient.email, name: recipient.name } : null, ...this.render(workspaceId, campaign, sample) };
  }

  render(
    workspaceId: string,
    campaign: { subject: string; body: string; useRowContent: boolean; fromName: string | null },
    recipient: { email: string; name: string | null; data: Prisma.JsonValue | null },
  ) {
    const data = (recipient.data ?? {}) as { subject?: string | null; message?: string | null; fields?: Record<string, string> };
    const link = unsubscribeUrl(workspaceId, recipient.email);
    const vars = variablesFor({ email: recipient.email, name: recipient.name, fields: data.fields }, link);
    const subject = campaign.useRowContent && data.subject?.trim() ? data.subject : campaign.subject;
    const body = campaign.useRowContent && data.message?.trim() ? data.message : campaign.body;
    return renderCampaignEmail({ subject, body, vars, unsubscribeUrl: link, senderName: campaign.fromName || this.senderAddress().replace(/\s*<.*>$/, '') });
  }

  /** Sends one test email to the signed-in user (never to arbitrary addresses). */
  async sendTest(user: AuthUser, id: string) {
    this.assertProvider();
    const campaign = await this.findCampaign(user.workspaceId, id);
    const sample = await this.prisma.emailCampaignRecipient.findFirst({ where: { campaignId: id }, orderBy: { createdAt: 'asc' } });
    const rendered = this.render(user.workspaceId, campaign, { email: user.email, name: sample?.name ?? user.name, data: sample?.data ?? null });
    try {
      await this.email.sendRaw({
        from: this.fromHeader(campaign.fromName),
        to: user.email,
        replyTo: campaign.replyTo ?? undefined,
        subject: `[Test] ${rendered.subject}`,
        text: rendered.text,
        html: rendered.html,
      });
    } catch (err) {
      throw new ServiceUnavailableException(`The email provider refused the test email: ${(err as Error).message}`);
    }
    return { ok: true, to: user.email };
  }

  fromHeader(fromName: string | null) {
    const sender = this.senderAddress();
    if (!fromName) return sender;
    const address = /<([^>]+)>/.exec(sender)?.[1] ?? sender;
    return `"${fromName.replace(/["\r\n]/g, '')}" <${address}>`;
  }

  /** Starts sending now, or schedules the campaign. Requires a configured provider and at least one recipient. */
  async send(user: AuthUser, id: string, scheduledAt?: string) {
    this.assertProvider();
    const campaign = await this.findCampaign(user.workspaceId, id);
    if (!EDITABLE.includes(campaign.status)) throw new ConflictException(`This campaign is ${campaign.status.toLowerCase()} and cannot be sent again. Use Retry for failed recipients.`);
    const queued = await this.prisma.emailCampaignRecipient.count({ where: { campaignId: id, status: 'QUEUED' } });
    if (!queued) throw new BadRequestException('Add at least one recipient who can receive email (not unsubscribed or suppressed)');
    let when = new Date();
    if (scheduledAt) {
      when = new Date(scheduledAt);
      if (Number.isNaN(when.getTime()) || when.getTime() < Date.now() - 60_000) throw new BadRequestException('Pick a time in the future');
    }
    const { count } = await this.prisma.emailCampaign.updateMany({
      where: { id, workspaceId: user.workspaceId, status: { in: EDITABLE } },
      data: { status: 'SCHEDULED', scheduledAt: when, lastError: null },
    });
    if (!count) throw new ConflictException('The campaign was already started');
    await this.prisma.emailEvent.create({ data: { campaignId: id, type: scheduledAt ? 'scheduled' : 'queued', detail: `${queued} recipients, ${when.toISOString()}` } });
    return this.getCampaign(user.workspaceId, id);
  }

  /** Stops a scheduled or sending campaign: recipients not yet sent are cancelled. */
  async cancel(workspaceId: string, id: string) {
    await this.findCampaign(workspaceId, id);
    const { count } = await this.prisma.emailCampaign.updateMany({
      where: { id, workspaceId, status: { in: ['SCHEDULED', 'SENDING', 'DRAFT'] } },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
    });
    if (!count) throw new ConflictException('Only draft, scheduled or sending campaigns can be cancelled');
    const cancelled = await this.prisma.emailCampaignRecipient.updateMany({ where: { campaignId: id, status: 'QUEUED' }, data: { status: 'CANCELLED' } });
    await this.prisma.emailEvent.create({ data: { campaignId: id, type: 'cancelled', detail: `${cancelled.count} recipients not sent` } });
    return this.getCampaign(workspaceId, id);
  }

  /** Re-queues failed (and cancelled) recipients and resumes the campaign. Bounced and suppressed addresses are never retried. */
  async retry(workspaceId: string, id: string) {
    this.assertProvider();
    const campaign = await this.findCampaign(workspaceId, id);
    if (!['SENT', 'FAILED', 'CANCELLED', 'SENDING'].includes(campaign.status)) throw new ConflictException('Nothing to retry yet');
    const blocked = await this.prisma.emailSuppression.findMany({ where: { workspaceId }, select: { email: true } });
    const requeued = await this.prisma.emailCampaignRecipient.updateMany({
      where: { campaignId: id, status: { in: ['FAILED', 'CANCELLED'] }, email: { notIn: blocked.map((b) => b.email) } },
      data: { status: 'QUEUED', attempts: 0, error: null, nextAttemptAt: null, lockedAt: null },
    });
    if (!requeued.count) throw new BadRequestException('There are no failed recipients to retry');
    await this.prisma.emailCampaign.update({ where: { id }, data: { status: 'SCHEDULED', scheduledAt: new Date(), completedAt: null, cancelledAt: null, lastError: null } });
    await this.prisma.emailEvent.create({ data: { campaignId: id, type: 'retry', detail: `${requeued.count} recipients re-queued` } });
    return this.getCampaign(workspaceId, id);
  }

  async deleteCampaign(workspaceId: string, id: string) {
    const campaign = await this.findCampaign(workspaceId, id);
    if (campaign.status === 'SENDING' || campaign.status === 'SCHEDULED') throw new ConflictException('Cancel the campaign before deleting it');
    await this.prisma.emailCampaign.delete({ where: { id } });
    return { ok: true };
  }

  async removeRecipient(workspaceId: string, campaignId: string, recipientId: string) {
    const campaign = await this.findCampaign(workspaceId, campaignId);
    if (campaign.status !== 'DRAFT') throw new ConflictException('Recipients can only be removed from a draft');
    const { count } = await this.prisma.emailCampaignRecipient.deleteMany({ where: { id: recipientId, campaignId } });
    if (!count) throw new NotFoundException('Recipient not found');
    return { ok: true };
  }

  // ───────────────────────────────────────────────────────────────────────────

  private assertProvider() {
    if (!this.email.enabled) {
      throw new ServiceUnavailableException('No email delivery provider is configured. Set SMTP_HOST, SMTP_USER, SMTP_PASS and MARKETING_EMAIL_FROM on the API.');
    }
  }

  private validateContent(dto: CampaignInput) {
    if (!dto.name?.trim()) throw new BadRequestException('Give the campaign a name');
    if (!dto.useRowContent && (!dto.subject?.trim() || !dto.body?.trim())) throw new BadRequestException('Write a subject and a message');
    if (dto.replyTo && !isValidEmail(normalizeEmail(dto.replyTo))) throw new BadRequestException('Reply-to must be a valid email address');
  }

  async findCampaign(workspaceId: string, id: string) {
    const campaign = await this.prisma.emailCampaign.findFirst({ where: { id, workspaceId } });
    if (!campaign) throw new NotFoundException('Campaign not found');
    return campaign;
  }

  private async statsFor(ids: string[]) {
    if (!ids.length) return new Map<string, ReturnType<typeof emptyStats>>();
    const rows = await this.prisma.emailCampaignRecipient.groupBy({ by: ['campaignId', 'status'], where: { campaignId: { in: ids } }, _count: { _all: true } });
    const out = new Map<string, ReturnType<typeof emptyStats>>();
    for (const r of rows) {
      const s = out.get(r.campaignId) ?? emptyStats();
      s[r.status.toLowerCase() as keyof ReturnType<typeof emptyStats>] = r._count._all;
      s.total += r._count._all;
      out.set(r.campaignId, s);
    }
    return out;
  }
}

export function emptyStats() {
  return { total: 0, queued: 0, sending: 0, sent: 0, delivered: 0, bounced: 0, failed: 0, skipped: 0, cancelled: 0 };
}

export function startOfUtcDay(d = new Date()) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
