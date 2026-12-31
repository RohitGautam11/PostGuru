import { Clock, Mail, MessageSquareHeart, Sparkles } from 'lucide-react';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { FOUNDING_PERKS, spotsLabel } from '@/components/public/founding-offer';
import { SiteShell } from '@/components/public/site-shell';
import { getPublicConfig } from '@/lib/public-config';
import { ContactForm } from './client';

export const metadata: Metadata = {
  title: 'Contact us',
  description: 'Talk to the PostGuru team: founding-member free trial, done-for-you onboarding, demos and partnerships.',
};

export default async function ContactPage() {
  const config = await getPublicConfig();
  const founding = config.founding?.enabled ? config.founding : null;
  const open = !!founding && founding.remaining > 0;

  return (
    <SiteShell config={config} signedIn={cookies().has('sh_rt')}>
      <section className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[1fr_1.15fr]">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl">Let&apos;s talk</h1>
          <p className="mt-3 text-[15px] leading-relaxed text-slate-600">
            Questions, a demo, help setting up, or an agency partnership: tell us what you need and a real person from the {config.appName} team replies within one working day.
          </p>

          {founding && (
            <div className="mt-8 rounded-2xl border border-blue-200 bg-blue-50/60 p-5">
              <p className="flex items-center gap-2 text-[13px] font-semibold text-blue-700">
                <Sparkles size={15} /> Founding {founding.slots} offer · {spotsLabel(founding)}
              </p>
              <p className="mt-2 text-[17px] font-bold text-slate-900">
                {open ? `The first ${founding.slots} people get ${founding.months} months free` : 'Founding spots are full'}
              </p>
              <p className="mt-1.5 text-[13.5px] leading-relaxed text-slate-600">
                {open
                  ? 'Send this form or create an account to claim your spot. Already have an account? Use the same email and we add the months to your workspace.'
                  : `New accounts still get a ${config.trialDays}-day free trial, and we are happy to help you get set up.`}
              </p>
              {open && (
                <ul className="mt-3 flex flex-col gap-1.5">
                  {FOUNDING_PERKS.map((p) => (
                    <li key={p} className="text-[13px] text-slate-700">
                      · {p}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="mt-8 flex flex-col gap-4 text-[13.5px] text-slate-600">
            <p className="flex items-start gap-3">
              <MessageSquareHeart size={17} className="mt-0.5 flex-shrink-0 text-violet-600" />
              <span>
                <b className="text-slate-900">Your feedback builds the product.</b> Founding members talk directly to the team and see their ideas on the public roadmap.
              </span>
            </p>
            <p className="flex items-start gap-3">
              <Clock size={17} className="mt-0.5 flex-shrink-0 text-blue-600" />
              <span>We reply within one working day.</span>
            </p>
            {config.company.supportEmail && (
              <p className="flex items-start gap-3">
                <Mail size={17} className="mt-0.5 flex-shrink-0 text-slate-500" />
                <span>
                  Prefer email?{' '}
                  <a className="font-medium text-blue-600 hover:underline" href={`mailto:${config.company.supportEmail}`}>
                    {config.company.supportEmail}
                  </a>
                </span>
              </p>
            )}
          </div>
        </div>

        <ContactForm offerOpen={open} months={founding?.months ?? null} />
      </section>
    </SiteShell>
  );
}
