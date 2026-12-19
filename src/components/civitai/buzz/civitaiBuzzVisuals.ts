import type {
  CivitaiBuzzCategory,
  CivitaiBuzzIncomeCategory,
} from '../../../shared/civitaiBuzzTypes.ts';

/** Consistent color tokens for Buzz income & spending categories across chart and breakdown views. */
export const BUZZ_CATEGORY_COLORS: Record<
  CivitaiBuzzCategory,
  { hex: string; barClass: string; textClass: string }
> = {
  model_comp: { hex: '#f59e0b', barClass: 'bg-amber-500', textClass: 'text-amber-300' },
  model_tips: { hex: '#6366f1', barClass: 'bg-indigo-500', textClass: 'text-indigo-300' },
  image_post_tips: { hex: '#38bdf8', barClass: 'bg-sky-400', textClass: 'text-sky-300' },
  article_tips: { hex: '#a855f7', barClass: 'bg-purple-500', textClass: 'text-purple-300' },
  sales_early_access: { hex: '#10b981', barClass: 'bg-emerald-500', textClass: 'text-emerald-300' },
  license_app_fees: { hex: '#14b8a6', barClass: 'bg-teal-500', textClass: 'text-teal-300' },
  rewards_bounties: { hex: '#ec4899', barClass: 'bg-pink-500', textClass: 'text-pink-300' },
  other_tips: { hex: '#818cf8', barClass: 'bg-indigo-400', textClass: 'text-indigo-200' },
  other_income: { hex: '#71717a', barClass: 'bg-zinc-500', textClass: 'text-zinc-300' },
  spend_generation: { hex: '#fb7185', barClass: 'bg-rose-400', textClass: 'text-rose-300' },
  spend_training: { hex: '#f97316', barClass: 'bg-orange-500', textClass: 'text-orange-300' },
  spend_tips: { hex: '#c084fc', barClass: 'bg-purple-400', textClass: 'text-purple-300' },
  spend_boost_bounty: { hex: '#eab308', barClass: 'bg-yellow-500', textClass: 'text-yellow-300' },
  spend_banking: { hex: '#2dd4bf', barClass: 'bg-teal-400', textClass: 'text-teal-300' },
  other_spend: { hex: '#71717a', barClass: 'bg-zinc-500', textClass: 'text-zinc-300' },
};

export const INCOME_STACK_ORDER: CivitaiBuzzIncomeCategory[] = [
  'model_comp',
  'sales_early_access',
  'model_tips',
  'image_post_tips',
  'article_tips',
  'license_app_fees',
  'rewards_bounties',
  'other_tips',
  'other_income',
];

export const INCOME_CATEGORY_SHORT_LABELS: Record<CivitaiBuzzIncomeCategory, string> = {
  model_comp: 'Model Gen Comp',
  sales_early_access: 'Sales & Early Access',
  model_tips: 'Model Tips',
  image_post_tips: 'Photos & Posts',
  article_tips: 'Articles',
  license_app_fees: 'License & App Fees',
  rewards_bounties: 'Rewards & Bounties',
  other_tips: 'Direct Tips',
  other_income: 'Other Income',
};

export function formatBuzzCompact(val: number): string {
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (abs >= 10_000) return `${sign}${(abs / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

export function formatBuzzAccountLabel(accountType: string): { label: string; textClass: string } {
  const t = accountType.toLowerCase();
  if (t === 'yellow') return { label: 'Yellow', textClass: 'text-amber-300' };
  if (t === 'green') return { label: 'Green', textClass: 'text-emerald-300' };
  if (t === 'blue') return { label: 'Blue', textClass: 'text-sky-300' };
  if (t === 'red') return { label: 'Red', textClass: 'text-rose-300' };
  return { label: accountType || 'Other', textClass: 'text-zinc-400' };
}
