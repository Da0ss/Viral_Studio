// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectsClient } from '@/components/projects-client';
import { LocaleProvider } from '@/components/locale-provider';
import type { OrganizationOption } from '@/types/projects';

const mocks = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), remove: vi.fn(), refresh: vi.fn() }));
vi.mock('@/actions/projects', () => ({ createProject: mocks.create, updateProject: mocks.update, deleteProject: mocks.remove }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

const organizations: OrganizationOption[] = [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Org', role: 'owner' }];

beforeEach(() => {
  vi.resetAllMocks();
  // jsdom has no <dialog> modal API.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute('open'); };
});
afterEach(() => cleanup());

describe('project dialog', () => {
  it('shows the create status from the action result and only then refreshes the list', async () => {
    mocks.create.mockResolvedValue({ success: 'msg.projects.created' });
    const user = userEvent.setup();
    render(<LocaleProvider locale="ru"><ProjectsClient projects={[]} organizations={organizations} /></LocaleProvider>);
    await user.click(screen.getByRole('button', { name: 'Создать проект' }));
    await user.type(screen.getByLabelText('Название'), 'Новый проект');
    expect(mocks.refresh).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect((await screen.findByRole('status')).textContent).toBe('Проект создан.');
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
  });
  it('does not refresh the list after a failed create', async () => {
    mocks.create.mockResolvedValue({ error: 'msg.projects.createUnconfirmed' });
    const user = userEvent.setup();
    render(<LocaleProvider locale="ru"><ProjectsClient projects={[]} organizations={organizations} /></LocaleProvider>);
    await user.click(screen.getByRole('button', { name: 'Создать проект' }));
    await user.type(screen.getByLabelText('Название'), 'Новый проект');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
