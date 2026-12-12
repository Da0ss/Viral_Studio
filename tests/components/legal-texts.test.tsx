// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { OfertaText } from '@/content/legal/oferta';
import { PrivacyText } from '@/content/legal/privacy';

afterEach(cleanup);

it('privacy policy covers emails, providers with countries and breach steps', () => {
  const { container } = render(<PrivacyText siteUrl="https://studio.example" />);
  const text = container.textContent ?? '';
  expect(screen.getByRole('heading', { name: '5. Письма' })).not.toBeNull();
  expect(screen.getByRole('heading', { name: '9. Если произошла утечка данных' })).not.toBeNull();
  expect(text).toContain('Новости и предложения');
  expect(text).toContain('Отписаться');
  expect(text).toContain('Сингапуре');
  expect(text).toContain('в течение одного рабочего дня с момента обнаружения');
});

it('offer describes Kaspi checks and links the pricing page', () => {
  const { container } = render(<OfertaText siteUrl="https://studio.example" />);
  const text = container.textContent ?? '';
  expect(text).toContain('код заявки');
  expect(text).toContain('1 ГиБ');
  expect(screen.getAllByRole('link', { name: 'Тарифы' })[0].getAttribute('href')).toBe('/pricing');
});
