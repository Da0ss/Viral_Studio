/**
 * Company details shown in the public offer, the privacy policy, the contacts page and the footer.
 *
 * Fill every `null` with the real value before relying on these documents. While a field is `null`,
 * the pages show a highlighted "[заполнить: …]" mark in its place and stay out of search results.
 * Never put personal data here that the owner has not agreed to publish.
 */
export interface CompanyDetails {
  /** Full legal name, for example: «ИП Иванов Иван Иванович» or «ТОО "ПопЛаб"». */
  legalName: string | null;
  /** БИН (for a ТОО) or ИИН (for an ИП). */
  bin: string | null;
  /** Legal address, with city and postal code. */
  address: string | null;
  /** Phone number for clients, in +7 format. */
  phone: string | null;
  /** Email address for client requests and personal-data requests. */
  email: string | null;
  /** Bank name, for the requisites block. */
  bankName: string | null;
  /** ИИК (IBAN, KZ…). */
  iban: string | null;
  /** БИК банка. */
  bik: string | null;
  /** Date the current version of the documents takes effect, for example «12 декабря 2026 г.». */
  effectiveDate: string | null;
}

export const companyDetails: CompanyDetails = {
  legalName: 'ИП PopLab',
  bin: '070810550670',
  address: 'г. Алматы, ул. Розыбакиева, 227',
  phone: '+7 705 901 92 82',
  email: 'poplab.team@gmail.com',
  bankName: 'Kaspi Bank',
  iban: 'KZ15722F100000557870',
  bik: 'CASPKZKA',
  effectiveDate: '12 декабря 2026 г.',
};

export type CompanyField = keyof CompanyDetails;

/** Human-readable label of each field, used in the "[заполнить: …]" mark. */
export const companyFieldLabels: Record<CompanyField, string> = {
  legalName: 'наименование ИП или ТОО',
  bin: 'БИН/ИИН',
  address: 'юридический адрес',
  phone: 'телефон',
  email: 'email для обращений',
  bankName: 'банк',
  iban: 'ИИК (IBAN)',
  bik: 'БИК',
  effectiveDate: 'дата вступления в силу',
};

export function missingCompanyFields(details: CompanyDetails = companyDetails): CompanyField[] {
  return (Object.keys(companyFieldLabels) as CompanyField[]).filter((field) => !details[field]?.trim());
}

/** The legal pages are indexed only once every company field is filled. */
export function isCompanyDetailsComplete(details: CompanyDetails = companyDetails): boolean {
  return missingCompanyFields(details).length === 0;
}
