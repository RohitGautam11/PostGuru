import { Check, Gift, MessageSquareHeart } from 'lucide-react';
import Link from 'next/link';
import type { FoundingOffer } from '@/lib/public-config';

/** What founding members get on top of the free months. Keep in sync with what the team can deliver. */
export const FOUNDING_PERKS = [
  'Every Business feature, free for the whole founding period',
  '1:1 onboarding call and help connecting your accounts',
  'Your first month’s content calendar, set up with you',
  'Priority support and a direct line to the product team',
  'Your feature requests go to the front of the roadmap',
];

export function spotsLabel(f: FoundingOffer) {
  return f.remaining > 0 ? `${f.remaining} of ${f.slots} spots left` : 'All founding spots taken';
}

/** Landing-page section for the founding-member offer (first N users get an extended free trial). */
export function FoundingOfferSection({ offer, trialDays, monthlyInr }: { offer: FoundingOffer; trialDays: number; monthlyInr?: number }) {
  const open = offer.remaining > 0;
  return (
    <section id="founding" className="border-t border-slate-200 bg-gradient-to-b from-blue-50/60 to-white py-20">
      <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 sm:px-6 lg:grid-cols-[1.1fr_1fr]">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-white px-3 py-1 text-[12px] font-semibold text-blue-700">
            <Gift size={13} /> Founding {offer.slots} · {spotsLabel(offer)}
          </span>
          <h2 className="mt-4 text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl">
            {open ? (
              <>
                Be one of our first {offer.slots} users and get <span className="text-blue-600">{offer.months} months free</span>
              </>
            ) : (
              'Our founding spots are full, but we would still love to hear from you'
            )}
          </h2>
          <p className="mt-4 text-[15px] leading-relaxed text-slate-600">
            {open
              ? `Send us a message or create an account. The first ${offer.slots} people get the full product free for ${offer.months} months (instead of ${trialDays} days), plus hands-on help to get started. All we ask in return is your honest feedback, so we can build what you actually need.`
              : `Every new account still gets a ${trialDays}-day free trial, and you can contact us for onboarding help, a demo or done-for-you setup.`}
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link href="/contact" className="rounded-xl bg-blue-600 px-6 py-3 text-[14px] font-semibold text-white shadow-lg shadow-blue-600/20 hover:opacity-90">
              {open ? 'Claim your spot' : 'Contact us'}
            </Link>
            <Link href="/signup" className="rounded-xl border border-slate-200 bg-white px-6 py-3 text-[14px] font-semibold text-slate-700 hover:bg-slate-50">
              Create a free account
            </Link>
          </div>
          {open && (
            <div className="mt-6 max-w-md">
              <div className="h-2 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuemin={0} aria-valuemax={offer.slots} aria-valuenow={offer.claimed} aria-label="Founding spots claimed">
                <div className="h-full rounded-full bg-blue-600" style={{ width: `${Math.min(100, (offer.claimed / Math.max(1, offer.slots)) * 100)}%` }} />
              </div>
              <p className="mt-1.5 text-[12px] text-slate-500">
                {offer.claimed} claimed · {offer.remaining} left
              </p>
            </div>
          )}
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <p className="text-[15px] font-bold text-slate-900">What founding members get</p>
          <ul className="mt-4 flex flex-col gap-3">
            {[monthlyInr ? `${offer.months} months free (worth ₹${(monthlyInr * offer.months).toLocaleString('en-IN')} on the Business plan)` : `${offer.months} months free`, ...FOUNDING_PERKS].map((p) => (
              <li key={p} className="flex items-start gap-2.5 text-[13.5px] leading-snug text-slate-700">
                <Check size={15} className="mt-0.5 flex-shrink-0 text-green-600" /> {p}
              </li>
            ))}
          </ul>
          <div className="mt-5 flex items-start gap-2.5 rounded-xl bg-slate-50 p-3.5 text-[12.5px] leading-relaxed text-slate-600">
            <MessageSquareHeart size={16} className="mt-0.5 flex-shrink-0 text-violet-600" />
            Your feedback shapes the product: use the Feedback button in the app and vote on our public roadmap.
          </div>
        </div>
      </div>
    </section>
  );
}
