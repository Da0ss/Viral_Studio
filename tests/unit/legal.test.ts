import { describe, expect, it } from 'vitest';
import { companyFieldLabels, isCompanyDetailsComplete, missingCompanyFields, type CompanyDetails } from '@/lib/legal';

const filled: CompanyDetails = {
  legalName: 'ИП Тестов', bin: '000000000000', address: 'Алматы', phone: '+7 700 000 00 00', email: 'hello@example.test',
  bankName: 'Банк', iban: 'KZ000000000000000000', bik: 'TESTKZKA', effectiveDate: '1 января 2027 г.',
};

describe('company details for the legal pages', () => {
  it('lists every empty or blank field as missing', () => {
    expect(missingCompanyFields({ ...filled, bin: null, phone: '   ' })).toEqual(['bin', 'phone']);
  });

  it('is complete only when every field is filled', () => {
    expect(isCompanyDetailsComplete(filled)).toBe(true);
    expect(isCompanyDetailsComplete({ ...filled, email: null })).toBe(false);
  });

  it('has a label for every field', () => {
    expect(Object.keys(companyFieldLabels).sort()).toEqual(Object.keys(filled).sort());
  });
});

describe('published company details', () => {
  it('fills every field, so the legal pages are complete and indexable', async () => {
    const { companyDetails } = await import('@/lib/legal');
    expect(missingCompanyFields(companyDetails)).toEqual([]);
    expect(companyDetails.iban).toMatch(/^KZ\d{2}[0-9A-Z]{16}$/);
    expect(companyDetails.bin).toMatch(/^\d{12}$/);
  });
});
