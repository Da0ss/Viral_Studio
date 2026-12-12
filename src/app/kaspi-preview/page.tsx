import Link from 'next/link';
import { KaspiInstructions } from '@/components/pricing-actions';

// Throwaway preview of the Kaspi block. This branch is never merged.
export default function KaspiPreview() {
  return <main className="page pricing-page">
    <small>PREVIEW</small><h1>KASPI</h1>
    <section className="plan-current" aria-labelledby="plan-current-title">
      <small id="plan-current-title">ВАШ ТАРИФ · Free</small>
      <div className="plan-meter"><span style={{ width: '20%' }} /></div>
      <p>Генерации: 2 из 10</p>
      <KaspiInstructions reference="PL-143596" requestId="11111111-1111-4111-8111-111111111111" amountKzt={14990} url="https://kaspi.kz" />
      <p className="pricing-requests-link"><Link href="/billing/requests">Мои заявки на оплату</Link></p>
    </section>
    <div style={{ maxWidth: 360, marginTop: 40 }} className="plan-pay">
      <KaspiInstructions reference="PL-143597" requestId="11111111-1111-4111-8111-111111111112" amountKzt={4990} url="https://kaspi.kz" />
    </div>
  </main>;
}
