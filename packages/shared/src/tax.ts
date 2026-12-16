/** Tax vocabulary shared by the API, the screens and the tax engine (system-design §6.3). */

export const TAX_TYPES = ['VATABLE', 'EXEMPT', 'ZERO_RATED'] as const;
export type TaxType = (typeof TAX_TYPES)[number];

/** Special discount categories (data-model §3 discount_rules). */
export const DISCOUNT_CATEGORIES = ['SC', 'PWD', 'NAC', 'SP', 'SC_BNPC', 'PWD_BNPC'] as const;
export type DiscountCategory = (typeof DISCOUNT_CATEGORIES)[number];

export const DISCOUNT_CATEGORY_NAMES: Record<DiscountCategory, string> = {
  SC: 'Senior Citizen',
  PWD: 'Person with disability',
  NAC: 'National athlete or coach',
  SP: 'Solo parent',
  SC_BNPC: 'Senior Citizen grocery (5%)',
  PWD_BNPC: 'PWD grocery (5%)',
};

/** Product flags that make an item qualify for a discount. */
export const ELIGIBLE_FLAGS = {
  sc_pwd_general: 'Senior Citizen / PWD 20% (medicines, medical, transport, food, lodging, …)',
  bnpc: 'Basic necessities and prime commodities (5% grocery discount)',
  solo_parent_child_item: 'Solo Parent: baby milk, supplements, diapers, medicines, vaccines',
  nac_item: 'National athletes and coaches list',
} as const;

/** Product flags that take an item out of a discount even if it is otherwise eligible. */
export const EXCLUDED_FLAGS = {
  childrens_meal: "Children's meal",
  party_package: 'Party package',
  bulk_order: 'Bulk order',
  delivery_fee: 'Delivery fee',
} as const;

export type ProductFlag = keyof typeof ELIGIBLE_FLAGS | keyof typeof EXCLUDED_FLAGS;
export const PRODUCT_FLAGS = [...Object.keys(ELIGIBLE_FLAGS), ...Object.keys(EXCLUDED_FLAGS)] as [
  ProductFlag,
  ...ProductFlag[],
];

export const CUSTOMER_CATEGORIES = ['individual', 'business', 'government'] as const;
export type CustomerCategory = (typeof CUSTOMER_CATEGORIES)[number];

/** The system default VAT rate (RA 9337: 12% since 1 February 2006). */
export const SEED_VAT_RATE = { vatRate: '0.120000', effectiveFrom: '2006-02-01' } as const;

export interface SeedDiscountRule {
  category: DiscountCategory;
  rate: string;
  vatExempt: boolean;
  eligibleFlag: ProductFlag;
  excludedFlags: ProductFlag[];
  capAmount: string | null;
  effectiveFrom: string;
  source: string;
}

const MEAL_EXCLUSIONS: ProductFlag[] = [
  'childrens_meal',
  'party_package',
  'bulk_order',
  'delivery_fee',
];

/**
 * System default discount rules. They apply to no company until that company's accountant
 * approves them (system-design §6.3, decision T-3). Start dates are Accounting's to confirm.
 */
export const SEED_DISCOUNT_RULES: readonly SeedDiscountRule[] = [
  {
    category: 'SC',
    rate: '0.200000',
    vatExempt: true,
    eligibleFlag: 'sc_pwd_general',
    excludedFlags: MEAL_EXCLUSIONS,
    capAmount: null,
    effectiveFrom: '2010-01-01',
    source: 'RA 9994; RR 7-2010',
  },
  {
    category: 'PWD',
    rate: '0.200000',
    vatExempt: true,
    eligibleFlag: 'sc_pwd_general',
    excludedFlags: MEAL_EXCLUSIONS,
    capAmount: null,
    effectiveFrom: '2016-01-01',
    source: 'RA 10754; RR 5-2017',
  },
  {
    category: 'SP',
    rate: '0.100000',
    vatExempt: true,
    eligibleFlag: 'solo_parent_child_item',
    excludedFlags: [],
    capAmount: null,
    effectiveFrom: '2023-01-01',
    source: 'RA 11861; RR 1-2023',
  },
  {
    category: 'NAC',
    rate: '0.200000',
    vatExempt: false,
    eligibleFlag: 'nac_item',
    excludedFlags: [],
    capAmount: null,
    effectiveFrom: '2020-01-01',
    source: 'RA 10699; RR 13-2020',
  },
  {
    category: 'SC_BNPC',
    rate: '0.050000',
    vatExempt: false,
    eligibleFlag: 'bnpc',
    excludedFlags: [],
    capAmount: '125.00',
    effectiveFrom: '2024-01-01',
    source: 'JAO 24-02',
  },
  {
    category: 'PWD_BNPC',
    rate: '0.050000',
    vatExempt: false,
    eligibleFlag: 'bnpc',
    excludedFlags: [],
    capAmount: '125.00',
    effectiveFrom: '2024-01-01',
    source: 'JAO 24-02',
  },
];
