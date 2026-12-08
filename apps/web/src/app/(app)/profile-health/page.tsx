'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Copy, ExternalLink, Lightbulb, RefreshCw, Sparkles, Stethoscope, XCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Avatar, Btn, Card, EmptyNote, PageLoader, SectionTitle, TextInput } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { C } from '@/lib/design';
import { useGrowthStatus } from '@/lib/growth';
import { PLATFORMS, PlatformBadge } from '@/lib/platforms';
import type { AccountRef } from '@/lib/types';
import { compact } from '@/lib/utils';

type Status = 'pass' | 'warn' | 'fail';
interface Check {
  id: string;
  group: string;
  label: string;
  status: Status;
  weight: number;
  detail: string;
  fix: string;
  fixUrl?: string | null;
}
interface Result {
  account: AccountRef & { status: string };
  error?: string;
  score?: number;
  grade?: string;
  checks?: Check[];
  stats?: {
    postsLast30: number;
    lastPostDaysAgo: number | null;
    avgEngagement: number | null;
    engagementRate: number | null;
    videoShare: number | null;
    avgHashtags: number | null;
  };
  profile?: { name: string; username?: string | null; followers: number; profileUrl?: string | null; postsAnalysed: number };
}
interface Optimized {
  bios: { text: string; angle: string; why: string; chars: number; tooLong: boolean }[];
  nameField: string;
  keywords: string[];
  hashtags: string[];
  pillars: { title: string; postIdea: string }[];
  quickWins: string[];
  maxBio: number;
}

const STATUS: Record<Status, { icon: typeof CheckCircle2; color: string; bg: string; border: string; label: string }> = {
  fail: { icon: XCircle, color: C.red, bg: C.redSoft, border: C.redBorder, label: 'Fix' },
  warn: { icon: AlertTriangle, color: C.amber, bg: C.amberSoft, border: C.amberBorder, label: 'Improve' },
  pass: { icon: CheckCircle2, color: C.green, bg: C.greenSoft, border: C.greenBorder, label: 'Good' },
};
const scoreColor = (s: number) => (s >= 85 ? C.green : s >= 70 ? C.blue : s >= 50 ? C.amber : C.red);

const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast.success('Copied'));

function ScoreRing({ score }: { score: number }) {
  const r = 52;
  const len = 2 * Math.PI * r;
  const color = scoreColor(score);
  return (
    <svg width={132} height={132} viewBox="0 0 132 132" role="img" aria-label={`Score ${score} out of 100`}>
      <circle cx={66} cy={66} r={r} fill="none" stroke={C.line} strokeWidth={12} />
      <circle
        cx={66}
        cy={66}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={12}
        strokeLinecap="round"
        strokeDasharray={`${(score / 100) * len} ${len}`}
        transform="rotate(-90 66 66)"
        style={{ transition: 'stroke-dasharray .6s ease' }}
      />
      <text x={66} y={64} textAnchor="middle" style={{ fontSize: 34, fontWeight: 800, fill: C.ink }}>{score}</text>
      <text x={66} y={86} textAnchor="middle" style={{ fontSize: 11, fontWeight: 600, fill: C.faint }}>out of 100</text>
    </svg>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-xl px-3 py-2.5" style={{ background: '#F8FAFC', border: `1px solid ${C.border2}` }}>
      <p style={{ fontSize: 10.5, fontWeight: 700, color: C.faint, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{label}</p>
      <p style={{ fontSize: 16, fontWeight: 800, color: C.ink }}>{value}</p>
    </div>
  );
}

function CheckRow({ c }: { c: Check }) {
  const router = useRouter();
  const s = STATUS[c.status];
  const Icon = s.icon;
  const internal = c.fixUrl?.startsWith('/');
  return (
    <div className="flex items-start gap-3 py-3" style={{ borderTop: `1px solid ${C.line}` }}>
      <Icon size={18} color={s.color} className="mt-0.5 flex-shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span style={{ fontSize: 13.5, fontWeight: 700, color: C.ink }}>{c.label}</span>
          <span className="rounded-full px-2 py-0.5" style={{ fontSize: 10.5, fontWeight: 700, color: s.color, background: s.bg, border: `1px solid ${s.border}` }}>
            {s.label}
          </span>
          {c.status !== 'pass' && <span style={{ fontSize: 10.5, color: C.faint }}>+{c.status === 'warn' ? Math.round(c.weight / 2) : c.weight} pts</span>}
        </div>
        <p className="truncate" style={{ fontSize: 12, color: C.muted }}>{c.detail}</p>
        {c.fix && <p className="mt-1" style={{ fontSize: 12.5, color: C.slate }}>{c.fix}</p>}
      </div>
      {c.fixUrl && (
        <Btn
          size="sm"
          variant="outline"
          onClick={() => (internal ? router.push(c.fixUrl!) : window.open(c.fixUrl!, '_blank', 'noopener'))}
        >
          Fix {!internal && <ExternalLink size={12} />}
        </Btn>
      )}
    </div>
  );
}

function Chips({ items, prefix = '' }: { items: string[]; prefix?: string }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((t) => (
        <button
          key={t}
          onClick={() => copy(prefix + t)}
          title="Copy"
          className="rounded-full px-2.5 py-1 hover:opacity-80"
          style={{ fontSize: 12, fontWeight: 600, color: C.blue, background: C.blueSoft, border: `1px solid ${C.blueBorder}` }}
        >
          {prefix}
          {t}
        </button>
      ))}
    </div>
  );
}

function AiOptimizer({ result }: { result: Result }) {
  const { data: status } = useGrowthStatus();
  const [niche, setNiche] = useState('');
  const [location, setLocation] = useState('');
  const [audience, setAudience] = useState('');
  const [out, setOut] = useState<Optimized | null>(null);
  useEffect(() => setOut(null), [result.account.id]);
  const gen = useMutation({
    mutationFn: () =>
      api<Optimized>(`/growth/profile-health/${result.account.id}/optimize`, {
        method: 'POST',
        body: { niche: niche || undefined, location: location || undefined, audience: audience || undefined },
      }),
    onSuccess: setOut,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const ig = result.account.provider === 'INSTAGRAM';

  return (
    <Card className="p-6" style={{ background: 'linear-gradient(135deg, #EFF6FF 0%, #FAF5FF 100%)' }}>
      <div className="flex items-center gap-2">
        <Sparkles size={16} color={C.violet} />
        <span style={{ fontSize: 15, fontWeight: 700, color: C.ink }}>Generate with AI: bio, keywords & hashtags</span>
      </div>
      <p className="mt-1" style={{ fontSize: 12.5, color: C.muted }}>
        Uses your current profile and recent captions. Tell us a little more for better results (optional). Uses 1 AI credit.
      </p>
      {!status?.ai ? (
        <p className="mt-3" style={{ fontSize: 12.5, color: C.muted }}>The AI Writer is not switched on yet. An admin can enable it on the server (ANTHROPIC_API_KEY).</p>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-1 gap-2 md:grid-cols-3">
            <TextInput value={niche} onChange={(e) => setNiche(e.target.value)} maxLength={300} placeholder="What you do, e.g. eggless custom cakes" />
            <TextInput value={location} onChange={(e) => setLocation(e.target.value)} maxLength={100} placeholder="City / market, e.g. Pune" />
            <TextInput value={audience} onChange={(e) => setAudience(e.target.value)} maxLength={200} placeholder="Audience, e.g. parents planning parties" />
          </div>
          <Btn className="mt-3" loading={gen.isPending} onClick={() => gen.mutate()}>
            <Sparkles size={14} /> {out ? 'Generate again' : 'Generate'}
          </Btn>
        </>
      )}

      {out && (
        <div className="mt-5 flex flex-col gap-5">
          <div>
            <p style={{ fontSize: 12, fontWeight: 700, color: C.slate2 }}>Bio options (max {out.maxBio} characters)</p>
            <div className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-3">
              {out.bios.map((b) => (
                <div key={b.text} className="flex flex-col rounded-xl bg-white p-4" style={{ border: `1px solid ${C.border2}` }}>
                  <p style={{ fontSize: 11, fontWeight: 700, color: C.violet }}>{b.angle}</p>
                  <p className="mt-1 flex-1 whitespace-pre-wrap" style={{ fontSize: 13, color: C.ink }}>{b.text}</p>
                  <p className="mt-2 flex items-start gap-1" style={{ fontSize: 11, color: C.faint }}><Lightbulb size={11} className="mt-0.5" /> {b.why}</p>
                  <div className="mt-2 flex items-center justify-between">
                    <span style={{ fontSize: 11, fontWeight: 600, color: b.tooLong ? C.red : C.faint }}>{b.chars}/{out.maxBio}</span>
                    <Btn size="sm" variant="outline" onClick={() => copy(b.text)}><Copy size={12} /> Copy</Btn>
                  </div>
                </div>
              ))}
            </div>
          </div>
          {ig && out.nameField && (
            <div>
              <p style={{ fontSize: 12, fontWeight: 700, color: C.slate2 }}>Name field (shows in Instagram search)</p>
              <div className="mt-2 flex items-center gap-2 rounded-xl bg-white px-4 py-2.5" style={{ border: `1px solid ${C.border2}` }}>
                <span className="flex-1" style={{ fontSize: 13.5, fontWeight: 600, color: C.ink }}>{out.nameField}</span>
                <Btn size="sm" variant="outline" onClick={() => copy(out.nameField)}><Copy size={12} /> Copy</Btn>
              </div>
            </div>
          )}
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <div>
              <p className="mb-2" style={{ fontSize: 12, fontWeight: 700, color: C.slate2 }}>Search keywords: use them in your bio and captions</p>
              <Chips items={out.keywords} />
            </div>
            <div>
              <div className="mb-2 flex items-center justify-between">
                <p style={{ fontSize: 12, fontWeight: 700, color: C.slate2 }}>Hashtags for your niche</p>
                <button onClick={() => copy(out.hashtags.map((h) => `#${h}`).join(' '))} style={{ fontSize: 11.5, fontWeight: 600, color: C.blue }}>Copy all</button>
              </div>
              <Chips items={out.hashtags} prefix="#" />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <div>
              <p className="mb-2" style={{ fontSize: 12, fontWeight: 700, color: C.slate2 }}>Content pillars</p>
              <ul className="flex flex-col gap-2">
                {out.pillars.map((p) => (
                  <li key={p.title} className="rounded-xl bg-white px-4 py-2.5" style={{ border: `1px solid ${C.border2}` }}>
                    <p style={{ fontSize: 13, fontWeight: 700, color: C.ink }}>{p.title}</p>
                    <p style={{ fontSize: 12.5, color: C.body }}>{p.postIdea}</p>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="mb-2" style={{ fontSize: 12, fontWeight: 700, color: C.slate2 }}>Quick wins</p>
              <ul className="flex flex-col gap-2">
                {out.quickWins.map((w) => (
                  <li key={w} className="flex items-start gap-2" style={{ fontSize: 13, color: C.slate }}>
                    <CheckCircle2 size={14} color={C.green} className="mt-0.5 flex-shrink-0" /> {w}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

export default function ProfileHealthPage() {
  const router = useRouter();
  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ['profile-health'],
    queryFn: () => api<{ accounts: Result[] }>('/growth/profile-health'),
    staleTime: 5 * 60_000,
  });
  const [selected, setSelected] = useState<string | null>(null);

  if (isLoading || !data) return <PageLoader />;
  const list = data.accounts;
  const current = list.find((r) => r.account.id === selected) ?? list[0];

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 style={{ fontSize: 22, fontWeight: 800, color: C.ink, letterSpacing: '-0.03em' }}>Profile Health &amp; SEO</h1>
            <p style={{ fontSize: 13, color: C.faint }}>
              A live check-up of your Facebook Pages and Instagram accounts: what helps people find you, and what to fix first.
            </p>
          </div>
          {list.length > 0 && (
            <Btn variant="outline" loading={isFetching} onClick={() => refetch()}>
              <RefreshCw size={14} /> Re-check
            </Btn>
          )}
        </div>

        {!list.length ? (
          <Card className="flex flex-col items-center gap-3 p-10 text-center">
            <Stethoscope size={28} color={C.blue} />
            <p style={{ fontSize: 15, fontWeight: 700, color: C.ink }}>Connect a Facebook Page or Instagram account</p>
            <p style={{ fontSize: 13, color: C.muted }}>We&apos;ll score your profile and show you exactly what to improve.</p>
            <Btn onClick={() => router.push('/connect')}>Connect account</Btn>
          </Card>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {list.map((r) => {
                const active = r.account.id === current.account.id;
                return (
                  <button
                    key={r.account.id}
                    onClick={() => setSelected(r.account.id)}
                    className="flex items-center gap-2 rounded-xl px-3 py-2"
                    style={{ background: active ? '#fff' : 'transparent', border: `1px solid ${active ? C.blueBorder : C.border2}`, boxShadow: active ? '0 1px 3px rgba(15,23,42,0.06)' : undefined }}
                  >
                    <PlatformBadge provider={r.account.provider} size="sm" />
                    <span style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>{r.account.name}</span>
                    {r.score !== undefined ? (
                      <span style={{ fontSize: 12, fontWeight: 800, color: scoreColor(r.score) }}>{r.score}</span>
                    ) : (
                      <AlertTriangle size={13} color={C.amber} />
                    )}
                  </button>
                );
              })}
            </div>

            {current.error ? (
              <Card className="p-6">
                <div className="flex items-start gap-3">
                  <AlertTriangle size={18} color={C.amber} className="mt-0.5" />
                  <div>
                    <p style={{ fontSize: 14, fontWeight: 700, color: C.ink }}>{current.account.name}</p>
                    <p style={{ fontSize: 13, color: C.muted }}>{current.error}</p>
                    <Btn className="mt-3" size="sm" variant="outline" onClick={() => router.push('/connect')}>Go to Connect Account</Btn>
                  </div>
                </div>
              </Card>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
                  <Card className="flex flex-col items-center gap-4 p-6">
                    <div className="flex w-full items-center gap-3">
                      <Avatar name={current.account.name} src={current.account.avatarUrl} size={40} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate" style={{ fontSize: 14, fontWeight: 700, color: C.ink }}>{current.profile?.name || current.account.name}</p>
                        <p style={{ fontSize: 12, color: C.faint }}>
                          {PLATFORMS[current.account.provider].label}
                          {current.profile?.username ? ` · @${current.profile.username}` : ''} · {compact(current.profile?.followers ?? 0)} followers
                        </p>
                      </div>
                      {current.profile?.profileUrl && (
                        <a href={current.profile.profileUrl} target="_blank" rel="noopener noreferrer" title="Open profile">
                          <ExternalLink size={15} color={C.muted} />
                        </a>
                      )}
                    </div>
                    <ScoreRing score={current.score ?? 0} />
                    <p style={{ fontSize: 15, fontWeight: 800, color: scoreColor(current.score ?? 0) }}>{current.grade}</p>
                    <div className="grid w-full grid-cols-2 gap-2">
                      <Stat label="Posts (30d)" value={current.stats?.postsLast30 ?? 0} />
                      <Stat label="Last post" value={current.stats?.lastPostDaysAgo == null ? '—' : `${current.stats.lastPostDaysAgo}d ago`} />
                      <Stat label="Eng. rate" value={current.stats?.engagementRate == null ? '—' : `${current.stats.engagementRate}%`} />
                      <Stat label="Video share" value={current.stats?.videoShare == null ? '—' : `${current.stats.videoShare}%`} />
                    </div>
                    <p style={{ fontSize: 11, color: C.faint }}>Based on your profile and last {current.profile?.postsAnalysed ?? 0} posts, including posts made outside PostGuru.</p>
                  </Card>

                  <Card className="p-6 lg:col-span-2">
                    <SectionTitle
                      title="Your checklist"
                      subtitle={`${current.checks?.filter((c) => c.status !== 'pass').length ?? 0} things to improve, biggest wins first`}
                    />
                    <div className="mt-3">
                      {current.checks?.length ? current.checks.map((c) => <CheckRow key={c.id} c={c} />) : <EmptyNote>No checks available.</EmptyNote>}
                    </div>
                  </Card>
                </div>
                <AiOptimizer result={current} />
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
