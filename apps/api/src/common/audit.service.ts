import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { Observable, tap } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from './decorators';

export interface AuditEntry {
  workspaceId?: string | null;
  actor?: Pick<AuthUser, 'id' | 'email'> | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  outcome?: 'SUCCESS' | 'FAILURE';
  detail?: Record<string, unknown>;
  ip?: string | null;
}

/**
 * Audit trail for privileged and destructive actions (audit PG-08 / PG-16). Records who did what to which
 * record and whether it succeeded. Only identifiers and non-sensitive metadata are stored, never content,
 * tokens or passwords. Writing the audit row never breaks the action itself; failures are logged as errors.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry) {
    try {
      await this.prisma.auditLog.create({
        data: {
          workspaceId: entry.workspaceId ?? null,
          actorId: entry.actor?.id ?? null,
          actorEmail: entry.actor?.email ?? null,
          action: entry.action,
          targetType: entry.targetType,
          targetId: entry.targetId ?? null,
          outcome: entry.outcome ?? 'SUCCESS',
          detail: (entry.detail ?? undefined) as Prisma.InputJsonValue | undefined,
          ip: entry.ip ?? null,
        },
      });
    } catch (err) {
      this.logger.error(`Audit write failed for ${entry.action} ${entry.targetType}/${entry.targetId}: ${(err as Error).message}`);
    }
  }
}

/** Requests that are always audited besides DELETEs and admin mutations: account deletion and campaign sends. */
const AUDITED_POSTS = [/^\/api\/users\/me\/delete$/, /^\/api\/email\/campaigns\/[^/]+\/(send|cancel|retry)$/, /^\/api\/inbox\/bulk-reply$/];

/**
 * Records privileged and destructive requests (audit PG-08 / PG-16): every mutating platform-admin request
 * (/api/admin/*), every DELETE, account deletion and email campaign send / cancel / retry — with actor,
 * workspace, target, outcome and time.
 */
@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const path = (req.path ?? '').toLowerCase().replace(/\/+$/, '');
    const admin = req.method !== 'GET' && /^\/api\/admin(\/|$)/.test(path);
    const audited = admin || req.method === 'DELETE' || (req.method === 'POST' && AUDITED_POSTS.some((r) => r.test(path)));
    if (!audited) return next.handle();
    const parts = (req.path ?? '').split('/').filter(Boolean).slice(1); // drop "api"
    const entry: AuditEntry = {
      workspaceId: admin ? null : req.user?.workspaceId ?? null,
      actor: req.user ? { id: req.user.id, email: req.user.email } : null,
      action: `${admin ? 'admin' : parts[0] ?? 'api'}.${req.method === 'DELETE' ? 'delete' : parts[parts.length - 1]?.toLowerCase() ?? req.method.toLowerCase()}`,
      targetType: parts.slice(admin ? 1 : 0, admin ? 2 : 1).join('/') || 'unknown',
      targetId: parts.find((x, i) => i > 0 && /^[a-z0-9]{20,}$/i.test(x)) ?? null,
      ip: req.ip,
      detail: { method: req.method, path: req.path.slice(0, 200), fields: Object.keys((req.body as object) ?? {}).slice(0, 20) },
    };
    return next.handle().pipe(
      tap({
        next: () => void this.audit.record({ ...entry, outcome: 'SUCCESS' }),
        error: (err: Error) => void this.audit.record({ ...entry, outcome: 'FAILURE', detail: { ...entry.detail, error: err.message?.slice(0, 200) } }),
      }),
    );
  }
}
