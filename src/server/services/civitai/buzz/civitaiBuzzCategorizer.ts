import type {
  CivitaiBuzzCategory,
  CivitaiBuzzDirection,
  CivitaiBuzzIncomeCategory,
  CivitaiBuzzSpendCategory,
} from '../../../../shared/civitaiBuzzTypes.ts';

/**
 * Mirrors Civitai's `TransactionType` enum from `src/shared/constants/buzz.constants.ts`.
 */
export const CIVITAI_TX_TYPE_NAMES: Record<number, string> = {
  0: 'Tip',
  1: 'Dues',
  2: 'Generation',
  3: 'Boost',
  4: 'Incentive',
  5: 'Reward',
  6: 'Purchase',
  7: 'Refund',
  8: 'Bounty',
  9: 'BountyEntry',
  10: 'Training',
  11: 'ChargeBack',
  12: 'Donation',
  13: 'ClubMembership',
  14: 'ClubMembershipRefund',
  15: 'ClubWithdrawal',
  16: 'ClubDeposit',
  17: 'Withdrawal',
  18: 'Redeemable',
  19: 'Sell',
  20: 'AuthorizedPurchase',
  21: 'Compensation',
  22: 'Appeal',
  23: 'Bank',
  24: 'Extract',
  25: 'Fee',
  26: 'Bid',
  27: 'LicenseFee',
  28: 'AppAuthorFee',
  29: 'ServiceEscrow',
};

const NAME_TO_CODE: Record<string, number> = Object.fromEntries(
  Object.entries(CIVITAI_TX_TYPE_NAMES).map(([code, name]) => [name.toLowerCase(), Number(code)])
);

export const BUZZ_CATEGORY_LABELS: Record<CivitaiBuzzCategory, string> = {
  model_comp: 'Model Generation Comp',
  model_tips: 'Model Tips',
  image_post_tips: 'Photos & Posts',
  article_tips: 'Articles',
  sales_early_access: 'Sales & Early Access',
  license_app_fees: 'License & App Fees',
  rewards_bounties: 'Rewards & Bounties',
  other_tips: 'Direct & Other Tips',
  other_income: 'Purchases, Refunds & Other',
  spend_generation: 'On-Site Generation',
  spend_training: 'LoRA Training',
  spend_tips: 'Tips Sent',
  spend_boost_bounty: 'Boosts & Bounties',
  spend_banking: 'Bank & Withdrawals',
  other_spend: 'Other Spending',
};

export const INCOME_CATEGORY_ORDER: CivitaiBuzzIncomeCategory[] = [
  'model_comp',
  'model_tips',
  'image_post_tips',
  'article_tips',
  'sales_early_access',
  'license_app_fees',
  'rewards_bounties',
  'other_tips',
  'other_income',
];

export const SPEND_CATEGORY_ORDER: CivitaiBuzzSpendCategory[] = [
  'spend_generation',
  'spend_training',
  'spend_tips',
  'spend_boost_bounty',
  'spend_banking',
  'other_spend',
];

/** Resolves numeric or string transaction types from Civitai tRPC/ClickHouse payloads. */
export function resolveTxType(rawType: unknown): { code: number; name: string } {
  if (typeof rawType === 'number' && Number.isFinite(rawType)) {
    const code = Math.trunc(rawType);
    return { code, name: CIVITAI_TX_TYPE_NAMES[code] ?? `Type_${code}` };
  }
  if (typeof rawType === 'string') {
    const trimmed = rawType.trim();
    if (/^\d+$/.test(trimmed)) {
      const code = Number(trimmed);
      return { code, name: CIVITAI_TX_TYPE_NAMES[code] ?? `Type_${code}` };
    }
    const lower = trimmed.toLowerCase();
    if (lower.startsWith('unknown_')) {
      const parsed = Number(lower.slice('unknown_'.length));
      if (Number.isFinite(parsed)) {
        return { code: parsed, name: CIVITAI_TX_TYPE_NAMES[parsed] ?? trimmed };
      }
    }
    const mapped = NAME_TO_CODE[lower];
    if (mapped !== undefined) {
      return { code: mapped, name: CIVITAI_TX_TYPE_NAMES[mapped] };
    }
    if (trimmed) return { code: -1, name: trimmed };
  }
  return { code: -1, name: 'Unknown' };
}

/** Builds a clickable Civitai URL from transaction details when available. */
export function buildCivitaiEntityUrl(
  details: Record<string, unknown> | null | undefined,
  entityType: string | null,
  entityId: number | null
): string | null {
  const rawUrl = typeof details?.url === 'string' ? details.url.trim() : '';
  if (rawUrl) {
    if (rawUrl.startsWith('https://')) return rawUrl;
    if (rawUrl.startsWith('/')) return `https://civitai.com${rawUrl}`;
  }
  if (!entityType || !entityId || !Number.isFinite(entityId)) return null;
  const normalized = entityType.toLowerCase();
  if (normalized === 'model') return `https://civitai.com/models/${entityId}`;
  if (normalized === 'modelversion') return `https://civitai.com/model-versions/${entityId}`;
  if (normalized === 'image') return `https://civitai.com/images/${entityId}`;
  if (normalized === 'post') return `https://civitai.com/posts/${entityId}`;
  if (normalized === 'article') return `https://civitai.com/articles/${entityId}`;
  if (normalized === 'bounty') return `https://civitai.com/bounties/${entityId}`;
  return null;
}

/**
 * Classifies a signed Civitai Buzz ledger row into a creator-friendly income or spending bucket.
 */
export function categorizeBuzzTransaction(input: {
  amount: number;
  txTypeCode: number;
  entityType: string | null;
  description: string | null;
  externalTxId: string | null;
  fromAccountId?: number;
}): { direction: CivitaiBuzzDirection; category: CivitaiBuzzCategory } {
  const direction: CivitaiBuzzDirection = input.amount >= 0 ? 'in' : 'out';
  const entity = (input.entityType || '').trim().toLowerCase();
  const desc = (input.description || '').trim().toLowerCase();
  const ext = (input.externalTxId || '').trim().toLowerCase();
  const code = input.txTypeCode;

  if (direction === 'out') {
    if (code === 2) return { direction, category: 'spend_generation' };
    if (code === 10) return { direction, category: 'spend_training' };
    if (code === 0 || code === 12) return { direction, category: 'spend_tips' };
    if (code === 3 || code === 8 || code === 9 || code === 26) {
      return { direction, category: 'spend_boost_bounty' };
    }
    if (code === 23 || code === 17 || code === 15) {
      return { direction, category: 'spend_banking' };
    }
    return { direction, category: 'other_spend' };
  }

  // Incoming Buzz classification
  if (code === 21) {
    // Generation compensation & generation-attached tips
    return { direction, category: 'model_comp' };
  }

  if (code === 27 || code === 28 || (code === 25 && desc.startsWith('app author fee'))) {
    return { direction, category: 'license_app_fees' };
  }

  if (
    code === 19 || // Sell (early access, paid access, auctions)
    code === 13 || // ClubMembership
    code === 16 || // ClubDeposit
    code === 29 || // ServiceEscrow release
    (code === 6 && typeof input.fromAccountId === 'number' && input.fromAccountId > 0) ||
    (code === 20 && desc.includes('early access'))
  ) {
    return { direction, category: 'sales_early_access' };
  }

  if (code === 4 || code === 5 || code === 8 || code === 9 || code === 18) {
    return { direction, category: 'rewards_bounties' };
  }

  if (code === 0 || code === 12) {
    if (entity === 'model' || entity === 'modelversion' || entity === 'model3d') {
      return { direction, category: 'model_tips' };
    }
    if (entity === 'image' || entity === 'post') {
      return { direction, category: 'image_post_tips' };
    }
    if (entity === 'article') {
      return { direction, category: 'article_tips' };
    }
    // Fallback heuristic on description when details.entityType is omitted
    if (desc.includes('article')) return { direction, category: 'article_tips' };
    if (desc.includes('image') || desc.includes('post') || desc.includes('photo')) {
      return { direction, category: 'image_post_tips' };
    }
    if (desc.includes('model') || desc.includes('lora') || desc.includes('resource')) {
      return { direction, category: 'model_tips' };
    }
    return { direction, category: 'other_tips' };
  }

  // Catch early-access / sale hints in description or externalTransactionId
  if (desc.includes('early access') || ext.includes('early-access') || ext.includes('early_access')) {
    return { direction, category: 'sales_early_access' };
  }

  return { direction, category: 'other_income' };
}
