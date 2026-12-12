import Link from 'next/link';
import { CompanyEmail, CompanyPhone, CompanyRequisites, CompanyValue } from '@/components/legal-document';

export function ContactsText() {
  return <>
    <h2>Связаться с нами</h2>
    <dl className="legal-requisites">
      <dt>Email</dt><dd><CompanyEmail /></dd>
      <dt>Телефон</dt><dd><CompanyPhone /></dd>
      <dt>Адрес</dt><dd><CompanyValue field="address" /></dd>
    </dl>
    <p>Напишите нам, если нужен ролик под ключ, есть вопрос по оплате или по работе сервиса. Вопросы по оплате через Kaspi также можно задать в чате заявки на странице <Link href="/billing/requests">Мои заявки</Link>.</p>

    <h2>Реквизиты</h2>
    <CompanyRequisites />

    <h2>Документы</h2>
    <ul>
      <li><Link href="/oferta">Публичная оферта</Link></li>
      <li><Link href="/privacy">Политика конфиденциальности</Link></li>
    </ul>
  </>;
}
