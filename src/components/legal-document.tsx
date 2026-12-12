import type { ReactNode } from 'react';
import { companyDetails, companyFieldLabels, type CompanyField } from '@/lib/legal';

/** A company detail, or a highlighted mark that shows which detail is still missing. */
export function CompanyValue({ field }: { field: CompanyField }) {
  const value = companyDetails[field]?.trim();
  if (value) return <>{value}</>;
  return <mark className="legal-placeholder">[заполнить: {companyFieldLabels[field]}]</mark>;
}

/** The company's email as a mailto link once it is filled. */
export function CompanyEmail() {
  const email = companyDetails.email?.trim();
  if (!email) return <CompanyValue field="email" />;
  return <a href={`mailto:${email}`}>{email}</a>;
}

/** The company's phone as a tel link once it is filled. */
export function CompanyPhone() {
  const phone = companyDetails.phone?.trim();
  if (!phone) return <CompanyValue field="phone" />;
  return <a href={`tel:${phone.replace(/[^\d+]/g, '')}`}>{phone}</a>;
}

/** Requisites block shared by the offer, the policy and the contacts page. */
export function CompanyRequisites() {
  return <dl className="legal-requisites">
    <dt>Наименование</dt><dd><CompanyValue field="legalName" /></dd>
    <dt>БИН/ИИН</dt><dd><CompanyValue field="bin" /></dd>
    <dt>Юридический адрес</dt><dd><CompanyValue field="address" /></dd>
    <dt>Банк</dt><dd><CompanyValue field="bankName" /></dd>
    <dt>ИИК</dt><dd><CompanyValue field="iban" /></dd>
    <dt>БИК</dt><dd><CompanyValue field="bik" /></dd>
    <dt>Телефон</dt><dd><CompanyPhone /></dd>
    <dt>Email</dt><dd><CompanyEmail /></dd>
  </dl>;
}

interface LegalPageProps {
  eyebrow: string;
  title: string;
  /** Shown above the text when the reader's language is not Russian: the documents exist in Russian only for now. */
  languageNote?: string;
  children: ReactNode;
}

export function LegalPage({ eyebrow, title, languageNote, children }: LegalPageProps) {
  return <main className="page legal-page">
    <section className="landing-hero">
      <small>{eyebrow}</small>
      <h1>{title}</h1>
    </section>
    {languageNote && <p className="legal-language-note">{languageNote}</p>}
    <article className="legal-text" lang="ru">{children}</article>
  </main>;
}
