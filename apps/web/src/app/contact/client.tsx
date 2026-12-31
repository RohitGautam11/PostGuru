'use client';

import { CheckCircle2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

const INTERESTS = [
  { value: 'FOUNDING_TRIAL', label: 'Founding-member free trial' },
  { value: 'SERVICES', label: 'Done-for-you setup and services' },
  { value: 'DEMO', label: 'A product demo' },
  { value: 'PARTNERSHIP', label: 'Agency / partnership' },
  { value: 'OTHER', label: 'Something else' },
] as const;

const SERVICES = [
  { value: 'ONBOARDING', label: '1:1 onboarding call' },
  { value: 'ACCOUNT_SETUP', label: 'Connect and set up my accounts' },
  { value: 'CONTENT_CALENDAR', label: 'First month content calendar' },
  { value: 'MIGRATION', label: 'Move from another tool' },
  { value: 'TEAM_TRAINING', label: 'Team training session' },
  { value: 'PRIORITY_SUPPORT', label: 'Priority support' },
] as const;

interface Result {
  founding: { claimed: boolean; slot: number | null; months: number; activated: boolean; remaining: number };
}

const input = 'w-full rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-[14px] text-slate-900 outline-none focus:border-blue-500';
const label = 'mb-1.5 block text-[13px] font-semibold text-slate-700';

export function ContactForm({ offerOpen, months }: { offerOpen: boolean; months: number | null }) {
  const [form, setForm] = useState({ name: '', email: '', company: '', phone: '', interest: offerOpen ? 'FOUNDING_TRIAL' : 'SERVICES', message: '', website: '' });
  const [services, setServices] = useState<string[]>([]);
  const [feedbackOk, setFeedbackOk] = useState(true);
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const toggle = (v: string) => setServices((s) => (s.includes(v) ? s.filter((x) => x !== v) : [...s, v]));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (form.message.trim().length < 5) return setError('Please tell us a little about what you need.');
    setState('sending');
    try {
      const r = await fetch('/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          company: form.company || undefined,
          phone: form.phone || undefined,
          website: form.website || undefined,
          services,
          feedbackOk,
          claimOffer: offerOpen && form.interest === 'FOUNDING_TRIAL',
        }),
      });
      if (r.status === 429) throw new Error('Too many messages in a short time. Please wait a minute and try again.');
      if (!r.ok) {
        const body = await r.json().catch(() => null);
        const msg = Array.isArray(body?.message) ? body.message[0] : body?.message;
        throw new Error(typeof msg === 'string' ? msg : 'Something went wrong. Please try again or email us.');
      }
      setResult(await r.json());
      setState('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      setState('idle');
    }
  }

  if (state === 'done' && result) {
    const f = result.founding;
    return (
      <div className="rounded-2xl border border-green-200 bg-white p-7 shadow-sm">
        <CheckCircle2 size={28} className="text-green-600" />
        <h2 className="mt-3 text-xl font-bold text-slate-900">{f.claimed ? `You're founding member #${f.slot}!` : 'Thanks, we got your message'}</h2>
        <p className="mt-2 text-[14px] leading-relaxed text-slate-600">
          {f.claimed
            ? f.activated
              ? `Your ${f.months}-month free trial is now active on your workspace. We have emailed you a confirmation and will reach out within one working day.`
              : `Your ${f.months}-month free trial is reserved for ${form.email}. Create your account with this email and it starts automatically.`
            : 'We sent a confirmation to your inbox and will reply within one working day.'}
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          {f.claimed && !f.activated ? (
            <Link href={`/signup?email=${encodeURIComponent(form.email)}`} className="rounded-xl bg-blue-600 px-5 py-2.5 text-[13px] font-semibold text-white hover:opacity-90">
              Create my account
            </Link>
          ) : (
            <Link href="/" className="rounded-xl bg-slate-900 px-5 py-2.5 text-[13px] font-semibold text-white hover:opacity-90">
              Back to home
            </Link>
          )}
          <Link href="/roadmap" className="rounded-xl border border-slate-200 px-5 py-2.5 text-[13px] font-semibold text-slate-700 hover:bg-slate-50">
            See the roadmap
          </Link>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-7">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="c-name">
            Your name
          </label>
          <input id="c-name" required minLength={2} maxLength={120} value={form.name} onChange={set('name')} className={input} autoComplete="name" placeholder="Priya Sharma" />
        </div>
        <div>
          <label className={label} htmlFor="c-email">
            Email
          </label>
          <input id="c-email" type="email" required maxLength={200} value={form.email} onChange={set('email')} className={input} autoComplete="email" placeholder="you@company.com" />
        </div>
        <div>
          <label className={label} htmlFor="c-company">
            Company / brand <span className="font-normal text-slate-400">(optional)</span>
          </label>
          <input id="c-company" maxLength={160} value={form.company} onChange={set('company')} className={input} autoComplete="organization" />
        </div>
        <div>
          <label className={label} htmlFor="c-phone">
            Phone / WhatsApp <span className="font-normal text-slate-400">(optional)</span>
          </label>
          <input id="c-phone" type="tel" maxLength={40} value={form.phone} onChange={set('phone')} className={input} autoComplete="tel" />
        </div>
      </div>

      <div>
        <label className={label} htmlFor="c-interest">
          I&apos;m interested in
        </label>
        <select id="c-interest" value={form.interest} onChange={set('interest')} className={input}>
          {INTERESTS.filter((i) => offerOpen || i.value !== 'FOUNDING_TRIAL').map((i) => (
            <option key={i.value} value={i.value}>
              {i.value === 'FOUNDING_TRIAL' && months ? `${i.label} (${months} months free)` : i.label}
            </option>
          ))}
        </select>
      </div>

      <fieldset>
        <legend className={label}>Extra help you&apos;d like (optional)</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {SERVICES.map((s) => (
            <label key={s.value} className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-[13px] ${services.includes(s.value) ? 'border-blue-300 bg-blue-50 text-blue-900' : 'border-slate-200 text-slate-700'}`}>
              <input type="checkbox" checked={services.includes(s.value)} onChange={() => toggle(s.value)} className="accent-blue-600" />
              {s.label}
            </label>
          ))}
        </div>
      </fieldset>

      <div>
        <label className={label} htmlFor="c-message">
          How can we help?
        </label>
        <textarea
          id="c-message"
          required
          minLength={5}
          maxLength={5000}
          rows={5}
          value={form.message}
          onChange={set('message')}
          className={`${input} resize-y`}
          placeholder="Which networks you post to, how many accounts, what slows you down today…"
        />
      </div>

      {/* Honeypot: hidden from people, bots fill it in. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label htmlFor="c-website">Website</label>
        <input id="c-website" tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} />
      </div>

      <label className="flex cursor-pointer items-start gap-2.5 text-[13px] leading-snug text-slate-600">
        <input type="checkbox" checked={feedbackOk} onChange={(e) => setFeedbackOk(e.target.checked)} className="mt-0.5 accent-blue-600" />
        I&apos;m happy to share feedback (a short call or in-app messages) to help improve the product.
      </label>

      {error && <p className="text-[13px] text-red-600">{error}</p>}

      <button type="submit" disabled={state === 'sending'} className="mt-1 rounded-xl bg-slate-900 px-5 py-3 text-[14px] font-semibold text-white hover:opacity-90 disabled:opacity-60">
        {state === 'sending' ? 'Sending…' : offerOpen && form.interest === 'FOUNDING_TRIAL' ? 'Send and claim my spot' : 'Send message'}
      </button>
      <p className="text-center text-[11.5px] text-slate-400">
        We use your details only to reply to you. See our{' '}
        <Link href="/privacy" className="underline hover:text-slate-600">
          Privacy Policy
        </Link>
        .
      </p>
    </form>
  );
}
