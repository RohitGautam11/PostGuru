import { Body, Controller, Get, HttpCode, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { adminEmails, assertPlatformAdmin } from '../../common/admin';
import { AuthUser, CurrentUser, Public } from '../../common/decorators';
import { claimFoundingSlot, foundingStatus } from '../../common/founding';
import { env } from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailService } from '../email/email.service';

export const CONTACT_INTERESTS = ['FOUNDING_TRIAL', 'SERVICES', 'DEMO', 'PARTNERSHIP', 'OTHER'] as const;
export const CONTACT_SERVICES = ['ONBOARDING', 'ACCOUNT_SETUP', 'CONTENT_CALENDAR', 'MIGRATION', 'TEAM_TRAINING', 'PRIORITY_SUPPORT'] as const;
export const CONTACT_STATUSES = ['NEW', 'CONTACTED', 'OFFER_GRANTED', 'CLOSED'] as const;

const INTEREST_LABEL: Record<(typeof CONTACT_INTERESTS)[number], string> = {
  FOUNDING_TRIAL: 'Founding-member free trial',
  SERVICES: 'Done-for-you services',
  DEMO: 'Product demo',
  PARTNERSHIP: 'Agency / partnership',
  OTHER: 'Something else',
};
const SERVICE_LABEL: Record<(typeof CONTACT_SERVICES)[number], string> = {
  ONBOARDING: '1:1 onboarding call',
  ACCOUNT_SETUP: 'Connect and set up my accounts',
  CONTENT_CALENDAR: 'First month content calendar',
  MIGRATION: 'Move from another tool',
  TEAM_TRAINING: 'Team training session',
  PRIORITY_SUPPORT: 'Priority support',
};

class ContactDto {
  @IsString() @MinLength(2) @MaxLength(120) name: string;
  @IsEmail() @MaxLength(200) email: string;
  @IsOptional() @IsString() @MaxLength(160) company?: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsIn(CONTACT_INTERESTS) interest: (typeof CONTACT_INTERESTS)[number];
  @IsOptional() @IsArray() @ArrayMaxSize(CONTACT_SERVICES.length) @IsIn(CONTACT_SERVICES, { each: true }) services?: (typeof CONTACT_SERVICES)[number][];
  @IsString() @MinLength(5) @MaxLength(5000) message: string;
  /** Agrees to share feedback (short calls / in-app feedback) during the founding period. */
  @IsOptional() @IsBoolean() feedbackOk?: boolean;
  /** Claim a founding-member slot (first FOUNDING_SLOTS emails). */
  @IsOptional() @IsBoolean() claimOffer?: boolean;
  /** Honeypot: hidden in the form, only bots fill it. */
  @IsOptional() @IsString() @MaxLength(200) website?: string;
}

class AdminContactDto {
  @IsOptional() @IsIn(CONTACT_STATUSES) status?: (typeof CONTACT_STATUSES)[number];
  @IsOptional() @IsString() @MaxLength(2000) adminNote?: string;
}

const clean = (v?: string) => (v && v.trim() ? v.trim() : null);

/** Public Contact page, the founding-member offer counter, and the admin view of both. */
@Controller()
export class ContactController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
  ) {}

  @Public()
  @Get('public/founding')
  founding() {
    return foundingStatus(this.prisma);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(200)
  @Post('contact')
  async submit(@Body() dto: ContactDto) {
    const status = await foundingStatus(this.prisma);
    // Bots that fill the hidden field get a normal-looking answer and nothing is stored.
    if (dto.website?.trim()) return { ok: true, founding: { claimed: false, slot: null, months: status.months, remaining: status.remaining } };

    const email = dto.email.trim().toLowerCase();
    const name = dto.name.trim();
    const wantsOffer = dto.claimOffer ?? dto.interest === 'FOUNDING_TRIAL';
    const claim = wantsOffer ? await claimFoundingSlot(this.prisma, { email, name, source: 'CONTACT' }) : null;
    const services = [...new Set(dto.services ?? [])];

    const saved = await this.prisma.contactRequest.create({
      data: {
        name,
        email,
        company: clean(dto.company),
        phone: clean(dto.phone),
        interest: dto.interest,
        services,
        message: dto.message.trim(),
        feedbackOk: !!dto.feedbackOk,
        foundingSlot: claim?.claimed ? claim.slot : null,
        status: claim?.claimed ? 'OFFER_GRANTED' : 'NEW',
      },
    });

    const { APP_NAME, WEB_URL } = env();
    const offerLine = claim?.claimed
      ? `Founding member #${claim.slot} of ${status.slots}: ${claim.months} months free${claim.trialEndsAt ? `, already applied to their workspace (until ${claim.trialEndsAt.toISOString().slice(0, 10)})` : ', applied when they sign up with this email'}.`
      : wantsOffer
        ? 'Asked for the founding offer, but all slots are taken.'
        : '';
    await Promise.all([
      ...adminEmails().map((to) =>
        this.email
          .send({
            to,
            subject: `[Contact] ${INTEREST_LABEL[dto.interest]}: ${name}`.slice(0, 150),
            heading: `New contact request from ${name}`,
            paragraphs: [dto.message.trim(), offerLine].filter(Boolean),
            stats: [
              { label: 'Email', value: email },
              ...(saved.company ? [{ label: 'Company', value: saved.company }] : []),
              ...(saved.phone ? [{ label: 'Phone', value: saved.phone }] : []),
              { label: 'Interested in', value: INTEREST_LABEL[dto.interest] },
              ...(services.length ? [{ label: 'Services', value: services.map((s) => SERVICE_LABEL[s]).join(', ') }] : []),
              { label: 'Happy to give feedback', value: dto.feedbackOk ? 'Yes' : 'No' },
            ],
            action: { label: 'Open admin console', url: `${WEB_URL}/admin` },
          })
          .catch(() => false),
      ),
      this.email
        .send({
          to: email,
          subject: claim?.claimed ? `You're founding member #${claim.slot} at ${APP_NAME}` : `We got your message: ${APP_NAME}`,
          heading: claim?.claimed ? `Welcome, founding member #${claim.slot}` : 'Thanks for reaching out',
          paragraphs: [
            `Hi ${name.split(' ')[0]}, thanks for contacting ${APP_NAME}. We reply within one working day.`,
            ...(claim?.claimed
              ? [
                  claim.trialEndsAt
                    ? `Your ${claim.months}-month free founding trial is now active on your workspace.`
                    : `Your ${claim.months}-month free founding trial is reserved for ${email}. Create your account with this email and it starts automatically.`,
                  'In return, we would love your honest feedback: use the Feedback button inside the app any time. It goes straight to the team building the product.',
                ]
              : wantsOffer
                ? ['All founding-member slots are taken, but every new account still gets the standard free trial, and we will still help you get set up.']
                : []),
          ],
          action: claim?.claimed && !claim.trialEndsAt ? { label: 'Create your account', url: `${WEB_URL}/signup?email=${encodeURIComponent(email)}` } : { label: `Open ${APP_NAME}`, url: WEB_URL },
        })
        .catch(() => false),
    ]);

    return {
      ok: true,
      id: saved.id,
      founding: {
        claimed: !!claim?.claimed,
        slot: claim?.claimed ? claim.slot : null,
        months: claim?.months ?? status.months,
        activated: !!claim?.trialEndsAt,
        remaining: Math.max(0, status.remaining - (claim?.claimed && !claim.existing ? 1 : 0)),
      },
    };
  }

  // ── Admin console ─────────────────────────────────────────────────────────
  @Get('admin/contacts')
  async list(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    assertPlatformAdmin(user);
    const [requests, founding, members] = await Promise.all([
      this.prisma.contactRequest.findMany({ where: status ? { status } : {}, orderBy: { createdAt: 'desc' }, take: 500 }),
      foundingStatus(this.prisma),
      this.prisma.foundingMember.findMany({ orderBy: { slot: 'asc' }, take: 500 }),
    ]);
    return { requests, founding, members };
  }

  @Patch('admin/contacts/:id')
  async update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: AdminContactDto) {
    assertPlatformAdmin(user);
    const found = await this.prisma.contactRequest.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw new NotFoundException('Contact request not found');
    return this.prisma.contactRequest.update({ where: { id }, data: dto });
  }
}

@Module({ controllers: [ContactController] })
export class ContactModule {}
